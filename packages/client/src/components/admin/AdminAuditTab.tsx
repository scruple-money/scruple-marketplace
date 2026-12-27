import React, { useCallback, useEffect, useState } from 'react';
import {
  MODERATION_ACTIONS,
  normalizePubkey,
  truncateNpub,
  type ModerationAuditEntryDTO,
} from '@scruple-marketplace/shared';
import { fetchAdminAuditLog } from '../../lib/api-client';
import {
  copyToClipboard,
  formatExactTimestamp,
  formatRelativeTime,
  truncateMiddle,
} from '../../lib/format';
import { EmptyState } from '../EmptyState';

const AUDIT_PAGE_SIZE = 30;

function actionBadgeTone(action: string): 'olive' | 'rust' | 'gold' | 'neutral' {
  switch (action) {
    case 'approve':
    case 'restore':
    case 'unban_pubkey':
      return 'olive';
    case 'reject':
    case 'remove':
    case 'ban_pubkey':
    case 'delete_blob':
    case 'revoke_api_key':
      return 'rust';
    case 'update_settings':
    case 'create_api_key':
      return 'gold';
    default:
      return 'neutral';
  }
}

function formatActorLabel(entry: ModerationAuditEntryDTO): string {
  const metaName =
    entry.metadata && typeof entry.metadata.keyName === 'string'
      ? entry.metadata.keyName
      : null;
  if (metaName) return metaName;
  if (normalizePubkey(entry.actorId)) {
    return truncateNpub(entry.actorId, 10, 6);
  }
  return truncateMiddle(entry.actorId, 16, 8);
}

export const AdminAuditTab: React.FC = () => {
  const [entries, setEntries] = useState<ModerationAuditEntryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [actionFilter, setActionFilter] = useState<string>('all');
  const [actorInput, setActorInput] = useState('');
  const [appliedActor, setAppliedActor] = useState('');
  const [offset, setOffset] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminAuditLog({
        action: actionFilter !== 'all' ? actionFilter : undefined,
        actor: appliedActor || undefined,
        limit: AUDIT_PAGE_SIZE,
        offset,
      });
      setEntries(Array.isArray(res.entries) ? res.entries : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load moderation audit log.');
    } finally {
      setLoading(false);
    }
  }, [actionFilter, appliedActor, offset]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const handleCopyTarget = async (id: string) => {
    if (await copyToClipboard(id)) {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    }
  };

  return (
    <div className="admin-tab-body">
      {/* Filter Bar */}
      <form
        className="admin-filter-panel panel"
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setAppliedActor(actorInput.trim());
        }}
      >
        <div className="admin-search-row">
          <select
            className="select"
            style={{ width: 'auto', minWidth: '190px' }}
            aria-label="Filter by moderation action"
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value);
              setOffset(0);
            }}
          >
            <option value="all">ALL ACTIONS</option>
            {MODERATION_ACTIONS.map((act) => (
              <option key={act} value={act}>
                {act.replace(/_/g, ' ').toUpperCase()}
              </option>
            ))}
          </select>

          <input
            type="text"
            className="input input-mono"
            placeholder="Filter by actor pubkey, agent key ID, or label…"
            value={actorInput}
            onChange={(e) => setActorInput(e.target.value)}
          />

          <button type="submit" className="btn btn-sm">
            FILTER
          </button>

          {(actionFilter !== 'all' || appliedActor || actorInput) && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                setActionFilter('all');
                setActorInput('');
                setAppliedActor('');
                setOffset(0);
              }}
            >
              CLEAR
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm btn-subtle"
            disabled={loading}
            onClick={() => void loadAudit()}
          >
            {loading ? 'LOADING…' : 'REFRESH ↻'}
          </button>
        </div>
      </form>

      {error && (
        <div className="callout" role="alert" style={{ marginBottom: '1rem' }}>
          {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="panel" style={{ padding: '2rem', textAlign: 'center' }}>
          <span className="mono-micro muted">LOADING AUDIT LEDGER…</span>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          eyebrow="IMMUTABLE AUDIT LOG"
          title="No audit entries recorded yet"
          description="Every human admin action and personal AI agent MCP tool invocation is logged chronologically here."
        />
      ) : (
        <>
          <div className="panel" style={{ overflowX: 'auto' }}>
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>TIMESTAMP</th>
                  <th>ACTOR</th>
                  <th>ACTION</th>
                  <th>TARGET</th>
                  <th>TRANSITION</th>
                  <th>REASON</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const isHumanAdmin = entry.actorType === 'admin';
                  const actorLabel = formatActorLabel(entry);
                  const tone = actionBadgeTone(entry.action);

                  return (
                    <tr key={entry.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div className="mono-micro" style={{ color: 'var(--ink)' }}>
                          {formatRelativeTime(entry.createdAt).toUpperCase()}
                        </div>
                        <div className="mono-micro muted">
                          {formatExactTimestamp(entry.createdAt)}
                        </div>
                      </td>

                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.24rem', alignItems: 'flex-start' }}>
                          {isHumanAdmin ? (
                            <>
                              <span className="badge badge-olive">ADMIN</span>
                              <span className="mono-micro muted">{actorLabel}</span>
                            </>
                          ) : (
                            <>
                              <span className="badge badge-gold">AGENT: {actorLabel}</span>
                              <span className="mono-micro muted">
                                {entry.actorType.toUpperCase()}
                              </span>
                            </>
                          )}
                        </div>
                      </td>

                      <td>
                        <span className={`badge badge-${tone}`}>
                          {entry.action.replace(/_/g, ' ').toUpperCase()}
                        </span>
                      </td>

                      <td>
                        <div className="mono-micro muted">{entry.targetType.toUpperCase()}</div>
                        <button
                          type="button"
                          className="admin-copy-chip"
                          title={`Copy ${entry.targetId}`}
                          onClick={() => void handleCopyTarget(entry.targetId)}
                        >
                          {copiedId === entry.targetId
                            ? 'COPIED ✓'
                            : truncateMiddle(entry.targetId, 10, 6)}
                        </button>
                      </td>

                      <td style={{ whiteSpace: 'nowrap' }}>
                        {entry.previousStatus || entry.newStatus ? (
                          <span className="mono-micro" style={{ color: 'var(--ink-2)' }}>
                            {(entry.previousStatus ?? '—').toUpperCase()} →{' '}
                            {(entry.newStatus ?? '—').toUpperCase()}
                          </span>
                        ) : (
                          <span className="mono-micro muted">—</span>
                        )}
                      </td>

                      <td style={{ maxWidth: '320px', fontSize: '0.88rem' }}>
                        {entry.reason ? (
                          <span>{entry.reason}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="admin-results-bar" style={{ marginTop: '0.85rem' }}>
            <span className="mono-micro muted">
              SHOWING {entries.length} ENTRY(IES) (OFFSET {offset})
            </span>
            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <button
                type="button"
                className="btn btn-xs btn-subtle"
                disabled={offset === 0 || loading}
                onClick={() => setOffset((o) => Math.max(0, o - AUDIT_PAGE_SIZE))}
              >
                ← NEWER
              </button>
              <button
                type="button"
                className="btn btn-xs btn-subtle"
                disabled={entries.length < AUDIT_PAGE_SIZE || loading}
                onClick={() => setOffset((o) => o + AUDIT_PAGE_SIZE)}
              >
                OLDER →
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
