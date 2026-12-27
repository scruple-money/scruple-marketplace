import React, { useCallback, useEffect, useState } from 'react';
import { truncateNpub, type AdminStatsDTO } from '@scruple-marketplace/shared';
import { AdminAgentKeysTab } from '../components/admin/AdminAgentKeysTab';
import { AdminAuditTab } from '../components/admin/AdminAuditTab';
import { AdminMerchantsTab } from '../components/admin/AdminMerchantsTab';
import { AdminPolicyMediaTab } from '../components/admin/AdminPolicyMediaTab';
import { AdminQueueTab } from '../components/admin/AdminQueueTab';
import { fetchAdminStats } from '../lib/api-client';
import { copyToClipboard, formatCount } from '../lib/format';
import { getDisplayName } from '../lib/profile-pool';
import { adminPath } from '../lib/routes';
import { SITE_NAME, usePageSeo } from '../lib/seo';
import { useAuth } from '../state/AuthContext';
import { useMarketplace } from '../state/MarketplaceContext';
import { useProfile } from '../state/useProfile';

type AdminTabId = 'queue' | 'merchants' | 'agent_keys' | 'policy_media' | 'audit';

export const AdminPage: React.FC<{
  onNavigate: (path: string) => void;
}> = ({ onNavigate }) => {
  const {
    pubkey,
    npub,
    httpSession,
    httpSessionVerifiedForActivePubkey,
    isAdmin,
    sessionLoading,
    sessionError,
    openAuthModal,
    establishHttpSession,
    claimDevAdmin,
    refreshHttpSession,
  } = useAuth();
  const { config, moderationPolicy, refreshAdminPendingCount } = useMarketplace();
  const profile = useProfile(pubkey);

  const [activeTab, setActiveTab] = useState<AdminTabId>('queue');
  const [stats, setStats] = useState<AdminStatsDTO | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [queuePubkeyFilter, setQueuePubkeyFilter] = useState<string>('');
  const [feedback, setFeedback] = useState<{
    tone: 'olive' | 'gold' | 'rust';
    text: string;
  } | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);
  const [copiedPubkey, setCopiedPubkey] = useState(false);

  usePageSeo({
    title: `Marketplace Admin — ${SITE_NAME}`,
    description: 'Moderation queue, merchant controls, and API access for Scruple Marketplace administrators.',
    canonicalPath: adminPath(),
    robots: 'noindex, nofollow',
    jsonLd: null,
  });

  const devMode = httpSession?.devMode ?? config.devMode;
  const adminConfigured = httpSession?.adminConfigured ?? Boolean(config.adminConfigured);
  const mcpEndpoint = httpSession?.mcpEndpoint ?? config.mcpEndpoint ?? '/mcp';

  const loadStats = useCallback(async () => {
    if (!isAdmin) return;
    setStatsLoading(true);
    setStatsError(null);
    try {
      const data = await fetchAdminStats();
      setStats(data);
    } catch (err) {
      setStatsError(err instanceof Error ? err.message : 'Failed to load admin statistics.');
    } finally {
      setStatsLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) {
      setStats(null);
      return;
    }
    void loadStats();
  }, [isAdmin, loadStats]);

  const handleMutated = useCallback(
    (msg?: { tone: 'olive' | 'gold' | 'rust'; text: string }) => {
      if (msg) setFeedback(msg);
      void loadStats();
      void refreshAdminPendingCount();
    },
    [loadStats, refreshAdminPendingCount],
  );

  const handleInspectMerchantQueue = useCallback((merchantPubkey: string) => {
    setQueuePubkeyFilter(merchantPubkey);
    setActiveTab('queue');
  }, []);

  const displayName = pubkey ? getDisplayName(pubkey, profile) : '';
  const pendingCount = stats?.counts.pending ?? 0;

  const envSnippet = pubkey
    ? `# Production administrator allowlist (.env)\nADMIN_PUBKEYS=${pubkey}\n${npub ? `# Or using Bech32 npub:\n# ADMIN_NPUBS=${npub}\n` : ''}LISTINGS_REQUIRE_APPROVAL=true`
    : `# Production administrator allowlist (.env)\nADMIN_PUBKEYS=<your-64-char-hex-pubkey>\nLISTINGS_REQUIRE_APPROVAL=true`;

  return (
    <section className="page-section">
      <div className="container">
        {/* Editorial Masthead */}
        <div className="admin-masthead">
          <div>
            <div className="eyebrow">07 / MARKETPLACE ADMINISTRATION</div>
            <h1 className="admin-h1 display">
              Moderation &amp; <em>Agent Control.</em>
            </h1>
            <p className="muted" style={{ marginTop: '0.45rem', maxWidth: '64ch', fontSize: '0.96rem' }}>
              Zero-password Nostr moderation ledger, pre-approval queue, Blossom media takedown,
              and Streamable HTTP MCP control plane for personal AI agents.
            </p>
          </div>

          <div className="admin-masthead-meta">
            <span
              className={`badge ${
                moderationPolicy.listingsRequireApproval ? 'badge-olive' : 'badge-rust'
              }`}
            >
              <span
                className={`status-dot ${
                  moderationPolicy.listingsRequireApproval ? 'status-dot-olive' : 'status-dot-rust'
                }`}
                aria-hidden="true"
              />
              {moderationPolicy.listingsRequireApproval
                ? 'PRE-MODERATION ACTIVE'
                : 'LISTINGS AUTO-POSTING'}
            </span>
            {isAdmin && (
              <>
                <span className={`badge ${devMode && !adminConfigured ? 'badge-gold' : 'badge-olive'}`}>
                  {devMode && !adminConfigured ? 'DEV ADMIN SESSION' : 'ADMIN VERIFIED'}
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-subtle"
                  disabled={statsLoading}
                  onClick={() => {
                    void loadStats();
                    void refreshAdminPendingCount();
                  }}
                >
                  {statsLoading ? 'SYNCING…' : 'REFRESH ↻'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Admin Auth Gate */}
        {!isAdmin ? (
          <div className="admin-gate-wrap">
            {!pubkey ? (
              <div className="receipt admin-gate-card">
                <span className="stamp">NIP-98 AUTH</span>
                <div className="receipt-header">ADMINISTRATOR IDENTITY REQUIRED</div>
                <h2
                  className="display"
                  style={{ fontSize: 'clamp(1.7rem, 3vw, 2.3rem)', color: 'var(--ink)' }}
                >
                  Sign in with your Nostr key
                </h2>
                <p className="muted" style={{ marginTop: '0.6rem', fontSize: '0.95rem' }}>
                  Scruple Marketplace uses passwordless cryptographic authentication. Connect the
                  Nostr key listed in <code className="inline-code">ADMIN_PUBKEYS</code> (or
                  create a local session key in dev mode) to access the moderation console.
                </p>
                <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-sm" onClick={openAuthModal}>
                    SIGN IN WITH NOSTR →
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onNavigate('/')}
                  >
                    RETURN TO CATALOG
                  </button>
                </div>
              </div>
            ) : !httpSessionVerifiedForActivePubkey ? (
              <div className="receipt admin-gate-card">
                <span className="stamp stamp-gold">VERIFY SESSION</span>
                <div className="receipt-header">SIGNED IN AS {displayName.toUpperCase()}</div>
                <h2
                  className="display"
                  style={{ fontSize: 'clamp(1.7rem, 3vw, 2.3rem)', color: 'var(--ink)' }}
                >
                  Verify admin identity via NIP-98
                </h2>
                <p className="muted" style={{ marginTop: '0.6rem', fontSize: '0.95rem' }}>
                  Sign a one-time <code className="inline-code">kind: 27235</code> challenge event
                  with <code className="inline-code">{npub ? truncateNpub(npub, 14, 10) : pubkey}</code>{' '}
                  to establish an encrypted <code className="inline-code">HttpOnly</code> admin
                  session cookie.
                </p>
                {sessionError && (
                  <div className="callout" role="alert" style={{ marginTop: '0.9rem' }}>
                    {sessionError}
                  </div>
                )}
                <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={sessionLoading}
                    onClick={() => void establishHttpSession()}
                  >
                    {sessionLoading ? 'SIGNING CHALLENGE…' : 'VERIFY ADMIN IDENTITY (NIP-98) →'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={sessionLoading}
                    onClick={() => void refreshHttpSession()}
                  >
                    RE-CHECK SESSION
                  </button>
                </div>
              </div>
            ) : devMode && !adminConfigured ? (
              <div className="receipt admin-gate-card">
                <span className="stamp stamp-gold">DEV MODE</span>
                <div className="receipt-header">LOCAL DEVELOPMENT BOOTSTRAP · NO ADMIN_PUBKEYS SET</div>
                <div className="callout callout-gold" style={{ marginBottom: '1rem' }}>
                  <strong>DEV MODE ACTIVE:</strong> No <code className="inline-code">ADMIN_PUBKEYS</code>{' '}
                  allowlist is configured yet. You can claim local admin access with your current
                  Nostr keypair to test moderation, API keys, and MCP agents immediately.
                </div>
                <p className="muted" style={{ fontSize: '0.92rem', marginBottom: '1rem' }}>
                  Current verified identity: <strong>{displayName}</strong>{' '}
                  <code className="inline-code">{npub ? truncateNpub(npub, 14, 10) : pubkey}</code>
                </p>
                {sessionError && (
                  <div className="callout" role="alert" style={{ marginBottom: '0.9rem' }}>
                    {sessionError}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', marginBottom: '1.35rem' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={sessionLoading}
                    onClick={() => void claimDevAdmin()}
                  >
                    {sessionLoading ? 'CLAIMING DEV ADMIN…' : 'CLAIM LOCAL ADMIN ACCESS →'}
                  </button>
                </div>

                <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
                  FOR PRODUCTION DEPLOYMENTS — PIN YOUR ADMIN KEY IN `.env`:
                </div>
                <div className="code-block" style={{ margin: 0 }}>
                  <div className="code-block-chrome">
                    <div className="code-chrome-left">
                      <span className="code-dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                      <span className="code-lang">.env</span>
                    </div>
                    <button
                      type="button"
                      className="code-copy-btn"
                      onClick={() => {
                        void copyToClipboard(envSnippet).then((ok) => {
                          if (ok) {
                            setCopiedEnv(true);
                            setTimeout(() => setCopiedEnv(false), 1800);
                          }
                        });
                      }}
                    >
                      {copiedEnv ? 'COPIED ✓' : 'COPY'}
                    </button>
                  </div>
                  <pre>
                    <code>{envSnippet}</code>
                  </pre>
                </div>
              </div>
            ) : (
              <div className="receipt admin-gate-card">
                <span className="stamp">403 · RESTRICTED</span>
                <div className="receipt-header">403 · ACCESS RESTRICTED</div>
                <h2
                  className="display"
                  style={{ fontSize: 'clamp(1.7rem, 3vw, 2.3rem)', color: 'var(--ink)' }}
                >
                  Administrator authorization required
                </h2>
                <p className="muted" style={{ marginTop: '0.6rem', fontSize: '0.95rem' }}>
                  Only Nostr public keys configured in <code className="inline-code">ADMIN_PUBKEYS</code>{' '}
                  or <code className="inline-code">ADMIN_NPUBS</code> may access{' '}
                  <code className="inline-code">/admin</code>. Your verified session does not hold
                  administrator privileges on this relay.
                </p>
                <div
                  className="panel"
                  style={{
                    padding: '0.75rem 0.9rem',
                    marginTop: '1rem',
                    background: 'var(--paper)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.65rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div className="mono-micro muted">CURRENT VERIFIED IDENTITY</div>
                    <code className="mono" style={{ fontSize: '0.76rem', color: 'var(--ink)' }}>
                      {npub ?? pubkey}
                    </code>
                  </div>
                  <button
                    type="button"
                    className="btn btn-xs btn-subtle"
                    onClick={() => {
                      void copyToClipboard(pubkey).then((ok) => {
                        if (ok) {
                          setCopiedPubkey(true);
                          setTimeout(() => setCopiedPubkey(false), 1600);
                        }
                      });
                    }}
                  >
                    {copiedPubkey ? 'COPIED HEX ✓' : 'COPY HEX PUBKEY'}
                  </button>
                </div>
                <div style={{ marginTop: '1.25rem', display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onNavigate('/')}
                  >
                    RETURN TO CATALOG →
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Feedback Banner */}
            {feedback && (
              <div
                className={`callout${
                  feedback.tone === 'olive'
                    ? ' callout-olive'
                    : feedback.tone === 'gold'
                      ? ' callout-gold'
                      : ''
                }`}
                style={{
                  marginBottom: '1.25rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                }}
                role="status"
              >
                <span>{feedback.text}</span>
                <button
                  type="button"
                  className="btn btn-xs btn-ghost"
                  onClick={() => setFeedback(null)}
                >
                  DISMISS
                </button>
              </div>
            )}

            {statsError && (
              <div className="callout" role="alert" style={{ marginBottom: '1.25rem' }}>
                {statsError}
              </div>
            )}

            {/* 4-Column Ledger Stats Strip */}
            <div className="mkt-ledger-strip admin-stats-strip">
              <div className="mkt-ledger-cell">
                <span className="mkt-ledger-label">PENDING REVIEW</span>
                <span
                  className="mkt-ledger-val"
                  style={pendingCount > 0 ? { color: 'var(--rust)' } : undefined}
                >
                  {stats ? formatCount(stats.counts.pending) : '—'}
                </span>
                <span className="mkt-ledger-sub">
                  {stats
                    ? `${stats.listingsByStatus.pending} LISTINGS · ${stats.stallsByStatus.pending} STALLS · ${stats.reviewsByStatus.pending} REVIEWS`
                    : 'LOADING QUEUE METRICS…'}
                </span>
              </div>

              <div className="mkt-ledger-cell">
                <span className="mkt-ledger-label">APPROVED LISTINGS</span>
                <span className="mkt-ledger-val">
                  {stats ? formatCount(stats.activeApprovedListings) : '—'}
                </span>
                <span className="mkt-ledger-sub">
                  {stats
                    ? `${formatCount(stats.listingsByStatus.approved)} TOTAL APPROVED · ${formatCount(stats.merchantCount)} MERCHANTS`
                    : 'LIVE PUBLIC CATALOG'}
                </span>
              </div>

              <div className="mkt-ledger-cell">
                <span className="mkt-ledger-label">BLOCKED PUBKEYS</span>
                <span className="mkt-ledger-val">
                  {stats ? formatCount(stats.blockedPubkeysCount) : '—'}
                </span>
                <span className="mkt-ledger-sub">ENFORCED ON RELAY &amp; BLOSSOM</span>
              </div>

              <div className="mkt-ledger-cell">
                <span className="mkt-ledger-label">ACTIVE AGENT KEYS</span>
                <span className="mkt-ledger-val">
                  {stats ? formatCount(stats.activeApiKeysCount) : '—'}
                </span>
                <span className="mkt-ledger-sub">
                  {stats
                    ? `MCP HTTP · ${formatCount(stats.blossomBlobCount)} MEDIA BLOBS`
                    : 'STREAMABLE HTTP MCP'}
                </span>
              </div>
            </div>

            {/* 5 Segmented Tabs */}
            <div className="panel" style={{ marginBottom: '1.25rem' }}>
              <div className="segmented-tabs" role="tablist" aria-label="Admin console sections">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'queue'}
                  className={`segmented-tab${activeTab === 'queue' ? ' active' : ''}`}
                  onClick={() => setActiveTab('queue')}
                >
                  <span>MODERATION QUEUE</span>
                  {pendingCount > 0 && (
                    <span className="nav-badge-count">{formatCount(pendingCount)}</span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'merchants'}
                  className={`segmented-tab${activeTab === 'merchants' ? ' active' : ''}`}
                  onClick={() => setActiveTab('merchants')}
                >
                  MERCHANTS &amp; BANS
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'agent_keys'}
                  className={`segmented-tab${activeTab === 'agent_keys' ? ' active' : ''}`}
                  onClick={() => setActiveTab('agent_keys')}
                >
                  AGENT MCP &amp; API KEYS
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'policy_media'}
                  className={`segmented-tab${activeTab === 'policy_media' ? ' active' : ''}`}
                  onClick={() => setActiveTab('policy_media')}
                >
                  POLICY &amp; MEDIA
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'audit'}
                  className={`segmented-tab${activeTab === 'audit' ? ' active' : ''}`}
                  onClick={() => setActiveTab('audit')}
                >
                  AUDIT LOG
                </button>
              </div>
            </div>

            {/* Active Tab Content */}
            {activeTab === 'queue' && (
              <AdminQueueTab
                stats={stats}
                pubkeyFilterExternal={queuePubkeyFilter || undefined}
                onClearExternalPubkey={() => setQueuePubkeyFilter('')}
                onNavigate={onNavigate}
                onMutated={handleMutated}
              />
            )}
            {activeTab === 'merchants' && (
              <AdminMerchantsTab
                onNavigate={onNavigate}
                onInspectMerchantQueue={handleInspectMerchantQueue}
                onMutated={handleMutated}
              />
            )}
            {activeTab === 'agent_keys' && (
              <AdminAgentKeysTab mcpEndpoint={mcpEndpoint} onMutated={handleMutated} />
            )}
            {activeTab === 'policy_media' && (
              <AdminPolicyMediaTab onMutated={handleMutated} />
            )}
            {activeTab === 'audit' && <AdminAuditTab />}
          </>
        )}
      </div>
    </section>
  );
};
