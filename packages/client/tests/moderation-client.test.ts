import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PENDING_REVIEW_OK_MESSAGE,
  PENDING_REVIEW_OK_PREFIX,
} from '@scruple-marketplace/shared';
import {
  approveAdminEvent,
  blockAdminPubkey,
  buildDefaultAppConfig,
  buildNip98VerifyTemplate,
  createAdminApiKey,
  deleteAdminBlob,
  fetchAdminAuditLog,
  fetchAdminQueue,
  fetchAuthSession,
  fetchMySubmissions,
  rejectAdminEvent,
  restoreAdminEvent,
  unbanAdminPubkey,
  updateAdminSettings,
} from '../src/lib/api-client';
import { LocalKeySigner } from '../src/lib/signer';
import { MarketplaceRelayClient } from '../src/lib/relay-client';

function mockFetchJson(payload: unknown, status = 200) {
  const fn = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

describe('Client moderation & admin API plumbing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('builds a valid NIP-98 kind:27235 challenge verification event template', async () => {
    const signer = LocalKeySigner.generate();
    const template = buildNip98VerifyTemplate(
      'chal-abc-123',
      'https://marketplace.scruple.money/api/auth/verify',
      1700000000,
    );
    expect(template.kind).toBe(27235);
    expect(template.created_at).toBe(1700000000);
    expect(template.tags).toEqual([
      ['u', 'https://marketplace.scruple.money/api/auth/verify'],
      ['method', 'POST'],
      ['challenge', 'chal-abc-123'],
    ]);
    const signed = await signer.signEvent(template);
    expect(signed.kind).toBe(27235);
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
  });

  it('includes default moderation policy and MCP endpoint in fallback config', () => {
    const cfg = buildDefaultAppConfig();
    expect(cfg.moderationPolicy?.listingsRequireApproval).toBe(true);
    expect(cfg.mcpEndpoint).toBe('/mcp');
  });

  it('sends credentials: include on auth, submission, and admin requests', async () => {
    const fetchMock = mockFetchJson({
      authenticated: true,
      pubkey: 'ab'.repeat(32),
      isAdmin: true,
      actorType: 'admin',
      actorId: 'ab'.repeat(32),
      scopes: ['moderation:read'],
      adminConfigured: true,
      devMode: false,
      policy: {
        listingsRequireApproval: true,
        stallsRequireApproval: false,
        reviewsRequireApproval: false,
      },
      mcpEndpoint: '/mcp',
    });

    await fetchAuthSession();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/session',
      expect.objectContaining({ credentials: 'include' }),
    );

    mockFetchJson({ pubkey: 'ab'.repeat(32), submissions: [] });
    await fetchMySubmissions();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/submissions/mine',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('serializes queue, audit, ban, blob, settings, and API key admin endpoints cleanly', async () => {
    const queueFetch = mockFetchJson({ items: [], total: 0 });
    await fetchAdminQueue({
      status: 'pending',
      kind: 30402,
      search: 'node',
      limit: 20,
      offset: 0,
    });
    expect(queueFetch).toHaveBeenCalledWith(
      '/api/admin/queue?status=pending&kind=30402&search=node&limit=20&offset=0',
      expect.objectContaining({ credentials: 'include' }),
    );

    const approveFetch = mockFetchJson({ ok: true, item: {}, previousStatus: 'pending' });
    await approveAdminEvent('ev123', 'Looks good');
    expect(approveFetch).toHaveBeenCalledWith(
      '/api/admin/events/ev123/approve',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ reason: 'Looks good' }),
      }),
    );

    const rejectFetch = mockFetchJson({ ok: true, item: {}, previousStatus: 'pending' });
    await rejectAdminEvent('ev123', 'Incomplete details');
    expect(rejectFetch).toHaveBeenCalledWith(
      '/api/admin/events/ev123/reject',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: 'Incomplete details' }),
      }),
    );

    const restoreFetch = mockFetchJson({ ok: true, item: {}, previousStatus: 'rejected' });
    await restoreAdminEvent('ev123', { targetStatus: 'approved', reason: 'Appealed' });
    expect(restoreFetch).toHaveBeenCalledWith(
      '/api/admin/events/ev123/restore',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ targetStatus: 'approved', reason: 'Appealed' }),
      }),
    );

    const banFetch = mockFetchJson({ ok: true, blocked: {}, removedEventsCount: 2 });
    await blockAdminPubkey({ pubkey: 'cd'.repeat(32), reason: 'Spam', removeEvents: true });
    expect(banFetch).toHaveBeenCalledWith(
      '/api/admin/blocked',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ pubkey: 'cd'.repeat(32), reason: 'Spam', removeEvents: true }),
      }),
    );

    const unbanFetch = mockFetchJson({ ok: true, unblocked: true });
    await unbanAdminPubkey('cd'.repeat(32), 'Resolved');
    expect(unbanFetch).toHaveBeenCalledWith(
      `/api/admin/blocked/${'cd'.repeat(32)}?reason=Resolved`,
      expect.objectContaining({ method: 'DELETE' }),
    );

    const blobFetch = mockFetchJson({ ok: true, deleted: true });
    await deleteAdminBlob('ef'.repeat(32), 'Illegal media');
    expect(blobFetch).toHaveBeenCalledWith(
      `/api/admin/blobs/${'ef'.repeat(32)}?reason=Illegal+media`,
      expect.objectContaining({ method: 'DELETE' }),
    );

    const auditFetch = mockFetchJson({ entries: [] });
    await fetchAdminAuditLog({ action: 'approve', actor: 'agent', limit: 30, offset: 0 });
    expect(auditFetch).toHaveBeenCalledWith(
      '/api/admin/audit?limit=30&offset=0&action=approve&actor=agent',
      expect.objectContaining({ credentials: 'include' }),
    );

    const settingsFetch = mockFetchJson({
      ok: true,
      policy: {
        listingsRequireApproval: true,
        stallsRequireApproval: true,
        reviewsRequireApproval: false,
      },
    });
    await updateAdminSettings({ stallsRequireApproval: true });
    expect(settingsFetch).toHaveBeenCalledWith(
      '/api/admin/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ stallsRequireApproval: true }),
      }),
    );

    const keyFetch = mockFetchJson({
      id: 'key-1',
      name: 'Agent',
      keyPrefix: 'smk_12345678',
      scopes: ['moderation:read', 'mcp:access'],
      createdBy: 'ab'.repeat(32),
      createdAt: 1700000000,
      lastUsedAt: null,
      revokedAt: null,
      token: 'smk_' + 'a'.repeat(64),
    });
    const created = await createAdminApiKey({
      name: 'Agent',
      scopes: ['moderation:read', 'mcp:access'],
    });
    expect(created.token.startsWith('smk_')).toBe(true);
    expect(keyFetch).toHaveBeenCalledWith(
      '/api/admin/api-keys',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Agent', scopes: ['moderation:read', 'mcp:access'] }),
      }),
    );
  });

  it('recognizes the pending-review OK prefix constant from shared', () => {
    expect(PENDING_REVIEW_OK_MESSAGE.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(true);
    expect('duplicate: already stored'.startsWith(PENDING_REVIEW_OK_PREFIX)).toBe(false);
  });

  it('preserves relay OK message and pendingModeration flag in MarketplaceRelayClient.publishEvent', async () => {
    let nextOkMessage = PENDING_REVIEW_OK_MESSAGE;

    class FakeWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = FakeWebSocket.CONNECTING;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;

      constructor(_url: string) {
        queueMicrotask(() => {
          this.readyState = FakeWebSocket.OPEN;
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify(['AUTH', 'relay-chal-1']) });
        });
      }

      send(raw: string): void {
        const frame = JSON.parse(raw) as unknown[];
        if (frame[0] === 'AUTH') {
          const ev = frame[1] as { id: string };
          queueMicrotask(() => {
            this.onmessage?.({ data: JSON.stringify(['OK', ev.id, true, '']) });
          });
        } else if (frame[0] === 'EVENT') {
          const ev = frame[1] as { id: string };
          const msg = nextOkMessage;
          queueMicrotask(() => {
            this.onmessage?.({ data: JSON.stringify(['OK', ev.id, true, msg]) });
          });
        }
      }

      close(): void {
        this.readyState = FakeWebSocket.CLOSED;
      }
    }

    vi.stubGlobal('WebSocket', FakeWebSocket);

    const signer = LocalKeySigner.generate();
    const relay = new MarketplaceRelayClient('ws://127.0.0.1:3001/ws');
    relay.setSigner(signer);
    relay.connect();

    // Wait briefly for microtask AUTH handshake to settle
    await new Promise((r) => setTimeout(r, 25));

    const pendingRes = await relay.publishEvent({
      kind: 30402,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['d', 'test-slug']],
      content: 'Pending listing body',
    });
    expect(pendingRes.pendingModeration).toBe(true);
    expect(pendingRes.okMessage).toBe(PENDING_REVIEW_OK_MESSAGE);
    expect(pendingRes.event.kind).toBe(30402);

    nextOkMessage = '';
    const liveRes = await relay.publishEvent({
      kind: 30017,
      created_at: Math.floor(Date.now() / 1000),
      tags: [['d', 'default']],
      content: 'Live stall',
    });
    expect(liveRes.pendingModeration).toBe(false);
    expect(liveRes.okMessage).toBe('');
    expect(liveRes.event.kind).toBe(30017);

    relay.disconnect(true);
  });
});
