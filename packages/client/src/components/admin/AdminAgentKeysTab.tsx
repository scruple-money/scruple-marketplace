import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  API_KEY_SCOPES,
  type ApiKeyRecordDTO,
  type ApiKeyScope,
  type CreatedApiKeyDTO,
} from '@scruple-marketplace/shared';
import {
  createAdminApiKey,
  fetchAdminApiKeys,
  revokeAdminApiKey,
} from '../../lib/api-client';
import {
  copyToClipboard,
  formatExactTimestamp,
  formatRelativeTime,
} from '../../lib/format';

export interface AdminAgentKeysTabProps {
  mcpEndpoint: string;
  onMutated: (feedback?: { tone: 'olive' | 'gold' | 'rust'; text: string }) => void;
}

const SCOPE_META: Record<ApiKeyScope, { label: string; description: string }> = {
  'moderation:read': {
    label: 'moderation:read',
    description: 'Inspect queue items, stats, merchants, media blobs, and audit log.',
  },
  'moderation:write': {
    label: 'moderation:write',
    description: 'Approve, reject, remove, restore submissions and delete Blossom blobs.',
  },
  'merchants:manage': {
    label: 'merchants:manage',
    description: 'Ban and unban merchant public keys across relay & Blossom.',
  },
  'settings:manage': {
    label: 'settings:manage',
    description: 'Toggle live pre-moderation policy settings.',
  },
  'mcp:access': {
    label: 'mcp:access',
    description: 'Authenticate to the Streamable HTTP MCP server at POST /mcp.',
  },
};

const MCP_TOOLS: ReadonlyArray<{ name: string; scope: ApiKeyScope }> = [
  { name: 'marketplace_get_stats', scope: 'moderation:read' },
  { name: 'marketplace_list_queue', scope: 'moderation:read' },
  { name: 'marketplace_inspect_event', scope: 'moderation:read' },
  { name: 'marketplace_approve_item', scope: 'moderation:write' },
  { name: 'marketplace_reject_item', scope: 'moderation:write' },
  { name: 'marketplace_remove_item', scope: 'moderation:write' },
  { name: 'marketplace_restore_item', scope: 'moderation:write' },
  { name: 'marketplace_list_merchants', scope: 'moderation:read' },
  { name: 'marketplace_ban_pubkey', scope: 'merchants:manage' },
  { name: 'marketplace_unban_pubkey', scope: 'merchants:manage' },
  { name: 'marketplace_delete_media', scope: 'moderation:write' },
  { name: 'marketplace_get_audit_log', scope: 'moderation:read' },
  { name: 'marketplace_update_policy', scope: 'settings:manage' },
];

function buildMcpClientConfig(mcpUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'scruple-marketplace': {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

export const AdminAgentKeysTab: React.FC<AdminAgentKeysTabProps> = ({
  mcpEndpoint,
  onMutated,
}) => {
  const [keys, setKeys] = useState<ApiKeyRecordDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<ApiKeyScope[]>([
    'moderation:read',
    'moderation:write',
    'merchants:manage',
    'mcp:access',
  ]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<CreatedApiKeyDTO | null>(null);

  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const secretReceiptRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (createdKey && secretReceiptRef.current) {
      secretReceiptRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [createdKey]);

  const fullMcpUrl = useMemo(() => {
    const cleanPath = (mcpEndpoint || '/mcp').startsWith('/')
      ? mcpEndpoint || '/mcp'
      : `/${mcpEndpoint}`;
    if (typeof window !== 'undefined' && window.location?.origin) {
      return `${window.location.origin}${cleanPath}`;
    }
    return `https://marketplace.scruple.money${cleanPath}`;
  }, [mcpEndpoint]);

  const sampleMcpConfig = useMemo(
    () => buildMcpClientConfig(fullMcpUrl, 'smk_your_scoped_agent_token'),
    [fullMcpUrl],
  );

  const sampleCurl = useMemo(
    () =>
      `curl -sS -X POST "${fullMcpUrl}" \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer smk_your_scoped_agent_token" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    [fullMcpUrl],
  );

  const loadKeys = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminApiKeys();
      setKeys(Array.isArray(res.keys) ? res.keys : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const copyWithLabel = async (id: string, text: string) => {
    if (await copyToClipboard(text)) {
      setCopiedKey(id);
      setTimeout(() => setCopiedKey((cur) => (cur === id ? null : cur)), 1800);
    }
  };

  const toggleScope = (scope: ApiKeyScope) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const applyPreset = (preset: 'full' | 'auditor' | 'all') => {
    if (preset === 'full') {
      setSelectedScopes(['moderation:read', 'moderation:write', 'merchants:manage', 'mcp:access']);
    } else if (preset === 'auditor') {
      setSelectedScopes(['moderation:read', 'mcp:access']);
    } else {
      setSelectedScopes([...API_KEY_SCOPES]);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!name.trim()) {
      setCreateError('Enter a descriptive name for this agent API key.');
      return;
    }
    if (selectedScopes.length === 0) {
      setCreateError('Select at least one permission scope.');
      return;
    }

    setCreating(true);
    try {
      const created = await createAdminApiKey({
        name: name.trim(),
        scopes: selectedScopes,
      });
      setCreatedKey(created);
      setName('');
      onMutated({
        tone: 'olive',
        text: `Generated scoped API key "${created.name}" (${created.keyPrefix}…). Copy the secret now — it is shown once.`,
      });
      await loadKeys();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create API key.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (record: ApiKeyRecordDTO) => {
    setRevokingId(record.id);
    try {
      await revokeAdminApiKey(record.id);
      setConfirmRevokeId(null);
      if (createdKey?.id === record.id) {
        setCreatedKey(null);
      }
      onMutated({
        tone: 'rust',
        text: `Revoked API key "${record.name}" (${record.keyPrefix}…).`,
      });
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke API key.');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="admin-tab-body">
      {/* 1. One-Time Secret Reveal Box (shown prominently at top whenever a new key is minted) */}
      {createdKey && (
        <div
          ref={secretReceiptRef}
          className="receipt admin-secret-receipt"
          style={{ marginBottom: '1.6rem' }}
          role="region"
          aria-label="Newly generated API key secret"
        >
          <span className="stamp">SHOWN ONCE</span>
          <div className="receipt-header">
            AGENT KEY CREATED · {createdKey.name.toUpperCase()}
          </div>

          <div className="callout" style={{ marginBottom: '0.9rem' }}>
            Store this bearer token immediately in your personal agent&apos;s secret vault. The
            server only stores a SHA-256 hash — this plaintext secret cannot be retrieved again once
            you leave or dismiss this card.
          </div>

          <div className="field-group">
            <label className="field-label">BEARER TOKEN</label>
            <div className="admin-endpoint-bar">
              <code className="admin-endpoint-url" data-testid="created-api-key-token">
                {createdKey.token}
              </code>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => void copyWithLabel('new-token', createdKey.token)}
              >
                {copiedKey === 'new-token' ? 'COPIED TOKEN ✓' : 'COPY TOKEN'}
              </button>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">READY-TO-PASTE MCP CLIENT CONFIG</label>
            <div className="code-block" style={{ margin: 0 }}>
              <div className="code-block-chrome">
                <div className="code-chrome-left">
                  <span className="code-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="code-lang">mcp-client.json · pre-filled</span>
                </div>
                <button
                  type="button"
                  className="code-copy-btn"
                  onClick={() =>
                    void copyWithLabel(
                      'new-mcp-json',
                      buildMcpClientConfig(fullMcpUrl, createdKey.token),
                    )
                  }
                >
                  {copiedKey === 'new-mcp-json' ? 'COPIED ✓' : 'COPY MCP CONFIG'}
                </button>
              </div>
              <pre>
                <code>{buildMcpClientConfig(fullMcpUrl, createdKey.token)}</code>
              </pre>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => setCreatedKey(null)}
            >
              I HAVE SAVED THIS SECRET · DISMISS ×
            </button>
          </div>
        </div>
      )}

      {/* 2. Create Scoped Agent Key Form + Active/Revoked Ledger */}
      <div className="admin-keys-layout" style={{ marginBottom: '1.6rem' }}>
        <form className="panel admin-form-card" onSubmit={(e) => void handleCreate(e)}>
          <div className="eyebrow" style={{ marginBottom: '0.75rem' }}>
            MINT SCOPED AGENT API KEY
          </div>

          {createError && (
            <div className="callout" style={{ marginBottom: '0.85rem' }} role="alert">
              {createError}
            </div>
          )}

          <div className="field-group">
            <label htmlFor="admin-key-name" className="field-label">
              KEY LABEL *
            </label>
            <input
              id="admin-key-name"
              type="text"
              className="input"
              required
              maxLength={80}
              placeholder="e.g. Moderation Agent — Primary"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field-group">
            <label className="field-label">QUICK PRESETS</label>
            <div className="filter-pill-list">
              <button
                type="button"
                className="filter-pill"
                onClick={() => applyPreset('full')}
              >
                FULL MODERATION AGENT
              </button>
              <button
                type="button"
                className="filter-pill"
                onClick={() => applyPreset('auditor')}
              >
                READ-ONLY AUDITOR
              </button>
              <button
                type="button"
                className="filter-pill"
                onClick={() => applyPreset('all')}
              >
                ALL SCOPES
              </button>
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">PERMISSION SCOPES ({selectedScopes.length}/5) *</label>
            <div className="admin-scope-list">
              {API_KEY_SCOPES.map((scope) => {
                const checked = selectedScopes.includes(scope);
                const meta = SCOPE_META[scope];
                return (
                  <label
                    key={scope}
                    className={`admin-scope-item${checked ? ' selected' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleScope(scope)}
                    />
                    <div>
                      <div className="mono" style={{ fontSize: '0.76rem', fontWeight: 600 }}>
                        {meta.label}
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
                        {meta.description}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <button type="submit" className="btn btn-sm" disabled={creating}>
            {creating ? 'GENERATING KEY…' : 'GENERATE AGENT KEY →'}
          </button>
        </form>

        {/* Keys Ledger */}
        <div className="panel" style={{ overflowX: 'auto' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0.8rem 1rem',
              borderBottom: '1px solid var(--line-strong)',
              background: 'var(--surface-tint)',
            }}
          >
            <span className="mono-micro">ISSUED API KEYS ({keys.length})</span>
            <button
              type="button"
              className="btn btn-xs btn-subtle"
              disabled={loading}
              onClick={() => void loadKeys()}
            >
              {loading ? 'LOADING…' : 'REFRESH ↻'}
            </button>
          </div>

          {error && (
            <div className="callout" style={{ margin: '0.85rem' }} role="alert">
              {error}
            </div>
          )}

          {loading && keys.length === 0 ? (
            <div style={{ padding: '1.75rem', textAlign: 'center' }}>
              <span className="mono-micro muted">LOADING API KEYS…</span>
            </div>
          ) : keys.length === 0 ? (
            <div style={{ padding: '2rem', textAlign: 'center' }}>
              <div className="mono-micro muted">NO AGENT KEYS ISSUED YET</div>
              <p className="muted" style={{ fontSize: '0.88rem', marginTop: '0.4rem' }}>
                Generate a scoped <code className="inline-code">smk_…</code> bearer key to connect
                your personal moderation agent via MCP or REST.
              </p>
            </div>
          ) : (
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>NAME &amp; PREFIX</th>
                  <th>SCOPES</th>
                  <th>ACTIVITY</th>
                  <th className="num">ACTION</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((rec) => {
                  const isRevoked = rec.revokedAt !== null;
                  const confirming = confirmRevokeId === rec.id;
                  const isBusy = revokingId === rec.id;
                  return (
                    <tr key={rec.id} style={isRevoked ? { opacity: 0.6 } : undefined}>
                      <td style={{ minWidth: '150px' }}>
                        <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{rec.name}</div>
                        <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                          {rec.keyPrefix}…
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.28rem', flexWrap: 'wrap' }}>
                          {rec.scopes.map((s) => (
                            <span key={s} className="badge badge-neutral">
                              {s}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div
                          className="mono-micro muted"
                          title={formatExactTimestamp(rec.createdAt)}
                        >
                          CREATED {formatRelativeTime(rec.createdAt).toUpperCase()}
                        </div>
                        <div className="mono-micro muted" style={{ marginTop: '0.18rem' }}>
                          {rec.lastUsedAt
                            ? `USED ${formatRelativeTime(rec.lastUsedAt).toUpperCase()}`
                            : 'NEVER USED'}
                        </div>
                      </td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>
                        {isRevoked ? (
                          <span className="badge badge-neutral">REVOKED</span>
                        ) : confirming ? (
                          <div style={{ display: 'inline-flex', gap: '0.3rem', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn-xs btn-rust-outline"
                              disabled={isBusy}
                              onClick={() => void handleRevoke(rec)}
                            >
                              {isBusy ? 'REVOKING…' : 'CONFIRM'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              disabled={isBusy}
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              CANCEL
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-xs btn-rust-outline"
                            onClick={() => setConfirmRevokeId(rec.id)}
                          >
                            REVOKE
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

      {/* 3. Prominent Streamable HTTP MCP Endpoint Reference Card */}
      <div className="receipt">
        <span className="stamp stamp-olive">MCP 2025-03-26</span>
        <div className="receipt-header">
          STREAMABLE HTTP MODEL CONTEXT PROTOCOL · PERSONAL MODERATION AGENT ENDPOINT
        </div>

        <div className="admin-endpoint-bar">
          <span className="badge badge-olive">POST</span>
          <code className="admin-endpoint-url">{fullMcpUrl}</code>
          <button
            type="button"
            className="btn btn-xs btn-subtle"
            onClick={() => void copyWithLabel('mcp-url', fullMcpUrl)}
          >
            {copiedKey === 'mcp-url' ? 'COPIED ✓' : 'COPY ENDPOINT'}
          </button>
        </div>

        <p className="muted" style={{ fontSize: '0.9rem', margin: '0.75rem 0 1rem' }}>
          Connect your personal AI moderation agent over standard JSON-RPC 2.0 Streamable HTTP with
          a scoped <code className="inline-code">smk_…</code> Bearer token. Private NIP-59 order
          messages (<code className="inline-code">kind: 1059</code> /{' '}
          <code className="inline-code">1420</code>) are strictly excluded from all MCP tools and
          resources.
        </p>

        {/* Available Tools & Resources */}
        <div style={{ marginBottom: '1rem' }}>
          <div className="mono-micro muted" style={{ marginBottom: '0.45rem' }}>
            EXPOSED MODERATION TOOLS ({MCP_TOOLS.length}) &amp; RESOURCES (3)
          </div>
          <div className="admin-tool-grid">
            {MCP_TOOLS.map((tool) => (
              <div key={tool.name} className="admin-tool-chip">
                <code className="mono" style={{ fontSize: '0.72rem', color: 'var(--ink)' }}>
                  {tool.name}
                </code>
                <span className="mono-micro muted">{tool.scope}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
            <span className="badge badge-neutral">RESOURCE: marketplace://stats</span>
            <span className="badge badge-neutral">RESOURCE: marketplace://policy</span>
            <span className="badge badge-neutral">RESOURCE: marketplace://queue/pending</span>
          </div>
        </div>

        {/* Copyable MCP Config & Curl */}
        <div className="admin-two-col">
          <div className="code-block" style={{ margin: 0 }}>
            <div className="code-block-chrome">
              <div className="code-chrome-left">
                <span className="code-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="code-lang">mcp-client.json</span>
              </div>
              <button
                type="button"
                className="code-copy-btn"
                onClick={() => void copyWithLabel('sample-mcp', sampleMcpConfig)}
              >
                {copiedKey === 'sample-mcp' ? 'COPIED ✓' : 'COPY'}
              </button>
            </div>
            <pre>
              <code>{sampleMcpConfig}</code>
            </pre>
          </div>

          <div className="code-block" style={{ margin: 0 }}>
            <div className="code-block-chrome">
              <div className="code-chrome-left">
                <span className="code-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <span className="code-lang">curl · tools/list</span>
              </div>
              <button
                type="button"
                className="code-copy-btn"
                onClick={() => void copyWithLabel('sample-curl', sampleCurl)}
              >
                {copiedKey === 'sample-curl' ? 'COPIED ✓' : 'COPY'}
              </button>
            </div>
            <pre>
              <code>{sampleCurl}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
