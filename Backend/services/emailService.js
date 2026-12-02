const crypto = require("crypto");
const PasswordResetToken = require("../models/PasswordResetToken");

const RESET_TOKEN_EXPIRY_MINUTES = 60; // 1 hour

/**
 * Hash raw token using SHA-256
 */
const hashToken = (token) => {
  return crypto.createHash("sha256").update(token).digest("hex");
};

/**
 * Resolve SMTP settings from environment variables (supports common aliases)
 */
const getSmtpConfig = () => {
  const user = (process.env.EMAIL_USER || process.env.SMTP_USER || "").trim();
  const pass = (process.env.EMAIL_PASSWORD || process.env.EMAIL_PASS || process.env.SMTP_PASS || "").trim();
  const host = (
    process.env.EMAIL_HOST ||
    process.env.SMTP_HOST ||
    (user.toLowerCase().endsWith("@gmail.com") ? "smtp.gmail.com" : "")
  ).trim();
  const port = parseInt(process.env.EMAIL_PORT || process.env.SMTP_PORT || "587", 10) || 587;
  const secure = process.env.EMAIL_SECURE === "true" || port === 465;
  const from = (process.env.EMAIL_FROM || user).trim();

  return { host, port, secure, user, pass, from };
};

/**
 * Check whether at least one real email delivery provider is configured
 */
const isEmailConfigured = () => {
  if ((process.env.RESEND_API_KEY || "").trim()) {
    return true;
  }
  const smtp = getSmtpConfig();
  return Boolean(smtp.host && smtp.user && smtp.pass);
};

/**
 * Generate secure single-use password reset token
 */
const createPasswordResetToken = async (user) => {
  await PasswordResetToken.updateMany(
    { userId: user._id || user.id, used: false },
    { $set: { used: true, usedAt: new Date() } }
  );

  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);

  const expiresAt = new Date();
  expiresAt.setMinutes(expiresAt.getMinutes() + RESET_TOKEN_EXPIRY_MINUTES);

  await PasswordResetToken.create({
    tokenHash,
    userId: user._id || user.id,
    userEmail: user.email,
    expiresAt,
  });

  return rawToken;
};

/**
 * Verify a password reset token
 */
const verifyPasswordResetToken = async (rawToken, email) => {
  if (!rawToken) {
    throw new Error("Reset token is required");
  }

  const tokenHash = hashToken(rawToken);
  const query = { tokenHash };
  if (email) {
    query.userEmail = email.toLowerCase().trim();
  }

  const resetRecord = await PasswordResetToken.findOne(query);

  if (!resetRecord) {
    throw new Error("Invalid or expired password reset token");
  }

  if (resetRecord.used) {
    throw new Error("This password reset token has already been used");
  }

  if (new Date() > resetRecord.expiresAt) {
    throw new Error("Password reset token has expired. Please request a new one.");
  }

  return resetRecord;
};

/**
 * Resolve frontend URL cleanly for local dev vs production
 */
const resolveFrontendUrl = (req) => {
  const origin = req && req.headers ? req.headers.origin : "";
  const isLocalOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || "");
  if (process.env.NODE_ENV !== "production" && isLocalOrigin) {
    return origin.replace(/\/+$/, "");
  }
  return (
    process.env.FRONTEND_URL ||
    origin ||
    "https://digital-notes-management-system.vercel.app"
  ).replace(/\/+$/, "");
};

/**
 * Build email content (HTML + plain-text fallback)
 */
const buildResetEmailContent = (resetUrl) => {
  const subject = "Reset Your MindDesk Password";
  const text = [
    "MindDesk Password Reset",
    "",
    "You requested a password reset for your MindDesk account.",
    `Reset your password using this link (expires in ${RESET_TOKEN_EXPIRY_MINUTES} minutes):`,
    resetUrl,
    "",
    "If you did not request this, you can safely ignore this email.",
  ].join("\n");

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #ebd8c8; border-radius: 12px; background: #fffdf8;">
      <h2 style="color: #24160f; margin-top: 0; margin-bottom: 10px;">MindDesk Password Reset</h2>
      <p style="color: #5c493e; font-size: 15px; line-height: 1.5;">You requested a password reset for your MindDesk account. Click the button below to choose a new password.</p>
      <div style="margin: 24px 0;">
        <a href="${resetUrl}" style="background-color: #8B4F27; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Reset Password</a>
      </div>
      <p style="color: #7c695d; font-size: 13px;">This link will expire in ${RESET_TOKEN_EXPIRY_MINUTES} minutes. If you did not request this, you can safely ignore this email.</p>
      <p style="color: #9c8a7e; font-size: 12px; word-break: break-all;">Direct link: ${resetUrl}</p>
    </div>
  `;

  return { subject, text, html };
};

/**
 * Send password reset email via Resend API, SMTP (Nodemailer), or dev fallback
 */
const sendPasswordResetEmail = async ({ email, rawToken, req }) => {
  const frontendUrl = resolveFrontendUrl(req);
  const resetUrl = `${frontendUrl}/reset-password?token=${rawToken}&email=${encodeURIComponent(
    email
  )}`;
  const { subject, text, html } = buildResetEmailContent(resetUrl);

  // 1. Optional Resend HTTP API (works on hosts that restrict outbound SMTP ports)
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  if (resendKey) {
    try {
      const fromAddress = (process.env.EMAIL_FROM || "MindDesk Security <onboarding@resend.dev>").trim();
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [email],
          subject,
          html,
          text,
        }),
      });
      if (!resp.ok) {
        const bodyText = await resp.text();
        throw new Error(`Resend API error (${resp.status}): ${bodyText}`);
      }
      return { success: true, method: "resend", resetUrl };
    } catch (err) {
      console.error("[MindDesk Email] Resend delivery failed:", err.message);
      return { success: false, method: "resend_error", error: err.message, resetUrl };
    }
  }

  // 2. Nodemailer SMTP transport
  const smtp = getSmtpConfig();
  if (smtp.host && smtp.user && smtp.pass) {
    try {
      const nodemailer = require("nodemailer");
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        requireTLS: !smtp.secure && smtp.port === 587,
        family: 4, // Force IPv4 to avoid IPv6 timeouts on cloud platforms like Render
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        auth: {
          user: smtp.user,
          pass: smtp.pass,
        },
      });

      await transporter.sendMail({
        from: `"MindDesk Security" <${smtp.from}>`,
        to: email,
        subject,
        text,
        html,
      });

      return { success: true, method: "smtp", resetUrl };
    } catch (err) {
      console.error("[MindDesk Email] SMTP sending failed:", err.message);
      return { success: false, method: "smtp_error", error: err.message, resetUrl };
    }
  }

  // 3. Development fallback when no mail provider is configured
  console.log(`[MindDesk Auth] Password reset link for ${email}: ${resetUrl}`);
  return { success: true, method: "fallback", resetUrl };
};

module.exports = {
  createPasswordResetToken,
  verifyPasswordResetToken,
  sendPasswordResetEmail,
  isEmailConfigured,
  hashToken,
};
