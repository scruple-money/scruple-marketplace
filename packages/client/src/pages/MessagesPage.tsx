import React, { useEffect, useMemo, useRef, useState } from 'react';
import { normalizePubkey, truncateNpub } from '@scruple-marketplace/shared';
import { Avatar } from '../components/Avatar';
import { ContentRenderer } from '../components/ContentRenderer';
import { EmptyState } from '../components/EmptyState';
import { summarizeExcerpt } from '../lib/content';
import { formatExactTimestamp, formatRelativeTime } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { merchantPath, messagesPath } from '../lib/routes';
import { SITE_NAME, usePageSeo } from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace, type DmThread } from '../state/MarketplaceContext';
import { useHydrateProfiles, useProfile } from '../state/useProfile';

export interface MessagesPageProps {
  selectedPeerPubkey?: string;
  onNavigate: (path: string) => void;
}

export const MessagesPage: React.FC<MessagesPageProps> = ({
  selectedPeerPubkey,
  onNavigate,
}) => {
  const { signer, pubkey, supportsNip44, openAuthModal } = useAuth();
  const {
    dmThreads,
    unreadDmCount,
    privateLoaded,
    sendDirectMessage,
    markDmThreadRead,
    getProfile,
  } = useMarketplace();

  const normalizedSelectedPeer = useMemo(
    () => (selectedPeerPubkey ? normalizePubkey(selectedPeerPubkey) : null),
    [selectedPeerPubkey],
  );

  // Desktop automatically highlights the newest thread when no URL peer is selected;
  // mobile keeps sidebar visible unless a peer is explicitly selected in the URL.
  const activePeerPubkey = normalizedSelectedPeer ?? null;

  const [newBoxOpen, setNewBoxOpen] = useState(false);
  const [newPeerInput, setNewPeerInput] = useState('');
  const [newPeerError, setNewPeerError] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Hydrate all conversation peer profiles
  const allPeerPubkeys = useMemo(() => {
    const set = new Set<string>();
    for (const t of dmThreads) set.add(t.peerPubkey);
    if (activePeerPubkey) set.add(activePeerPubkey);
    return Array.from(set);
  }, [dmThreads, activePeerPubkey]);
  useHydrateProfiles(allPeerPubkeys);

  const activePeerProfile = useProfile(activePeerPubkey);

  const activeThread: DmThread | null = useMemo(() => {
    if (!activePeerPubkey) return null;
    return dmThreads.find((t) => t.peerPubkey === activePeerPubkey) ?? null;
  }, [dmThreads, activePeerPubkey]);

  // Mark active conversation read whenever opened or updated with incoming messages
  useEffect(() => {
    if (!activePeerPubkey || !pubkey) return;
    markDmThreadRead(activePeerPubkey);
  }, [activePeerPubkey, activeThread?.messages.length, pubkey, markDmThreadRead]);

  // Auto-scroll message feed when active thread or message count changes
  useEffect(() => {
    if (!activePeerPubkey) return;
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [activePeerPubkey, activeThread?.messages.length]);

  // Clear send errors when switching peers
  useEffect(() => {
    setSendError(null);
  }, [activePeerPubkey]);

  usePageSeo({
    title: `Messages — ${SITE_NAME}`,
    description: 'End-to-end encrypted private messages between buyers and sellers on Scruple Marketplace.',
    canonicalPath: selectedPeerPubkey ? messagesPath(selectedPeerPubkey) : messagesPath(),
    robots: 'noindex, nofollow',
    jsonLd: null,
  });

  const handleStartNewConversation = (e: React.FormEvent) => {
    e.preventDefault();
    setNewPeerError(null);
    const normalized = normalizePubkey(newPeerInput);
    if (!normalized) {
      setNewPeerError('Enter a valid account ID (npub1… or 64-character hex key).');
      return;
    }
    setNewPeerInput('');
    setNewBoxOpen(false);
    onNavigate(messagesPath(normalized));
    setTimeout(() => composerRef.current?.focus(), 50);
  };

  const handleSend = async () => {
    if (!activePeerPubkey || sending) return;
    const content = draft.trim();
    if (!content) return;
    setSending(true);
    setSendError(null);
    try {
      await sendDirectMessage(activePeerPubkey, content);
      setDraft('');
      markDmThreadRead(activePeerPubkey);
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
        composerRef.current?.focus();
      }, 20);
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : 'Failed to encrypt and send direct message.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  };

  // Auth / Encryption Guard
  if (!pubkey || !signer || !supportsNip44) {
    return (
      <section className="page-section">
        <div className="container">
          <EmptyState
            headingAs="h1"
            eyebrow="06 / PRIVATE MESSAGES"
            title="Sign in for private messages"
            description={
              !pubkey
                ? 'Messages are end-to-end encrypted so only you and the person you are messaging can read them. Sign in to open your inbox.'
                : 'Your active account signer does not support encrypted messaging. Switch to a supported browser extension, remote signer, or Quick Account to send and read private messages.'
            }
            actionLabel={pubkey ? 'SWITCH ACCOUNT →' : 'SIGN IN →'}
            onAction={openAuthModal}
          />
        </div>
      </section>
    );
  }

  const hasProvisionalRow = Boolean(
    activePeerPubkey && !dmThreads.some((t) => t.peerPubkey === activePeerPubkey),
  );
  const activePeerName = activePeerPubkey
    ? getDisplayName(activePeerPubkey, activePeerProfile)
    : '';

  return (
    <section className="page-section">
      <div className="container dm-page">
        {/* Masthead */}
        <header className="dm-masthead">
          <div>
            <div className="eyebrow">06 / PRIVATE MESSAGES</div>
            <h1 className="dm-h1">
              Private <em>Messages</em>
            </h1>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <span className="badge badge-olive">END-TO-END ENCRYPTED</span>
            <span className="badge badge-neutral">
              {dmThreads.length} {dmThreads.length === 1 ? 'THREAD' : 'THREADS'}
            </span>
            {unreadDmCount > 0 && (
              <span className="badge badge-rust">{unreadDmCount} UNREAD</span>
            )}
          </div>
        </header>

        {/* Two-Pane Inbox Shell */}
        <div className={`dm-shell${activePeerPubkey ? ' dm-shell--thread-open' : ''}`}>
          {/* Left Conversations Sidebar */}
          <aside className="dm-sidebar" aria-label="Encrypted conversations">
            <div className="dm-sidebar-head">
              <span className="mono-label">INBOX</span>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => {
                  setNewBoxOpen((o) => !o);
                  setNewPeerError(null);
                }}
              >
                {newBoxOpen ? 'CLOSE' : '+ NEW MESSAGE'}
              </button>
            </div>

            {newBoxOpen && (
              <form className="dm-new-box" onSubmit={handleStartNewConversation}>
                <label htmlFor="dm-new-peer-input" className="field-label">
                  RECIPIENT ACCOUNT ID
                </label>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <input
                    id="dm-new-peer-input"
                    type="text"
                    className="input input-mono"
                    style={{ padding: '0.45rem 0.6rem', fontSize: '0.76rem' }}
                    placeholder="npub1… or 64-character hex key"
                    value={newPeerInput}
                    onChange={(e) => {
                      setNewPeerInput(e.target.value);
                      setNewPeerError(null);
                    }}
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="btn btn-xs"
                    disabled={!newPeerInput.trim()}
                  >
                    OPEN →
                  </button>
                </div>
                {newPeerError && <div className="field-error">{newPeerError}</div>}
              </form>
            )}

            <div className="dm-conv-list">
              {hasProvisionalRow && activePeerPubkey && (
                <button
                  type="button"
                  className="dm-conv-row active"
                  onClick={() => onNavigate(messagesPath(activePeerPubkey))}
                >
                  <Avatar pubkey={activePeerPubkey} profile={activePeerProfile} size={38} />
                  <div className="dm-conv-body">
                    <div className="dm-conv-top">
                      <span className="dm-conv-name">{activePeerName}</span>
                      <span className="dm-conv-time">NEW</span>
                    </div>
                    <div className="dm-conv-bottom">
                      <span className="dm-conv-preview">Start encrypted conversation…</span>
                    </div>
                  </div>
                </button>
              )}

              {dmThreads.map((thread) => {
                const peerProfile = getProfile(thread.peerPubkey);
                const peerName = getDisplayName(thread.peerPubkey, peerProfile);
                const isActive = activePeerPubkey === thread.peerPubkey;
                const previewText = summarizeExcerpt(thread.lastMessage.content, 68);

                return (
                  <button
                    key={thread.peerPubkey}
                    type="button"
                    className={`dm-conv-row${isActive ? ' active' : ''}`}
                    onClick={() => {
                      markDmThreadRead(thread.peerPubkey);
                      onNavigate(messagesPath(thread.peerPubkey));
                    }}
                  >
                    <Avatar pubkey={thread.peerPubkey} profile={peerProfile} size={38} />
                    <div className="dm-conv-body">
                      <div className="dm-conv-top">
                        <span className="dm-conv-name">{peerName}</span>
                        <span className="dm-conv-time">
                          {formatRelativeTime(thread.lastTimestamp)}
                        </span>
                      </div>
                      <div className="dm-conv-bottom">
                        <span className="dm-conv-preview">
                          {thread.lastMessage.outgoing ? `You: ${previewText}` : previewText}
                        </span>
                        {thread.unreadCount > 0 && (
                          <span
                            className="dm-unread-badge"
                            aria-label={`${thread.unreadCount} unread messages`}
                          >
                            {thread.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}

              {!hasProvisionalRow && dmThreads.length === 0 && (
                <div style={{ padding: '1.75rem 1.15rem', textAlign: 'center' }}>
                  <div className="mono-label muted" style={{ marginBottom: '0.4rem' }}>
                    {privateLoaded ? 'NO CONVERSATIONS YET' : 'DECRYPTING INBOX…'}
                  </div>
                  <p className="field-hint" style={{ margin: 0 }}>
                    Click <strong>+ NEW MESSAGE</strong> above to start a conversation, or select{' '}
                    <strong>Message Seller</strong> on any listing or order.
                  </p>
                </div>
              )}
            </div>
          </aside>

          {/* Right Active Conversation Thread */}
          <div className="dm-thread">
            {!activePeerPubkey ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: '2rem',
                  textAlign: 'center',
                  gap: '0.7rem',
                }}
              >
                <div className="eyebrow">END-TO-END ENCRYPTED</div>
                <h2 className="display" style={{ fontSize: '1.85rem', color: 'var(--ink)' }}>
                  Select a conversation
                </h2>
                <p className="muted" style={{ maxWidth: '44ch', fontSize: '0.93rem' }}>
                  Choose a thread from the sidebar or start a new encrypted message with any buyer
                  or seller.
                </p>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                  {dmThreads.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onNavigate(messagesPath(dmThreads[0].peerPubkey))}
                    >
                      OPEN LATEST CONVERSATION →
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn btn-sm${dmThreads.length > 0 ? ' btn-ghost' : ''}`}
                    onClick={() => setNewBoxOpen(true)}
                  >
                    + START NEW MESSAGE
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Thread Header */}
                <div className="dm-thread-head">
                  <div className="dm-thread-peer">
                    <button
                      type="button"
                      className="btn btn-xs btn-subtle dm-mobile-back"
                      onClick={() => onNavigate(messagesPath())}
                    >
                      ← INBOX
                    </button>
                    <Avatar
                      pubkey={activePeerPubkey}
                      profile={activePeerProfile}
                      size={36}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: '0.98rem',
                          color: 'var(--ink)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {activePeerName}
                        {activePeerPubkey === pubkey && (
                          <span className="mono-micro muted" style={{ marginLeft: '0.45rem' }}>
                            (SAVED NOTES)
                          </span>
                        )}
                      </div>
                      <div className="mono-micro muted">
                        {activePeerProfile?.nip05
                          ? `${activePeerProfile.nip05} · `
                          : ''}
                        {truncateNpub(activePeerPubkey, 12, 8)}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span className="badge badge-olive">END-TO-END ENCRYPTED</span>
                    <a
                      href={merchantPath(activePeerPubkey)}
                      className="btn btn-xs btn-ghost"
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0)
                          return;
                        e.preventDefault();
                        onNavigate(merchantPath(activePeerPubkey));
                      }}
                    >
                      VIEW STOREFRONT →
                    </a>
                  </div>
                </div>

                {/* Scrollable Message Bubbles */}
                <div className="dm-messages" role="log" aria-live="polite" aria-label="Message history">
                  {!activeThread || activeThread.messages.length === 0 ? (
                    <div
                      className="callout callout-olive"
                      style={{ margin: 'auto', maxWidth: '52ch' }}
                    >
                      <div className="mono-label" style={{ color: 'var(--olive)', marginBottom: '0.25rem' }}>
                        PRIVATE ENCRYPTED CONVERSATION
                      </div>
                      Messages sent to <strong>{activePeerName}</strong> are end-to-end encrypted
                      before leaving your device. Only you and the recipient can read them.
                    </div>
                  ) : (
                    activeThread.messages.map((msg) => (
                      <div
                        key={msg.id}
                        className={`dm-bubble ${msg.outgoing ? 'dm-bubble--out' : 'dm-bubble--in'}`}
                      >
                        <div className="dm-bubble-meta">
                          <span>{msg.outgoing ? 'YOU' : activePeerName}</span>
                          <span title={formatExactTimestamp(msg.createdAt)}>
                            {formatRelativeTime(msg.createdAt)}
                          </span>
                        </div>
                        <ContentRenderer content={msg.content} onNavigate={onNavigate} />
                      </div>
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Message Composer */}
                <div className="dm-composer">
                  {sendError && (
                    <div className="callout" role="alert" style={{ marginBottom: '0.65rem' }}>
                      {sendError}
                    </div>
                  )}
                  <div className="dm-composer-row">
                    <textarea
                      ref={composerRef}
                      className="textarea"
                      rows={2}
                      placeholder={`Write an encrypted message to ${activePeerName}…`}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={handleComposerKeyDown}
                      disabled={sending}
                      aria-label={`Message ${activePeerName}`}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={sending || !draft.trim()}
                      onClick={() => void handleSend()}
                    >
                      {sending ? 'SENDING…' : 'SEND →'}
                    </button>
                  </div>
                  <div className="mono-micro muted" style={{ marginTop: '0.45rem' }}>
                    ENTER TO SEND · SHIFT+ENTER FOR NEWLINE · END-TO-END ENCRYPTED
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
