import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  normalizePubkey,
  pubkeyToNpub,
  truncateNpub,
  type AdminMerchantSummaryDTO,
  type BlockedPubkeyDTO,
} from '@scruple-marketplace/shared';
import {
  blockAdminPubkey,
  fetchAdminBlocked,
  fetchAdminMerchants,
  unbanAdminPubkey,
} from '../../lib/api-client';
import {
  copyToClipboard,
  formatCount,
  formatExactTimestamp,
  formatRelativeTime,
} from '../../lib/format';
import { merchantPath } from '../../lib/routes';
import { useHydrateProfiles, useProfile } from '../../state/useProfile';
import { Avatar } from '../Avatar';
import { EmptyState } from '../EmptyState';
import { StatusBadge } from '../StatusBadge';

export interface AdminMerchantsTabProps {
  onNavigate: (path: string) => void;
  onInspectMerchantQueue: (pubkey: string) => void;
  onMutated: (feedback?: { tone: 'olive' | 'gold' | 'rust'; text: string }) => void;
}

const MerchantNameCell: React.FC<{
  merchant: AdminMerchantSummaryDTO;
  onNavigate: (path: string) => void;
}> = ({ merchant, onNavigate }) => {
  const profile = useProfile(merchant.pubkey);
  const [copied, setCopied] = useState(false);
  const label =
    merchant.stallName?.trim() ||
    merchant.profileName?.trim() ||
    profile?.displayName ||
    profile?.name ||
    truncateNpub(merchant.npub, 10, 6);

  const handleCopy = async () => {
    if (await copyToClipboard(merchant.npub)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.68rem', minWidth: '210px' }}>
      <Avatar pubkey={merchant.pubkey} profile={profile} name={label} size={34} />
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <a
            href={merchantPath(merchant.pubkey)}
            style={{ fontWeight: 600, color: 'var(--ink)', textDecoration: 'none' }}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onNavigate(merchantPath(merchant.pubkey));
            }}
          >
            {label}
          </a>
          {merchant.stallStatus && merchant.stallStatus !== 'approved' && (
            <StatusBadge status={merchant.stallStatus} />
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.16rem' }}>
          <button
            type="button"
            className="admin-copy-chip"
            title={`Copy ${merchant.npub}`}
            onClick={() => void handleCopy()}
          >
            {copied ? 'COPIED ✓' : truncateNpub(merchant.npub, 12, 8)}
          </button>
          {merchant.lastActiveAt && (
            <span className="mono-micro muted">
              ACTIVE {formatRelativeTime(merchant.lastActiveAt).toUpperCase()}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export const AdminMerchantsTab: React.FC<AdminMerchantsTabProps> = ({
  onNavigate,
  onInspectMerchantQueue,
  onMutated,
}) => {
  const [merchants, setMerchants] = useState<AdminMerchantSummaryDTO[]>([]);
  const [blocked, setBlocked] = useState<BlockedPubkeyDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [merchantSearch, setMerchantSearch] = useState('');
  const [inlineBanPubkey, setInlineBanPubkey] = useState<string | null>(null);
  const [inlineBanReason, setInlineBanReason] = useState('');
  const [inlineBanRemoveEvents, setInlineBanRemoveEvents] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Manual ban form
  const [manualPubkey, setManualPubkey] = useState('');
  const [manualReason, setManualReason] = useState('');
  const [manualRemoveEvents, setManualRemoveEvents] = useState(true);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const allPubkeys = useMemo(
    () => [...merchants.map((m) => m.pubkey), ...blocked.map((b) => b.pubkey)],
    [merchants, blocked],
  );
  useHydrateProfiles(allPubkeys);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mRes, bRes] = await Promise.all([fetchAdminMerchants(), fetchAdminBlocked()]);
      setMerchants(Array.isArray(mRes.merchants) ? mRes.merchants : []);
      setBlocked(Array.isArray(bRes.blocked) ? bRes.blocked : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load merchants & bans.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const staticBlockedSet = useMemo(() => {
    const s = new Set<string>();
    for (const b of blocked) {
      if (b.staticConfig) s.add(b.pubkey);
    }
    return s;
  }, [blocked]);

  const filteredMerchants = useMemo(() => {
    const q = merchantSearch.trim().toLowerCase();
    if (!q) return merchants;
    return merchants.filter(
      (m) =>
        m.pubkey.toLowerCase().includes(q) ||
        m.npub.toLowerCase().includes(q) ||
        (m.stallName ?? '').toLowerCase().includes(q) ||
        (m.profileName ?? '').toLowerCase().includes(q),
    );
  }, [merchants, merchantSearch]);

  const handleConfirmInlineBan = async (pubkey: string) => {
    const reason = inlineBanReason.trim();
    if (!reason) return;
    setBusyKey(pubkey);
    try {
      const res = await blockAdminPubkey({
        pubkey,
        reason,
        removeEvents: inlineBanRemoveEvents,
      });
      setInlineBanPubkey(null);
      setInlineBanReason('');
      onMutated({
        tone: 'rust',
        text: `Banned ${truncateNpub(pubkey, 10, 6)} (${res.removedEventsCount} public event(s) removed).`,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to ban merchant.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnban = async (pubkey: string) => {
    setBusyKey(pubkey);
    try {
      await unbanAdminPubkey(pubkey, 'Unbanned via Admin Console');
      onMutated({
        tone: 'olive',
        text: `Unbanned ${truncateNpub(pubkey, 10, 6)} on relay and Blossom.`,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unban pubkey.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleManualBanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    const norm = normalizePubkey(manualPubkey);
    if (!norm) {
      setManualError('Enter a valid npub1… or 64-character hex Nostr public key.');
      return;
    }
    if (!manualReason.trim()) {
      setManualError('Provide a reason for banning this public key.');
      return;
    }
    setManualBusy(true);
    try {
      const res = await blockAdminPubkey({
        pubkey: norm,
        reason: manualReason.trim(),
        removeEvents: manualRemoveEvents,
      });
      setManualPubkey('');
      setManualReason('');
      setManualRemoveEvents(true);
      onMutated({
        tone: 'rust',
        text: `Banned ${truncateNpub(norm, 10, 6)} (${res.removedEventsCount} public event(s) removed).`,
      });
      await loadData();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Failed to ban pubkey.');
    } finally {
      setManualBusy(false);
    }
  };

  return (
    <div className="admin-tab-body">
      {error && (
        <div className="callout" role="alert" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {/* 1. Merchants Directory */}
      <div className="sec-head" style={{ marginTop: 0 }}>
        <div className="sec-head-left">
          <span className="sec-index">DIRECTORY</span>
          <h2 className="sec-title">
            Registered <em>Merchants</em> ({formatCount(merchants.length)})
          </h2>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="search"
            className="input"
            style={{ width: '250px', padding: '0.45rem 0.7rem', fontSize: '0.86rem' }}
            placeholder="Filter by stall, name, or npub…"
            value={merchantSearch}
            onChange={(e) => setMerchantSearch(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-xs btn-subtle"
            disabled={loading}
            onClick={() => void loadData()}
          >
            {loading ? 'LOADING…' : 'REFRESH ↻'}
          </button>
        </div>
      </div>

      {loading && merchants.length === 0 ? (
        <div className="panel" style={{ padding: '1.75rem', textAlign: 'center', marginBottom: '1.75rem' }}>
          <span className="mono-micro muted">LOADING MERCHANT LEDGER…</span>
        </div>
      ) : filteredMerchants.length === 0 ? (
        <div style={{ marginBottom: '1.75rem' }}>
          <EmptyState
            eyebrow="NO MERCHANTS"
            title="No merchants found"
            description={
              merchantSearch
                ? 'No merchants match your search filter.'
                : 'Merchants appear here automatically as soon as they publish a storefront or listing.'
            }
          />
        </div>
      ) : (
        <div className="panel" style={{ overflowX: 'auto', marginBottom: '1.9rem' }}>
          <table className="ledger-table">
            <thead>
              <tr>
                <th>MERCHANT / STALL</th>
                <th>LISTINGS</th>
                <th>REVIEWS &amp; MEDIA</th>
                <th>STATUS</th>
                <th className="num">ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filteredMerchants.map((m) => {
                const isStaticBan = staticBlockedSet.has(m.pubkey);
                const isBusy = busyKey === m.pubkey;
                const banningThis = inlineBanPubkey === m.pubkey;

                return (
                  <React.Fragment key={m.pubkey}>
                    <tr style={isBusy ? { opacity: 0.6 } : undefined}>
                      <td>
                        <MerchantNameCell merchant={m} onNavigate={onNavigate} />
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.32rem', flexWrap: 'wrap' }}>
                          <span className="badge badge-olive">
                            {m.listingsCount.approved} APPROVED
                          </span>
                          {m.listingsCount.pending > 0 && (
                            <span className="badge badge-gold">
                              {m.listingsCount.pending} PENDING
                            </span>
                          )}
                          {m.listingsCount.rejected > 0 && (
                            <span className="badge badge-rust">
                              {m.listingsCount.rejected} REJECTED
                            </span>
                          )}
                          {m.listingsCount.removed > 0 && (
                            <span className="badge badge-neutral">
                              {m.listingsCount.removed} REMOVED
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="mono-micro">
                          {formatCount(m.totalReviews)} REVIEW(S) · {formatCount(m.blobCount)} BLOB(S)
                        </div>
                      </td>
                      <td>
                        {m.blocked ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', alignItems: 'flex-start' }}>
                            <span className="badge badge-rust">
                              {isStaticBan ? 'BANNED · STATIC' : 'BANNED'}
                            </span>
                            {m.blockedReason && (
                              <span className="mono-micro muted">{m.blockedReason}</span>
                            )}
                          </div>
                        ) : (
                          <span className="badge badge-olive">ACTIVE</span>
                        )}
                      </td>
                      <td className="num">
                        <div
                          style={{
                            display: 'inline-flex',
                            gap: '0.35rem',
                            flexWrap: 'wrap',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-xs btn-subtle"
                            onClick={() => onInspectMerchantQueue(m.pubkey)}
                          >
                            QUEUE ({m.totalListings})
                          </button>
                          {m.blocked ? (
                            isStaticBan ? (
                              <span className="mono-micro muted" style={{ alignSelf: 'center' }}>
                                ENV MANAGED
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-xs btn-olive"
                                disabled={isBusy}
                                onClick={() => void handleUnban(m.pubkey)}
                              >
                                {isBusy ? 'UNBANNING…' : 'UNBAN'}
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              className="btn btn-xs btn-rust-outline"
                              disabled={isBusy}
                              onClick={() => {
                                setInlineBanPubkey((prev) =>
                                  prev === m.pubkey ? null : m.pubkey,
                                );
                                setInlineBanReason('');
                                setInlineBanRemoveEvents(true);
                              }}
                            >
                              BAN
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {banningThis && (
                      <tr>
                        <td colSpan={5} style={{ background: 'var(--rust-soft)' }}>
                          <div
                            style={{
                              display: 'flex',
                              gap: '0.55rem',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span className="mono-micro" style={{ color: 'var(--rust)' }}>
                              BAN REASON:
                            </span>
                            <input
                              type="text"
                              className="input"
                              style={{ flex: '1 1 240px', padding: '0.42rem 0.65rem', fontSize: '0.86rem' }}
                              placeholder="Reason for banning this pubkey (required)…"
                              value={inlineBanReason}
                              onChange={(e) => setInlineBanReason(e.target.value)}
                            />
                            <label className="checkbox-row" style={{ fontSize: '0.82rem' }}>
                              <input
                                type="checkbox"
                                checked={inlineBanRemoveEvents}
                                onChange={(e) => setInlineBanRemoveEvents(e.target.checked)}
                              />
                              <span>Remove public events</span>
                            </label>
                            <button
                              type="button"
                              className="btn btn-xs btn-rust-outline"
                              disabled={!inlineBanReason.trim() || isBusy}
                              onClick={() => void handleConfirmInlineBan(m.pubkey)}
                            >
                              {isBusy ? 'BANNING…' : 'CONFIRM BAN'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              onClick={() => setInlineBanPubkey(null)}
                            >
                              CANCEL
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 2. Manual Ban Form + Active Bans Ledger */}
      <div className="sec-head">
        <div className="sec-head-left">
          <span className="sec-index">ENFORCEMENT</span>
          <h2 className="sec-title">
            Blocked <em>Pubkeys</em> ({formatCount(blocked.length)})
          </h2>
        </div>
      </div>

      <div className="admin-two-col">
        {/* Manual Ban Form */}
        <form className="panel admin-form-card" onSubmit={(e) => void handleManualBanSubmit(e)}>
          <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
            BAN PUBKEY ON RELAY &amp; BLOSSOM
          </div>
          {manualError && (
            <div className="callout" style={{ marginBottom: '0.85rem' }} role="alert">
              {manualError}
            </div>
          )}
          <div className="field-group">
            <label htmlFor="admin-ban-pubkey" className="field-label">
              NOSTR PUBKEY (`npub1…` OR 64-HEX) *
            </label>
            <input
              id="admin-ban-pubkey"
              type="text"
              className="input input-mono"
              required
              placeholder="npub1... or 64-char hex pubkey"
              value={manualPubkey}
              onChange={(e) => setManualPubkey(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label htmlFor="admin-ban-reason" className="field-label">
              MODERATION REASON *
            </label>
            <input
              id="admin-ban-reason"
              type="text"
              className="input"
              required
              placeholder="e.g. Repeated spam listings / fraudulent settlement address"
              value={manualReason}
              onChange={(e) => setManualReason(e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={manualRemoveEvents}
                onChange={(e) => setManualRemoveEvents(e.target.checked)}
              />
              <span>Also remove all public events from this pubkey</span>
            </label>
          </div>
          <button type="submit" className="btn btn-sm btn-rust-outline" disabled={manualBusy}>
            {manualBusy ? 'ENFORCING BAN…' : 'BAN PUBKEY & ENFORCE →'}
          </button>
        </form>

        {/* Active Bans List */}
        <div className="panel" style={{ overflowX: 'auto' }}>
          {blocked.length === 0 ? (
            <div style={{ padding: '2rem', textAlign: 'center' }}>
              <div className="mono-micro muted">NO BLOCKED PUBKEYS</div>
              <p className="muted" style={{ fontSize: '0.88rem', marginTop: '0.4rem' }}>
                Blocked keys are immediately rejected by both WebSocket relay writes and Blossom
                media uploads.
              </p>
            </div>
          ) : (
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>PUBKEY</th>
                  <th>REASON &amp; SOURCE</th>
                  <th className="num">ACTION</th>
                </tr>
              </thead>
              <tbody>
                {blocked.map((b) => {
                  const displayNpub =
                    b.npub ||
                    (() => {
                      try {
                        return pubkeyToNpub(b.pubkey);
                      } catch {
                        return b.pubkey;
                      }
                    })();
                  const isBusy = busyKey === b.pubkey;
                  return (
                    <tr key={`${b.pubkey}-${b.staticConfig ? 'static' : 'dyn'}`}>
                      <td>
                        <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--ink)' }}>
                          {truncateNpub(displayNpub, 12, 8)}
                        </div>
                        <div
                          className="mono-micro muted"
                          title={b.createdAt ? formatExactTimestamp(b.createdAt) : undefined}
                        >
                          {b.createdAt ? formatRelativeTime(b.createdAt).toUpperCase() : 'CONFIG'}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
                          {b.staticConfig ? (
                            <span className="badge badge-neutral">STATIC CONFIG</span>
                          ) : (
                            <span className="badge badge-rust">DYNAMIC BAN</span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.88rem', color: 'var(--ink-2)' }}>
                          {b.reason || 'Blocked by administrator'}
                        </div>
                      </td>
                      <td className="num">
                        {b.staticConfig ? (
                          <span className="mono-micro muted">ENV ONLY</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-xs btn-olive"
                            disabled={isBusy}
                            onClick={() => void handleUnban(b.pubkey)}
                          >
                            {isBusy ? 'UNBANNING…' : 'UNBAN'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
