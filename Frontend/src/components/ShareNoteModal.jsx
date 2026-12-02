import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import api from '../api/config';

const htmlToPlainText = (rawHtml = '') => {
  if (!rawHtml) return '';
  const withBreaks = String(rawHtml)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n');
  try {
    const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
    return (doc.body.textContent || '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return withBreaks.replace(/<[^>]+>/g, '').trim();
  }
};

const truncateText = (str = '', maxLen = 1200) => {
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen).trimEnd()}...`;
};

export default function ShareNoteModal({ show, onClose, note, onShareUpdated }) {
  const [email, setEmail] = useState('');
  const [permission, setPermission] = useState('viewer');
  const [directMailTo, setDirectMailTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [mailLoading, setMailLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  if (!show || !note) return null;

  const currentShares = note.shares || [];
  const currentActivity = note.activity || [];
  const plainBody = htmlToPlainText(note.description || '') || '(Empty note)';
  const appUrl = typeof window !== 'undefined' ? window.location.origin : 'https://digital-notes-management-system.vercel.app';
  const noteUrl = `${appUrl}/mynotes`;
  const tagsLine = Array.isArray(note.tags) && note.tags.length > 0 ? `\nTags: ${note.tags.join(', ')}` : '';

  const shareText = [
    `*${note.title || 'MindDesk Note'}*`,
    `Category: ${note.category || 'General'}${tagsLine}`,
    '',
    truncateText(plainBody, 1200),
    '',
    `Shared from MindDesk: ${noteUrl}`,
  ].join('\n');

  const shortTweetText = truncateText(
    `${note.title || 'MindDesk Note'} — ${plainBody.replace(/\s+/g, ' ')}`,
    220
  );

  const mailSubject = `MindDesk Note: ${note.title || 'Shared Note'}`;
  const mailBody = [
    `${note.title || 'Shared Note'}`,
    `Category: ${note.category || 'General'}${tagsLine}`,
    '',
    truncateText(plainBody, 1800),
    '',
    `Open MindDesk: ${noteUrl}`,
  ].join('\n');

  const openShareWindow = (url) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const socialPlatforms = [
    {
      id: 'whatsapp',
      label: 'WhatsApp',
      icon: 'bi-whatsapp',
      bg: '#25D366',
      color: '#FFFFFF',
      onClick: () => openShareWindow(`https://wa.me/?text=${encodeURIComponent(shareText)}`),
    },
    {
      id: 'telegram',
      label: 'Telegram',
      icon: 'bi-telegram',
      bg: '#229ED9',
      color: '#FFFFFF',
      onClick: () =>
        openShareWindow(
          `https://t.me/share/url?url=${encodeURIComponent(noteUrl)}&text=${encodeURIComponent(shareText)}`
        ),
    },
    {
      id: 'gmail',
      label: 'Gmail',
      icon: 'bi-envelope-fill',
      bg: '#EA4335',
      color: '#FFFFFF',
      onClick: () =>
        openShareWindow(
          `https://mail.google.com/mail/?view=cm&fs=1&su=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`
        ),
    },
    {
      id: 'twitter',
      label: 'X / Twitter',
      icon: 'bi-twitter-x',
      bg: '#14171A',
      color: '#FFFFFF',
      onClick: () =>
        openShareWindow(
          `https://twitter.com/intent/tweet?text=${encodeURIComponent(shortTweetText)}&url=${encodeURIComponent(noteUrl)}`
        ),
    },
    {
      id: 'linkedin',
      label: 'LinkedIn',
      icon: 'bi-linkedin',
      bg: '#0A66C2',
      color: '#FFFFFF',
      onClick: () =>
        openShareWindow(
          `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(noteUrl)}`
        ),
    },
    {
      id: 'facebook',
      label: 'Facebook',
      icon: 'bi-facebook',
      bg: '#1877F2',
      color: '#FFFFFF',
      onClick: () =>
        openShareWindow(
          `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(noteUrl)}&quote=${encodeURIComponent(shortTweetText)}`
        ),
    },
  ];

  const handleShare = async (e) => {
    e.preventDefault();
    if (!email || !email.includes('@')) {
      setError('Please provide a valid user email.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const res = await api.post(`/api/shares/${note._id}`, { email, permission });
      setSuccess(`Shared note with ${email} as ${permission} (in-app access granted & email invite queued).`);
      setEmail('');
      if (onShareUpdated && res.data.note) {
        onShareUpdated(res.data.note);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to share note.');
    } finally {
      setLoading(false);
    }
  };

  const handleDirectEmailShare = async (e) => {
    e.preventDefault();
    if (!directMailTo || !directMailTo.includes('@')) {
      setError('Please enter a valid recipient email address.');
      return;
    }

    setMailLoading(true);
    setError('');
    setSuccess('');

    try {
      const res = await api.post(`/api/notes/${note._id}/email`, { email: directMailTo });
      setSuccess(res.data?.message || `Note sent to ${directMailTo} via email!`);
      setDirectMailTo('');
      if (onShareUpdated && res.data.note) {
        onShareUpdated(res.data.note);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to send note via email.');
    } finally {
      setMailLoading(false);
    }
  };

  const handleCopyNote = async () => {
    setError('');
    try {
      await navigator.clipboard.writeText(mailBody);
      setCopied(true);
      setSuccess('Note content copied to clipboard! Paste anywhere to share.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Could not access clipboard. Please copy manually.');
    }
  };

  const handleNativeShare = async () => {
    setError('');
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: note.title || 'MindDesk Note',
          text: shareText,
          url: noteUrl,
        });
        setSuccess('Opened device share sheet!');
      } catch (err) {
        if (err.name !== 'AbortError') {
          setError('Unable to open system share sheet.');
        }
      }
    } else {
      handleCopyNote();
    }
  };

  const handleRevoke = async (targetEmail) => {
    if (!window.confirm(`Revoke access for ${targetEmail}?`)) return;

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const res = await api.delete(`/api/shares/${note._id}/${encodeURIComponent(targetEmail)}`);
      setSuccess(`Revoked access for ${targetEmail}.`);
      if (onShareUpdated && res.data.note) {
        onShareUpdated(res.data.note);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to revoke access.');
    } finally {
      setLoading(false);
    }
  };

  const modalMarkup = (
    <div className="modal show d-block" tabIndex="-1" style={{ backgroundColor: 'rgba(0,0,0,0.55)', zIndex: 1055 }}>
      <div className="modal-dialog modal-dialog-centered modal-lg">
        <div className="modal-content shadow-lg border-0" style={{ borderRadius: '16px', overflow: 'hidden' }}>
          {/* Header */}
          <div className="modal-header border-0 pb-2" style={{ backgroundColor: '#FAF6F0' }}>
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <span className="badge rounded-pill px-3 py-2" style={{ backgroundColor: '#4A3B32', color: '#FFF' }}>
                <i className="bi bi-share me-1"></i> Share &amp; Collaborate
              </span>
              <h5 className="modal-title fw-bold mb-0" style={{ color: '#24160F' }}>
                {note.title}
              </h5>
            </div>
            <button type="button" className="btn-close" onClick={onClose} disabled={loading || mailLoading}></button>
          </div>

          <div className="modal-body p-4 pt-3" style={{ backgroundColor: '#FAF6F0', maxHeight: '75vh', overflowY: 'auto' }}>
            {error && (
              <div className="alert alert-danger py-2 px-3 small mb-3">
                <i className="bi bi-exclamation-triangle me-1"></i> {error}
              </div>
            )}
            {success && (
              <div className="alert alert-success py-2 px-3 small mb-3">
                <i className="bi bi-check-circle me-1"></i> {success}
              </div>
            )}

            {/* 1. Invite MindDesk Collaborator */}
            <form onSubmit={handleShare} className="bg-white p-3 rounded-3 shadow-sm mb-3 border" style={{ borderColor: '#eadfd3' }}>
              <label className="form-label fw-semibold small text-muted text-uppercase mb-1">
                <i className="bi bi-people-fill me-1"></i> Invite MindDesk Collaborator
              </label>
              <div className="text-muted mb-2" style={{ fontSize: '0.78rem' }}>
                Grants Viewer/Editor access inside MindDesk to a registered user and notifies them by email.
              </div>
              <div className="row g-2">
                <div className="col-12 col-md-5">
                  <input
                    type="email"
                    className="form-control"
                    placeholder="Enter MindDesk user email..."
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    disabled={loading || mailLoading}
                    style={{ borderRadius: '8px' }}
                  />
                </div>
                <div className="col-6 col-md-4">
                  <select
                    className="form-select"
                    value={permission}
                    onChange={(e) => setPermission(e.target.value)}
                    disabled={loading || mailLoading}
                    style={{ borderRadius: '8px' }}
                  >
                    <option value="viewer">Viewer (Read-only)</option>
                    <option value="editor">Editor (Can edit)</option>
                  </select>
                </div>
                <div className="col-6 col-md-3">
                  <button
                    type="submit"
                    className="btn btn-primary w-100 fw-semibold"
                    style={{ backgroundColor: '#8B4513', borderColor: '#8B4513', borderRadius: '8px' }}
                    disabled={loading || mailLoading}
                  >
                    {loading ? 'Sharing...' : 'Invite User'}
                  </button>
                </div>
              </div>
            </form>

            {/* 2. Send Note Directly via Email */}
            <form onSubmit={handleDirectEmailShare} className="bg-white p-3 rounded-3 shadow-sm mb-3 border" style={{ borderColor: '#eadfd3' }}>
              <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-1">
                <label className="form-label fw-semibold small text-muted text-uppercase mb-0">
                  <i className="bi bi-envelope-paper-fill me-1"></i> Send Note via Email (Any Address)
                </label>
                <a
                  href={`mailto:?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`}
                  className="btn btn-outline-secondary btn-sm py-0 px-2"
                  style={{ fontSize: '0.76rem', borderRadius: '6px' }}
                >
                  <i className="bi bi-box-arrow-up-right me-1"></i> Open Mail App
                </a>
              </div>
              <div className="text-muted mb-2" style={{ fontSize: '0.78rem' }}>
                Emails this note&apos;s content directly to anyone, even if they don&apos;t have a MindDesk account.
              </div>
              <div className="row g-2">
                <div className="col-12 col-md-8">
                  <input
                    type="email"
                    className="form-control"
                    placeholder="Recipient email address..."
                    value={directMailTo}
                    onChange={(e) => setDirectMailTo(e.target.value)}
                    required
                    disabled={loading || mailLoading}
                    style={{ borderRadius: '8px' }}
                  />
                </div>
                <div className="col-12 col-md-4">
                  <button
                    type="submit"
                    className="btn w-100 fw-semibold text-white"
                    style={{ backgroundColor: '#4A3B32', borderColor: '#4A3B32', borderRadius: '8px' }}
                    disabled={loading || mailLoading}
                  >
                    {mailLoading ? (
                      'Sending Email...'
                    ) : (
                      <>
                        <i className="bi bi-send-fill me-1"></i> Send Email
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>

            {/* 3. Share on Social Media & Messaging */}
            <div className="bg-white p-3 rounded-3 shadow-sm mb-4 border" style={{ borderColor: '#eadfd3' }}>
              <label className="form-label fw-semibold small text-muted text-uppercase mb-2">
                <i className="bi bi-globe2 me-1"></i> Share on Social Media &amp; Apps
              </label>
              <div className="d-flex flex-wrap gap-2">
                {socialPlatforms.map((platform) => (
                  <button
                    key={platform.id}
                    type="button"
                    onClick={platform.onClick}
                    className="btn btn-sm d-inline-flex align-items-center gap-2 fw-semibold px-3 py-2 border-0"
                    style={{
                      backgroundColor: platform.bg,
                      color: platform.color,
                      borderRadius: '10px',
                      fontSize: '0.82rem',
                    }}
                  >
                    <i className={`bi ${platform.icon}`}></i>
                    <span>{platform.label}</span>
                  </button>
                ))}

                <button
                  type="button"
                  onClick={handleCopyNote}
                  className="btn btn-sm d-inline-flex align-items-center gap-2 fw-semibold px-3 py-2"
                  style={{
                    backgroundColor: copied ? '#198754' : '#F3ECE4',
                    color: copied ? '#FFFFFF' : '#24160F',
                    border: '1px solid #dfd2c4',
                    borderRadius: '10px',
                    fontSize: '0.82rem',
                  }}
                >
                  <i className={`bi ${copied ? 'bi-check-lg' : 'bi-clipboard'}`}></i>
                  <span>{copied ? 'Copied!' : 'Copy Note'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleNativeShare}
                  className="btn btn-sm d-inline-flex align-items-center gap-2 fw-semibold px-3 py-2"
                  style={{
                    backgroundColor: '#F3ECE4',
                    color: '#24160F',
                    border: '1px solid #dfd2c4',
                    borderRadius: '10px',
                    fontSize: '0.82rem',
                  }}
                >
                  <i className="bi bi-share-fill"></i>
                  <span>More Apps</span>
                </button>
              </div>
            </div>

            {/* Collaborators List */}
            <div className="mb-4">
              <label className="form-label fw-semibold small text-muted text-uppercase mb-2">
                People with Access ({currentShares.length + 1})
              </label>
              <div className="list-group shadow-sm border-0" style={{ borderRadius: '8px', overflow: 'hidden' }}>
                {/* Note Owner */}
                <div className="list-group-item d-flex justify-content-between align-items-center py-2 px-3 bg-white">
                  <div className="d-flex align-items-center gap-2">
                    <div className="avatar rounded-circle bg-secondary text-white d-flex align-items-center justify-content-center" style={{ width: '32px', height: '32px', fontSize: '0.85rem' }}>
                      <i className="bi bi-person-fill"></i>
                    </div>
                    <div>
                      <div className="fw-semibold small">{note.userEmail}</div>
                      <div className="text-muted" style={{ fontSize: '0.75rem' }}>Owner</div>
                    </div>
                  </div>
                  <span className="badge bg-secondary-subtle text-secondary border">Owner</span>
                </div>

                {/* Collaborators */}
                {currentShares.map((share, idx) => (
                  <div key={idx} className="list-group-item d-flex justify-content-between align-items-center py-2 px-3 bg-white">
                    <div className="d-flex align-items-center gap-2">
                      <div className="avatar rounded-circle bg-primary text-white d-flex align-items-center justify-content-center" style={{ width: '32px', height: '32px', fontSize: '0.85rem' }}>
                        {share.userEmail.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="fw-semibold small">{share.userEmail}</div>
                        <div className="text-muted" style={{ fontSize: '0.75rem' }}>
                          Role: <span className="text-capitalize">{share.permission}</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-outline-danger btn-sm py-1 px-2"
                      style={{ fontSize: '0.8rem' }}
                      onClick={() => handleRevoke(share.userEmail)}
                      disabled={loading || mailLoading}
                    >
                      <i className="bi bi-trash me-1"></i> Revoke
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Activity History */}
            {currentActivity.length > 0 && (
              <div>
                <label className="form-label fw-semibold small text-muted text-uppercase mb-2">
                  Recent Note Activity
                </label>
                <div className="bg-white p-3 rounded border" style={{ maxHeight: '160px', overflowY: 'auto' }}>
                  <ul className="list-unstyled mb-0" style={{ fontSize: '0.85rem' }}>
                    {currentActivity.slice(-10).reverse().map((act, i) => (
                      <li key={i} className="mb-2 d-flex align-items-baseline gap-2">
                        <i className="bi bi-clock-history text-muted"></i>
                        <div>
                          <strong>{act.userEmail}</strong>: {act.action}
                          <span className="text-muted ms-2" style={{ fontSize: '0.75rem' }}>
                            {act.timestamp ? new Date(act.timestamp).toLocaleTimeString() : ''}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="modal-footer border-0 pt-0" style={{ backgroundColor: '#FAF6F0' }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalMarkup, document.body) : modalMarkup;
}
