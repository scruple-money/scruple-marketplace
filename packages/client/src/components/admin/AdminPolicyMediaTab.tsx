import React, { useCallback, useEffect, useState } from 'react';
import {
  pubkeyToNpub,
  truncateNpub,
  type BlossomBlobAdminDTO,
  type ModerationPolicy,
} from '@scruple-marketplace/shared';
import {
  deleteAdminBlob,
  fetchAdminBlobs,
  fetchAdminSettings,
  updateAdminSettings,
} from '../../lib/api-client';
import {
  copyToClipboard,
  formatExactTimestamp,
  formatRelativeTime,
  truncateMiddle,
} from '../../lib/format';
import { useMarketplace } from '../../state/MarketplaceContext';
import { EmptyState } from '../EmptyState';

export interface AdminPolicyMediaTabProps {
  onMutated: (feedback?: { tone: 'olive' | 'gold' | 'rust'; text: string }) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const AdminPolicyMediaTab: React.FC<AdminPolicyMediaTabProps> = ({ onMutated }) => {
  const { moderationPolicy, syncModerationPolicy } = useMarketplace();

  const [policy, setPolicy] = useState<ModerationPolicy>(moderationPolicy);
  const [savingPolicyKey, setSavingPolicyKey] = useState<keyof ModerationPolicy | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);

  const [blobs, setBlobs] = useState<BlossomBlobAdminDTO[]>([]);
  const [blobsLoading, setBlobsLoading] = useState(true);
  const [blobsError, setBlobsError] = useState<string | null>(null);
  const [pubkeyFilterInput, setPubkeyFilterInput] = useState('');
  const [appliedPubkeyFilter, setAppliedPubkeyFilter] = useState('');

  const [confirmDeleteSha, setConfirmDeleteSha] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingSha, setDeletingSha] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetchAdminSettings();
      if (res.policy) {
        setPolicy(res.policy);
        syncModerationPolicy(res.policy);
      }
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : 'Failed to load moderation settings.');
    }
  }, [syncModerationPolicy]);

  const loadBlobs = useCallback(async () => {
    setBlobsLoading(true);
    setBlobsError(null);
    try {
      const res = await fetchAdminBlobs({
        pubkey: appliedPubkeyFilter || undefined,
        limit: 60,
        offset: 0,
      });
      setBlobs(Array.isArray(res.blobs) ? res.blobs : []);
    } catch (err) {
      setBlobsError(err instanceof Error ? err.message : 'Failed to load Blossom media library.');
    } finally {
      setBlobsLoading(false);
    }
  }, [appliedPubkeyFilter]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    void loadBlobs();
  }, [loadBlobs]);

  const handleTogglePolicy = async (key: keyof ModerationPolicy) => {
    setSavingPolicyKey(key);
    setPolicyError(null);
    const nextValue = !policy[key];
    try {
      const res = await updateAdminSettings({ [key]: nextValue });
      setPolicy(res.policy);
      syncModerationPolicy(res.policy);
      onMutated({
        tone: 'olive',
        text: `Updated moderation policy: ${key} is now ${nextValue ? 'ON (approval required)' : 'OFF (auto-published)'}.`,
      });
    } catch (err) {
      setPolicyError(err instanceof Error ? err.message : 'Failed to save moderation policy.');
    } finally {
      setSavingPolicyKey(null);
    }
  };

  const handleDeleteBlob = async (sha256: string) => {
    setDeletingSha(sha256);
    setBlobsError(null);
    try {
      await deleteAdminBlob(
        sha256,
        deleteReason.trim() || 'Removed by administrator via Blossom media moderation',
      );
      setConfirmDeleteSha(null);
      setDeleteReason('');
      setBlobs((prev) => prev.filter((b) => b.sha256 !== sha256));
      onMutated({
        tone: 'rust',
        text: `Deleted Blossom blob ${truncateMiddle(sha256, 10, 8)} from disk and index.`,
      });
    } catch (err) {
      setBlobsError(err instanceof Error ? err.message : 'Failed to delete media blob.');
    } finally {
      setDeletingSha(null);
    }
  };

  const handleCopySha = async (sha256: string) => {
    if (await copyToClipboard(sha256)) {
      setCopiedSha(sha256);
      setTimeout(() => setCopiedSha((cur) => (cur === sha256 ? null : cur)), 1500);
    }
  };

  const policyControls: ReadonlyArray<{
    key: keyof ModerationPolicy;
    title: string;
    subtitle: string;
    recommended?: boolean;
  }> = [
    {
      key: 'listingsRequireApproval',
      title: 'Listings require admin approval (no auto-posting)',
      subtitle:
        'When ON, every new kind: 30402 listing and substantive edit enters the moderation queue and remains hidden from public search & WebSocket subscribers until approved.',
      recommended: true,
    },
    {
      key: 'stallsRequireApproval',
      title: 'Merchant stalls require admin approval',
      subtitle:
        'When ON, new or updated kind: 30017 merchant storefront profiles await review before appearing publicly.',
    },
    {
      key: 'reviewsRequireApproval',
      title: 'Reviews require admin approval',
      subtitle:
        'When ON, buyer kind: 30404 reviews enter pre-moderation before contributing to public storefront reputation.',
    },
  ];

  return (
    <div className="admin-tab-body">
      {/* 1. Live Policy Controls */}
      <div className="sec-head" style={{ marginTop: 0 }}>
        <div className="sec-head-left">
          <span className="sec-index">RELAY POLICY</span>
          <h2 className="sec-title">
            Pre-Moderation <em>Controls</em>
          </h2>
        </div>
        <span className="mono-micro muted">SAVES LIVE TO SQLITE · EFFECTIVE IMMEDIATELY</span>
      </div>

      {policyError && (
        <div className="callout" style={{ marginBottom: '1rem' }} role="alert">
          {policyError}
        </div>
      )}

      {!policy.listingsRequireApproval && (
        <div className="callout" style={{ marginBottom: '1rem' }} role="alert">
          <strong>Auto-posting is currently enabled for listings.</strong> New merchant listings
          will immediately appear in the public catalog and NIP-50 search without admin review.
        </div>
      )}

      <div className="panel" style={{ marginBottom: '1.9rem' }}>
        {policyControls.map((ctrl) => {
          const enabled = policy[ctrl.key];
          const isSaving = savingPolicyKey === ctrl.key;
          return (
            <div key={ctrl.key} className="admin-policy-row">
              <div style={{ minWidth: 0, flex: '1 1 320px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '0.96rem', color: 'var(--ink)' }}>{ctrl.title}</strong>
                  {ctrl.recommended && <span className="badge badge-olive">DEFAULT ON</span>}
                </div>
                <p className="muted" style={{ fontSize: '0.86rem', marginTop: '0.25rem' }}>
                  {ctrl.subtitle}
                </p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexShrink: 0 }}>
                <span className={`badge ${enabled ? 'badge-olive' : 'badge-neutral'}`}>
                  {enabled ? 'APPROVAL REQUIRED' : 'AUTO-PUBLISH'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  className={`admin-toggle-btn${enabled ? ' on' : ''}`}
                  disabled={savingPolicyKey !== null}
                  onClick={() => void handleTogglePolicy(ctrl.key)}
                >
                  {isSaving ? 'SAVING…' : enabled ? 'ON ✓' : 'OFF'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* 2. Blossom Media Library */}
      <div className="sec-head">
        <div className="sec-head-left">
          <span className="sec-index">BLOSSOM MEDIA</span>
          <h2 className="sec-title">
            Uploaded <em>Blobs</em> ({blobs.length})
          </h2>
        </div>

        <form
          style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedPubkeyFilter(pubkeyFilterInput.trim());
          }}
        >
          <input
            type="text"
            className="input input-mono"
            style={{ width: '240px', padding: '0.42rem 0.65rem', fontSize: '0.78rem' }}
            placeholder="Filter uploader npub or hex…"
            value={pubkeyFilterInput}
            onChange={(e) => setPubkeyFilterInput(e.target.value)}
          />
          <button type="submit" className="btn btn-xs">
            FILTER
          </button>
          {(appliedPubkeyFilter || pubkeyFilterInput) && (
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => {
                setPubkeyFilterInput('');
                setAppliedPubkeyFilter('');
              }}
            >
              CLEAR
            </button>
          )}
          <button
            type="button"
            className="btn btn-xs btn-subtle"
            disabled={blobsLoading}
            onClick={() => void loadBlobs()}
          >
            {blobsLoading ? 'LOADING…' : 'REFRESH ↻'}
          </button>
        </form>
      </div>

      {blobsError && (
        <div className="callout" style={{ marginBottom: '1rem' }} role="alert">
          {blobsError}
        </div>
      )}

      {blobsLoading && blobs.length === 0 ? (
        <div className="panel" style={{ padding: '2rem', textAlign: 'center' }}>
          <span className="mono-micro muted">LOADING BLOSSOM MEDIA INDEX…</span>
        </div>
      ) : blobs.length === 0 ? (
        <EmptyState
          eyebrow="MEDIA LIBRARY"
          title="No Blossom media blobs found"
          description={
            appliedPubkeyFilter
              ? 'No uploaded media files match that uploader pubkey.'
              : 'Images uploaded by merchants to the Blossom media server appear here for inspection and takedown.'
          }
        />
      ) : (
        <div className="admin-blob-grid">
          {blobs.map((blob) => {
            const isImage = blob.mimeType.startsWith('image/');
            const uploaderNpub = (() => {
              try {
                return pubkeyToNpub(blob.pubkey);
              } catch {
                return blob.pubkey;
              }
            })();
            const confirming = confirmDeleteSha === blob.sha256;
            const isDeleting = deletingSha === blob.sha256;

            return (
              <div key={blob.sha256} className="admin-blob-card">
                <a
                  href={blob.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="admin-blob-preview"
                  title="Open raw media file"
                >
                  {isImage ? (
                    <img src={blob.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="mono-micro muted">{blob.mimeType}</span>
                  )}
                </a>

                <div className="admin-blob-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.4rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="admin-copy-chip"
                      title={`Copy SHA-256: ${blob.sha256}`}
                      onClick={() => void handleCopySha(blob.sha256)}
                    >
                      {copiedSha === blob.sha256
                        ? 'COPIED SHA ✓'
                        : truncateMiddle(blob.sha256, 10, 6)}
                    </button>
                    <span className="mono-micro muted">{formatBytes(blob.size)}</span>
                  </div>

                  <div className="mono-micro muted" style={{ marginTop: '0.32rem' }}>
                    {blob.mimeType} ·{' '}
                    <span title={formatExactTimestamp(blob.uploadedAt || blob.createdAt)}>
                      {formatRelativeTime(blob.uploadedAt || blob.createdAt).toUpperCase()}
                    </span>
                  </div>

                  <div className="mono-micro muted" style={{ marginTop: '0.2rem' }}>
                    BY {truncateNpub(uploaderNpub, 10, 6)}
                  </div>

                  {confirming ? (
                    <div style={{ marginTop: '0.65rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <input
                        type="text"
                        className="input"
                        style={{ padding: '0.38rem 0.55rem', fontSize: '0.8rem' }}
                        placeholder="Optional takedown reason…"
                        value={deleteReason}
                        onChange={(e) => setDeleteReason(e.target.value)}
                      />
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        <button
                          type="button"
                          className="btn btn-xs btn-rust-outline"
                          style={{ flex: 1 }}
                          disabled={isDeleting}
                          onClick={() => void handleDeleteBlob(blob.sha256)}
                        >
                          {isDeleting ? 'DELETING…' : 'CONFIRM DELETE'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs btn-ghost"
                          disabled={isDeleting}
                          onClick={() => {
                            setConfirmDeleteSha(null);
                            setDeleteReason('');
                          }}
                        >
                          CANCEL
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ marginTop: '0.65rem', display: 'flex', gap: '0.4rem' }}>
                      <a
                        href={blob.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-xs btn-subtle"
                        style={{ flex: 1 }}
                      >
                        OPEN ↗
                      </a>
                      <button
                        type="button"
                        className="btn btn-xs btn-rust-outline"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setConfirmDeleteSha(blob.sha256);
                          setDeleteReason('');
                        }}
                      >
                        DELETE BLOB
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
