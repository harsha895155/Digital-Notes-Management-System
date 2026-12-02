const crypto = require("crypto");
const PasswordResetToken = require("../models/PasswordResetToken");

const RESET_TOKEN_EXPIRY_MINUTES = 60; // 1 hour

const PLACEHOLDER_PASSWORDS = new Set([
  "your_app_specific_email_password",
  "your_16_char_gmail_app_password",
  "your_16_char_app_password",
]);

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

  const rawFrom = (process.env.EMAIL_FROM || "").trim();
  const isResendSandboxFrom = rawFrom.toLowerCase().includes("onboarding@resend.dev");
  const from = !rawFrom || isResendSandboxFrom ? user : rawFrom;

  const hasValidPass = Boolean(pass) && !PLACEHOLDER_PASSWORDS.has(pass);

  return { host, port, secure, user, pass, from, hasValidPass };
};

/**
 * Resolve Gmail REST API (OAuth2) settings from environment variables
 */
const getGmailOAuthConfig = () => {
  const clientId = (process.env.GMAIL_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GMAIL_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.GMAIL_REFRESH_TOKEN || "").trim();
  const sender = (process.env.EMAIL_USER || process.env.GMAIL_USER || "minddesk43@gmail.com").trim();
  return {
    clientId,
    clientSecret,
    refreshToken,
    sender,
    configured: Boolean(clientId && clientSecret && refreshToken),
  };
};

/**
 * Check whether at least one real email delivery provider is configured
 */
const isEmailConfigured = () => {
  if (getGmailOAuthConfig().configured) {
    return true;
  }
  if ((process.env.GMAIL_WEBHOOK_URL || "").trim()) {
    return true;
  }
  const smtp = getSmtpConfig();
  if (smtp.host && smtp.user && smtp.hasValidPass) {
    return true;
  }
  if ((process.env.RESEND_API_KEY || "").trim()) {
    return true;
  }
  return false;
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
 * Send via official Gmail REST API (OAuth2 over HTTPS port 443)
 */
const sendViaGmailOAuth = async (oauth, { email, subject, text, html, fromName = "MindDesk" }) => {
  const tokenParams = new URLSearchParams({
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    refresh_token: oauth.refreshToken,
    grant_type: "refresh_token",
  });

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenParams.toString(),
  });
  const tokenText = await tokenResp.text();
  if (!tokenResp.ok) {
    throw new Error(`Google OAuth token error (${tokenResp.status}): ${tokenText}`);
  }
  const { access_token: accessToken } = JSON.parse(tokenText);
  if (!accessToken) {
    throw new Error("Google OAuth response did not include access_token");
  }

  const boundary = `minddesk_${crypto.randomBytes(12).toString("hex")}`;
  const rawMime = [
    `From: "${fromName}" <${oauth.sender}>`,
    `To: ${email}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
    "",
    text,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: 7bit",
    "",
    html,
    "",
    `--${boundary}--`,
  ].join("\r\n");

  const encodedMessage = Buffer.from(rawMime, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const sendResp = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw: encodedMessage }),
  });

  if (!sendResp.ok) {
    const errText = await sendResp.text();
    throw new Error(`Gmail API send error (${sendResp.status}): ${errText}`);
  }
};

/**
 * Send via Google Apps Script HTTPS Web App (runs natively under minddesk43@gmail.com over port 443)
 */
const sendViaGmailWebhook = async (webhookUrl, { email, subject, text, html }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(webhookUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: (process.env.GMAIL_WEBHOOK_SECRET || "").trim(),
        to: email,
        subject,
        html,
        text,
      }),
      signal: controller.signal,
    });
    const bodyText = await resp.text();
    if (!resp.ok) {
      throw new Error(`Gmail webhook HTTP ${resp.status}: ${bodyText}`);
    }
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && parsed.ok === false) {
        throw new Error(parsed.error || "Gmail webhook rejected request");
      }
    } catch (parseErr) {
      if (parseErr instanceof SyntaxError) {
        // Non-JSON 2xx response from Apps Script; treat as error if it looks like an HTML error page
        if (/<title>Error<\/title>|Exception:/i.test(bodyText)) {
          throw new Error("Gmail Apps Script returned an error page");
        }
      } else {
        throw parseErr;
      }
    }
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Send via Nodemailer SMTP (with automatic port 465 SSL fallback if port 587 times out)
 */
const sendViaSmtp = async (smtp, { email, subject, text, html, fromName = "MindDesk" }) => {
  const nodemailer = require("nodemailer");
  const attempt = async (port, secure) => {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port,
      secure,
      requireTLS: !secure && port === 587,
      family: 4,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: {
        user: smtp.user,
        pass: smtp.pass,
      },
    });
    const fromHeader = smtp.from.includes("<") ? smtp.from : `"${fromName}" <${smtp.from}>`;
    await transporter.sendMail({
      from: fromHeader,
      to: email,
      subject,
      text,
      html,
    });
  };

  try {
    await attempt(smtp.port, smtp.secure);
  } catch (firstErr) {
    const isConnIssue = /ETIMEDOUT|ECONNREFUSED|ESOCKET|EHOSTUNREACH|timeout/i.test(firstErr.message || "");
    if (isConnIssue && smtp.port === 587 && !smtp.secure) {
      await attempt(465, true);
    } else {
      throw firstErr;
    }
  }
};

/**
 * Deliver an email through the configured provider chain:
 * 1. Gmail REST API (OAuth2 over HTTPS 443)
 * 2. Google Apps Script Webhook (HTTPS 443)
 * 3. Nodemailer SMTP
 * 4. Resend HTTP API
 */
const deliverEmail = async ({ email, subject, text, html, fromName = "MindDesk" }) => {
  let lastError = null;

  const gmailOAuth = getGmailOAuthConfig();
  if (gmailOAuth.configured) {
    try {
      await sendViaGmailOAuth(gmailOAuth, { email, subject, text, html, fromName });
      return { success: true, method: "gmail_oauth" };
    } catch (err) {
      lastError = err.message;
      console.error("[MindDesk Email] Gmail OAuth API failed:", err.message);
    }
  }

  const gmailWebhookUrl = (process.env.GMAIL_WEBHOOK_URL || "").trim();
  if (gmailWebhookUrl) {
    try {
      await sendViaGmailWebhook(gmailWebhookUrl, { email, subject, text, html });
      return { success: true, method: "gmail_webhook" };
    } catch (err) {
      lastError = err.message;
      console.error("[MindDesk Email] Gmail webhook failed:", err.message);
    }
  }

  const smtp = getSmtpConfig();
  if (smtp.host && smtp.user && smtp.hasValidPass) {
    try {
      await sendViaSmtp(smtp, { email, subject, text, html, fromName });
      return { success: true, method: "smtp" };
    } catch (err) {
      lastError = err.message;
      console.error("[MindDesk Email] SMTP sending failed:", err.message);
    }
  }

  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  if (resendKey) {
    try {
      const fromAddress = (process.env.EMAIL_FROM || `${fromName} <onboarding@resend.dev>`).trim();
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
      return { success: true, method: "resend" };
    } catch (err) {
      lastError = err.message;
      console.error("[MindDesk Email] Resend delivery failed:", err.message);
    }
  }

  if (lastError) {
    return { success: false, method: "provider_error", error: lastError };
  }

  return { success: false, method: "not_configured" };
};

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const htmlToPlainText = (rawHtml = "") =>
  String(rawHtml)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const isSyntheticTestEmail = (email = "") => /@(example\.com|example\.org|example\.net|localhost)$/i.test(email.trim());

/**
 * Send password reset email
 */
const sendPasswordResetEmail = async ({ email, rawToken, req }) => {
  const frontendUrl = resolveFrontendUrl(req);
  const resetUrl = `${frontendUrl}/reset-password?token=${rawToken}&email=${encodeURIComponent(
    email
  )}`;
  const { subject, text, html } = buildResetEmailContent(resetUrl);

  const result = await deliverEmail({
    email,
    subject,
    text,
    html,
    fromName: "MindDesk Security",
  });

  if (result.success) {
    return { ...result, resetUrl };
  }
  if (result.method === "provider_error") {
    return { ...result, resetUrl };
  }

  // Development fallback when no mail provider is configured
  console.log(`[MindDesk Auth] Password reset link for ${email}: ${resetUrl}`);
  return { success: true, method: "fallback", resetUrl };
};

/**
 * Send best-effort collaboration invitation email when a note is shared with a MindDesk user
 */
const sendNoteSharedInviteEmail = async ({ toEmail, sharedByEmail, noteTitle, permission, req }) => {
  if (!toEmail || isSyntheticTestEmail(toEmail) || !isEmailConfigured()) {
    return { success: false, method: "skipped" };
  }

  const frontendUrl = resolveFrontendUrl(req);
  const notesUrl = `${frontendUrl}/mynotes`;
  const safeTitle = escapeHtml(noteTitle || "Untitled Note");
  const safeSender = escapeHtml(sharedByEmail);
  const safePerm = permission === "editor" ? "Editor (Can edit)" : "Viewer (Read-only)";
  const subject = `MindDesk: "${noteTitle || "Untitled Note"}" was shared with you`;

  const text = [
    `MindDesk Collaboration Invite`,
    "",
    `${sharedByEmail} shared a note with you on MindDesk.`,
    `Note: ${noteTitle || "Untitled Note"}`,
    `Permission: ${safePerm}`,
    "",
    `Open MindDesk to view it: ${notesUrl}`,
  ].join("\n");

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #ebd8c8; border-radius: 12px; background: #fffdf8;">
      <h2 style="color: #24160f; margin-top: 0; margin-bottom: 10px;">Note Shared With You</h2>
      <p style="color: #5c493e; font-size: 15px; line-height: 1.5;">
        <strong>${safeSender}</strong> shared the note <strong>"${safeTitle}"</strong> with you on MindDesk.
      </p>
      <p style="color: #5c493e; font-size: 14px; margin: 12px 0;">
        <strong>Access Level:</strong> ${escapeHtml(safePerm)}
      </p>
      <div style="margin: 24px 0;">
        <a href="${notesUrl}" style="background-color: #8B4F27; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Open in MindDesk</a>
      </div>
      <p style="color: #9c8a7e; font-size: 12px;">Sign in with ${escapeHtml(toEmail)} to view this shared note.</p>
    </div>
  `;

  return deliverEmail({
    email: toEmail,
    subject,
    text,
    html,
    fromName: "MindDesk Notes",
  });
};

/**
 * Send full formatted note content directly to any email address
 */
const sendNoteContentByEmail = async ({ toEmail, senderEmail, note, req }) => {
  const frontendUrl = resolveFrontendUrl(req);
  const notesUrl = `${frontendUrl}/mynotes`;
  const noteTitle = note?.title || "Untitled Note";
  const noteCategory = note?.category || "General";
  const noteTags = Array.isArray(note?.tags) && note.tags.length > 0 ? note.tags.join(", ") : "";
  const plainBody = htmlToPlainText(note?.description || "") || "(Empty note)";
  const subject = `MindDesk Note: ${noteTitle}`;

  const text = [
    `${noteTitle}`,
    `Category: ${noteCategory}${noteTags ? ` | Tags: ${noteTags}` : ""}`,
    `Shared by: ${senderEmail}`,
    "----------------------------------------",
    "",
    plainBody,
    "",
    "----------------------------------------",
    `Sent via MindDesk (${notesUrl})`,
  ].join("\n");

  const formattedBodyHtml = escapeHtml(plainBody).replace(/\n/g, "<br/>");
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px; border: 1px solid #ebd8c8; border-radius: 12px; background: #fffdf8;">
      <div style="font-size: 12px; font-weight: bold; color: #8B4F27; text-transform: uppercase; letter-spacing: 0.08em; margin-bottom: 6px;">
        MindDesk Shared Note
      </div>
      <h2 style="color: #24160f; margin-top: 0; margin-bottom: 8px;">${escapeHtml(noteTitle)}</h2>
      <p style="color: #7c695d; font-size: 13px; margin-top: 0; margin-bottom: 18px;">
        <strong>From:</strong> ${escapeHtml(senderEmail)} &nbsp;|&nbsp;
        <strong>Category:</strong> ${escapeHtml(noteCategory)}${noteTags ? ` &nbsp;|&nbsp; <strong>Tags:</strong> ${escapeHtml(noteTags)}` : ""}
      </p>
      <div style="background: #ffffff; border: 1px solid #eee1d3; border-radius: 10px; padding: 18px; color: #2d1e15; font-size: 14px; line-height: 1.65;">
        ${formattedBodyHtml}
      </div>
      <div style="margin-top: 20px;">
        <a href="${notesUrl}" style="background-color: #8B4F27; color: #ffffff; padding: 10px 20px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 13px;">Open MindDesk</a>
      </div>
    </div>
  `;

  return deliverEmail({
    email: toEmail,
    subject,
    text,
    html,
    fromName: "MindDesk Notes",
  });
};

module.exports = {
  createPasswordResetToken,
  verifyPasswordResetToken,
  sendPasswordResetEmail,
  sendNoteSharedInviteEmail,
  sendNoteContentByEmail,
  isEmailConfigured,
  hashToken,
};
