import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../state/AuthContext';

export interface AuthModalProps {
  open?: boolean;
  onClose?: () => void;
}

type AuthTab = 'nip07' | 'bunker' | 'local';

export const AuthModal: React.FC<AuthModalProps> = ({ open, onClose }) => {
  const {
    authModalOpen,
    closeAuthModal,
    nip07Detected,
    refreshNip07Detection,
    connecting,
    statusMessage,
    bunkerAuthUrl,
    error,
    connectNip07,
    connectBunker,
    createLocalIdentity,
    importLocalNsec,
    clearError,
  } = useAuth();

  const isOpen = open ?? authModalOpen;
  const handleClose = onClose ?? closeAuthModal;

  const [tab, setTab] = useState<AuthTab>('nip07');
  const [bunkerUri, setBunkerUri] = useState('');
  const [remember, setRemember] = useState(true);
  const [nsecInput, setNsecInput] = useState('');
  const [recheckHint, setRecheckHint] = useState(false);

  const wasOpenRef = useRef(false);
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen || wasOpen) return;

    setRecheckHint(false);
    setNsecInput('');
    clearError();
    const found = refreshNip07Detection();
    setTab(found ? 'nip07' : 'nip07');
  }, [isOpen, clearError, refreshNip07Detection]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleNip07 = async () => {
    const ok = await connectNip07();
    if (ok) handleClose();
  };

  const handleRecheck = () => {
    clearError();
    const found = refreshNip07Detection();
    setRecheckHint(!found);
  };

  const handleBunker = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await connectBunker(bunkerUri, remember);
    if (ok) handleClose();
  };

  const handleCreateLocal = async () => {
    const ok = await createLocalIdentity();
    if (ok) handleClose();
  };

  const handleImportLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await importLocalNsec(nsecInput);
    if (ok) handleClose();
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={handleClose}
    >
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: '0.3rem' }}>
              ACCOUNT SIGN IN
            </div>
            <h2 id="auth-modal-title" className="modal-title">
              Sign In to Scruple Marketplace
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={handleClose}
            aria-label="Close sign in dialog"
          >
            ×
          </button>
        </div>

        <div className="segmented-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'nip07'}
            className={`segmented-tab ${tab === 'nip07' ? 'active' : ''}`}
            onClick={() => {
              setTab('nip07');
              clearError();
            }}
          >
            BROWSER EXTENSION
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bunker'}
            className={`segmented-tab ${tab === 'bunker' ? 'active' : ''}`}
            onClick={() => {
              setTab('bunker');
              clearError();
            }}
          >
            REMOTE SIGNER
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'local'}
            className={`segmented-tab ${tab === 'local' ? 'active' : ''}`}
            onClick={() => {
              setTab('local');
              clearError();
            }}
          >
            QUICK ACCOUNT
          </button>
        </div>

        <div className="modal-body">
          {tab === 'nip07' && (
            <div>
              <p className="auth-lede">
                Connect a browser extension (Alby, nos2x, Sidecar, or any Nostr extension) to post
                listings, leave reviews, and send end-to-end encrypted orders without sharing your
                secret key. Browsing the catalog never requires sign-in.
              </p>

              <div className="panel signer-status-bar">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                  <span className="mono-label">BROWSER EXTENSION</span>
                  {nip07Detected ? (
                    <span className="badge badge-olive">
                      <span className="status-dot status-dot-olive" /> DETECTED
                    </span>
                  ) : (
                    <span className="badge badge-rust">NOT DETECTED</span>
                  )}
                </div>
                {!nip07Detected && (
                  <button
                    type="button"
                    className="btn btn-xs btn-subtle"
                    onClick={handleRecheck}
                    disabled={connecting}
                  >
                    RE-CHECK
                  </button>
                )}
              </div>

              {recheckHint && (
                <p className="field-hint" style={{ marginBottom: '0.85rem' }} role="status">
                  No extension found yet. Reload the page after installing an extension, or switch
                  to the <strong>Quick Account</strong> tab to start immediately.
                </p>
              )}

              <button
                type="button"
                className="btn"
                style={{ width: '100%' }}
                disabled={connecting}
                onClick={() => void handleNip07()}
              >
                {connecting ? 'CONNECTING EXTENSION…' : 'CONNECT BROWSER EXTENSION →'}
              </button>

              {!nip07Detected && (
                <div className="callout callout-gold" style={{ marginTop: '0.95rem' }}>
                  No extension installed? Try{' '}
                  <a
                    href="https://sidecar.top"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="content-link"
                  >
                    Sidecar
                  </a>
                  ,{' '}
                  <a
                    href="https://getalby.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="content-link"
                  >
                    Alby
                  </a>
                  , or switch to{' '}
                  <button
                    type="button"
                    className="btn btn-xs btn-subtle"
                    style={{ marginLeft: '0.25rem' }}
                    onClick={() => {
                      setTab('local');
                      clearError();
                    }}
                  >
                    QUICK ACCOUNT →
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'bunker' && (
            <form onSubmit={(e) => void handleBunker(e)}>
              <p className="auth-lede">
                Connect a remote signer app (Nostr Bunker, Amber, or nsec.app) using a{' '}
                <code className="inline-code">bunker://</code> link or handle. Supports full
                end-to-end encrypted orders and private messages.
              </p>

              <div className="field-group">
                <label htmlFor="auth-bunker-uri" className="field-label">
                  REMOTE SIGNER LINK
                </label>
                <input
                  id="auth-bunker-uri"
                  type="text"
                  className="input input-mono"
                  placeholder="bunker://<key>?relay=wss://...&secret=..."
                  value={bunkerUri}
                  onChange={(e) => setBunkerUri(e.target.value)}
                  disabled={connecting}
                  required
                />
              </div>

              <div className="field-group">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    disabled={connecting}
                  />
                  <span>Remember connection on this device (cleared on sign-out)</span>
                </label>
              </div>

              <button
                type="submit"
                className="btn"
                style={{ width: '100%' }}
                disabled={connecting || !bunkerUri.trim()}
              >
                {connecting ? 'CONNECTING SIGNER…' : 'CONNECT REMOTE SIGNER →'}
              </button>
            </form>
          )}

          {tab === 'local' && (
            <div>
              <p className="auth-lede">
                Instant temporary browser account — start buying or selling right away without
                installing an extension, with full end-to-end encryption for orders and messages.
                Export your key anytime.
              </p>

              <div className="auth-local-keybox">
                <div className="mono-label" style={{ marginBottom: '0.4rem' }}>
                  STORED ONLY IN THIS BROWSER
                </div>
                <p className="field-hint" style={{ marginTop: 0, marginBottom: '0.8rem' }}>
                  Your secret key stays strictly in your browser session and never leaves your
                  device. Use <strong>Export Account Key</strong> in the account menu if you want
                  to save this account for later.
                </p>
                <button
                  type="button"
                  className="btn"
                  style={{ width: '100%' }}
                  disabled={connecting}
                  onClick={() => void handleCreateLocal()}
                >
                  {connecting ? 'CREATING ACCOUNT…' : 'CREATE QUICK ACCOUNT →'}
                </button>
              </div>

              <div className="auth-divider">OR SIGN IN WITH EXISTING KEY</div>

              <form onSubmit={(e) => void handleImportLocal(e)}>
                <div className="field-group">
                  <label htmlFor="auth-nsec-input" className="field-label">
                    ENTER ACCOUNT SECRET KEY
                  </label>
                  <input
                    id="auth-nsec-input"
                    type="password"
                    className="input input-mono"
                    placeholder="nsec1... or 64-character secret key"
                    value={nsecInput}
                    onChange={(e) => setNsecInput(e.target.value)}
                    disabled={connecting}
                    autoComplete="off"
                    required
                  />
                </div>
                <button
                  type="submit"
                  className="btn btn-ghost"
                  style={{ width: '100%' }}
                  disabled={connecting || !nsecInput.trim()}
                >
                  {connecting ? 'SIGNING IN…' : 'SIGN IN WITH KEY →'}
                </button>
              </form>
            </div>
          )}

          {statusMessage && (
            <div className="callout callout-gold" style={{ marginTop: '1rem' }} aria-live="polite">
              <div className="mono-label" style={{ color: 'var(--gold)' }}>
                {statusMessage}
              </div>
              {bunkerAuthUrl && (
                <div style={{ marginTop: '0.5rem' }}>
                  <a
                    href={bunkerAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm btn-ghost"
                  >
                    OPEN REMOTE SIGNER APPROVAL ↗
                  </a>
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="callout" style={{ marginTop: '1rem' }} role="alert">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
