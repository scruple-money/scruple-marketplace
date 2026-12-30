import {
  DEFAULT_DM_DISCOVERY_RELAYS,
  DEFAULT_MAINNET_ECASH_MINTS,
  DEFAULT_MODERATION_POLICY,
  DEFAULT_PROFILE_RELAYS,
  DUST_FLOOR_GRAINS_NUMBER,
  GRAINS_PER_XSL_NUMBER,
  MARKETPLACE_CATEGORIES,
  type AdminMerchantSummaryDTO,
  type AdminStatsDTO,
  type ApiError,
  type ApiKeyRecordDTO,
  type ApiKeyScope,
  type AppConfigResponse,
  type BlockedPubkeyDTO,
  type BlossomBlobAdminDTO,
  type ChainAddressCheckResponse,
  type ChainTxVerificationResponse,
  type CreatedApiKeyDTO,
  type HealthResponse,
  type MerchantSubmissionDTO,
  type MintInfoResponse,
  type ModerationAuditEntryDTO,
  type ModerationPolicy,
  type ModerationQueueItemDTO,
  type ModerationStatus,
  type NostrEvent,
  type UnsignedEventTemplate,
} from '@scruple-marketplace/shared';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface HttpSessionResponse {
  authenticated: boolean;
  pubkey: string | null;
  isAdmin: boolean;
  actorType: string;
  actorId: string | null;
  scopes: ApiKeyScope[];
  adminConfigured: boolean;
  devMode: boolean;
  policy: ModerationPolicy;
  mcpEndpoint: string;
}

export interface AuthChallengeResponse {
  challenge: string;
  expiresAt: number;
}

export interface MySubmissionsResponse {
  pubkey: string;
  submissions: MerchantSubmissionDTO[];
}

export interface AdminQueueQuery {
  status?: ModerationStatus | 'all';
  kind?: number | 'all';
  pubkey?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface AdminQueueResponse {
  items: ModerationQueueItemDTO[];
  total: number;
}

export interface AdminEventDetailResponse {
  item: ModerationQueueItemDTO;
  authorHistory: MerchantSubmissionDTO[];
  auditLog: ModerationAuditEntryDTO[];
  blocked: boolean;
}

export interface AdminModerationActionResponse {
  ok: true;
  item: ModerationQueueItemDTO;
  previousStatus: ModerationStatus;
}

export interface AdminMerchantsResponse {
  merchants: AdminMerchantSummaryDTO[];
}

export interface AdminBlockedResponse {
  blocked: BlockedPubkeyDTO[];
}

export interface AdminBlockPubkeyInput {
  pubkey: string;
  reason: string;
  removeEvents?: boolean;
}

export interface AdminBlockPubkeyResponse {
  ok: true;
  blocked: BlockedPubkeyDTO;
  removedEventsCount: number;
}

export interface AdminUnblockPubkeyResponse {
  ok: true;
  unblocked: boolean;
}

export interface AdminBlobsQuery {
  pubkey?: string;
  limit?: number;
  offset?: number;
}

export interface AdminBlobsResponse {
  blobs: BlossomBlobAdminDTO[];
}

export interface AdminDeleteBlobResponse {
  ok: true;
  deleted: boolean;
}

export interface AdminAuditQuery {
  limit?: number;
  offset?: number;
  action?: string;
  actor?: string;
}

export interface AdminAuditResponse {
  entries: ModerationAuditEntryDTO[];
}

export interface AdminSettingsResponse {
  policy: ModerationPolicy;
}

export interface AdminUpdateSettingsResponse {
  ok: true;
  policy: ModerationPolicy;
}

export interface AdminApiKeysResponse {
  keys: ApiKeyRecordDTO[];
}

export interface AdminCreateApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
}

export interface AdminRevokeApiKeyResponse {
  ok: true;
  revoked: boolean;
}

export function buildDefaultAppConfig(): AppConfigResponse {
  const sameOriginRelay =
    typeof window !== 'undefined' && window.location?.host
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`
      : 'ws://127.0.0.1:3001/ws';

  return {
    relayUrl: sameOriginRelay,
    blossomUrl: '/media',
    blossomUploadMaxBytes: 10 * 1024 * 1024,
    scrupleNetwork: 'mainnet',
    defaultEcashMints: [...DEFAULT_MAINNET_ECASH_MINTS],
    explorerUrl: 'https://explorer.scruple.money',
    profileRelays: [...DEFAULT_PROFILE_RELAYS],
    dmDiscoveryRelays: [...DEFAULT_DM_DISCOVERY_RELAYS],
    categories: [...MARKETPLACE_CATEGORIES],
    devMode: false,
    requireNip70: false,
    grainsPerXsl: GRAINS_PER_XSL_NUMBER,
    dustFloorGrains: DUST_FLOOR_GRAINS_NUMBER,
    moderationPolicy: { ...DEFAULT_MODERATION_POLICY },
    mcpEndpoint: '/mcp',
    adminConfigured: false,
  };
}

/** Build an unsigned NIP-98 (`kind: 27235`) challenge verification template for `POST /api/auth/verify`. */
export function buildNip98VerifyTemplate(
  challenge: string,
  verifyUrl?: string,
  createdAt = Math.floor(Date.now() / 1000),
): UnsignedEventTemplate {
  const url =
    verifyUrl ??
    (typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}/api/auth/verify`
      : '/api/auth/verify');
  return {
    kind: 27235,
    created_at: createdAt,
    tags: [
      ['u', url],
      ['method', 'POST'],
      ['challenge', challenge],
    ],
    content: '',
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (init?.body !== undefined && typeof init.body === 'string') {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...headers,
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!res.ok) {
    const errObj = (parsed && typeof parsed === 'object' ? parsed : null) as Partial<ApiError> | null;
    throw new ApiClientError(
      res.status,
      typeof errObj?.error === 'string' ? errObj.error : `http_${res.status}`,
      typeof errObj?.message === 'string'
        ? errObj.message
        : `Request to ${url} failed (HTTP ${res.status}).`,
      errObj?.details,
    );
  }

  if (parsed === null) {
    throw new ApiClientError(res.status, 'invalid_json', `Invalid JSON response from ${url}.`);
  }

  return parsed as T;
}

// ---------------------------------------------------------------------------
// Public Config, Health & Non-Custodial L1 Verification
// ---------------------------------------------------------------------------

export async function fetchAppConfig(signal?: AbortSignal): Promise<AppConfigResponse> {
  return fetchJson<AppConfigResponse>('/api/config', { signal });
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return fetchJson<HealthResponse>('/api/health', { signal });
}

export async function fetchChainTx(
  txid: string,
  signal?: AbortSignal,
): Promise<ChainTxVerificationResponse> {
  const clean = txid.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new ApiClientError(400, 'invalid_txid', 'Transaction ID must be a 64-character hex string.');
  }
  return fetchJson<ChainTxVerificationResponse>(`/api/chain/tx/${encodeURIComponent(clean)}`, {
    signal,
  });
}

export async function fetchChainAddress(
  address: string,
  signal?: AbortSignal,
): Promise<ChainAddressCheckResponse> {
  const clean = address.trim();
  if (!clean) {
    throw new ApiClientError(400, 'invalid_address', 'Scruple address is required.');
  }
  return fetchJson<ChainAddressCheckResponse>(
    `/api/chain/address/${encodeURIComponent(clean)}`,
    { signal },
  );
}

export async function fetchMintInfo(
  mintUrl: string,
  signal?: AbortSignal,
): Promise<MintInfoResponse> {
  const clean = mintUrl.trim();
  if (!clean) {
    throw new ApiClientError(400, 'invalid_mint_url', 'eCash mint URL is required.');
  }
  return fetchJson<MintInfoResponse>(`/api/mint/info?url=${encodeURIComponent(clean)}`, {
    signal,
  });
}

// ---------------------------------------------------------------------------
// Nostr HTTP Auth Session & Merchant Self-Moderation Status
// ---------------------------------------------------------------------------

export async function fetchAuthSession(signal?: AbortSignal): Promise<HttpSessionResponse> {
  return fetchJson<HttpSessionResponse>('/api/auth/session', { signal });
}

export async function requestAuthChallenge(pubkey: string): Promise<AuthChallengeResponse> {
  return fetchJson<AuthChallengeResponse>('/api/auth/challenge', {
    method: 'POST',
    body: JSON.stringify({ pubkey }),
  });
}

export async function verifyAuthChallenge(event: NostrEvent): Promise<HttpSessionResponse> {
  return fetchJson<HttpSessionResponse>('/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ event }),
  });
}

export async function logoutAuthSession(): Promise<{ ok: true }> {
  return fetchJson<{ ok: true }>('/api/auth/logout', {
    method: 'POST',
  });
}

export async function claimDevAdminSession(): Promise<HttpSessionResponse> {
  return fetchJson<HttpSessionResponse>('/api/dev/claim-admin', {
    method: 'POST',
  });
}

export async function fetchMySubmissions(signal?: AbortSignal): Promise<MySubmissionsResponse> {
  return fetchJson<MySubmissionsResponse>('/api/submissions/mine', { signal });
}

// ---------------------------------------------------------------------------
// Admin Console & Moderation Endpoints (`/api/admin/*`)
// ---------------------------------------------------------------------------

export async function fetchAdminStats(signal?: AbortSignal): Promise<AdminStatsDTO> {
  return fetchJson<AdminStatsDTO>('/api/admin/stats', { signal });
}

export async function fetchAdminQueue(
  query?: AdminQueueQuery,
  signal?: AbortSignal,
): Promise<AdminQueueResponse> {
  const sp = new URLSearchParams();
  if (query?.status && query.status !== 'all') sp.set('status', query.status);
  if (typeof query?.kind === 'number') sp.set('kind', String(query.kind));
  if (query?.pubkey?.trim()) sp.set('pubkey', query.pubkey.trim());
  if (query?.search?.trim()) sp.set('search', query.search.trim());
  if (typeof query?.limit === 'number') sp.set('limit', String(query.limit));
  if (typeof query?.offset === 'number') sp.set('offset', String(query.offset));
  const qs = sp.toString();
  return fetchJson<AdminQueueResponse>(qs ? `/api/admin/queue?${qs}` : '/api/admin/queue', {
    signal,
  });
}

export async function fetchAdminEventDetail(
  eventId: string,
  signal?: AbortSignal,
): Promise<AdminEventDetailResponse> {
  return fetchJson<AdminEventDetailResponse>(
    `/api/admin/events/${encodeURIComponent(eventId.trim())}`,
    { signal },
  );
}

export async function approveAdminEvent(
  eventId: string,
  reason?: string,
): Promise<AdminModerationActionResponse> {
  return fetchJson<AdminModerationActionResponse>(
    `/api/admin/events/${encodeURIComponent(eventId.trim())}/approve`,
    {
      method: 'POST',
      body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}),
    },
  );
}

export async function rejectAdminEvent(
  eventId: string,
  reason: string,
): Promise<AdminModerationActionResponse> {
  return fetchJson<AdminModerationActionResponse>(
    `/api/admin/events/${encodeURIComponent(eventId.trim())}/reject`,
    {
      method: 'POST',
      body: JSON.stringify({ reason: reason.trim() }),
    },
  );
}

export async function removeAdminEvent(
  eventId: string,
  reason: string,
): Promise<AdminModerationActionResponse> {
  return fetchJson<AdminModerationActionResponse>(
    `/api/admin/events/${encodeURIComponent(eventId.trim())}/remove`,
    {
      method: 'POST',
      body: JSON.stringify({ reason: reason.trim() }),
    },
  );
}

export async function restoreAdminEvent(
  eventId: string,
  input?: { targetStatus?: 'approved' | 'pending'; reason?: string },
): Promise<AdminModerationActionResponse> {
  return fetchJson<AdminModerationActionResponse>(
    `/api/admin/events/${encodeURIComponent(eventId.trim())}/restore`,
    {
      method: 'POST',
      body: JSON.stringify({
        targetStatus: input?.targetStatus ?? 'approved',
        ...(input?.reason?.trim() ? { reason: input.reason.trim() } : {}),
      }),
    },
  );
}

export async function fetchAdminMerchants(
  signal?: AbortSignal,
): Promise<AdminMerchantsResponse> {
  return fetchJson<AdminMerchantsResponse>('/api/admin/merchants', { signal });
}

export async function fetchAdminBlocked(signal?: AbortSignal): Promise<AdminBlockedResponse> {
  return fetchJson<AdminBlockedResponse>('/api/admin/blocked', { signal });
}

export async function blockAdminPubkey(
  input: AdminBlockPubkeyInput,
): Promise<AdminBlockPubkeyResponse> {
  return fetchJson<AdminBlockPubkeyResponse>('/api/admin/blocked', {
    method: 'POST',
    body: JSON.stringify({
      pubkey: input.pubkey.trim(),
      reason: input.reason.trim(),
      removeEvents: input.removeEvents ?? true,
    }),
  });
}

export async function unbanAdminPubkey(
  pubkey: string,
  reason?: string,
): Promise<AdminUnblockPubkeyResponse> {
  const sp = new URLSearchParams();
  if (reason?.trim()) sp.set('reason', reason.trim());
  const qs = sp.toString();
  const base = `/api/admin/blocked/${encodeURIComponent(pubkey.trim())}`;
  return fetchJson<AdminUnblockPubkeyResponse>(qs ? `${base}?${qs}` : base, {
    method: 'DELETE',
  });
}

export async function fetchAdminBlobs(
  query?: AdminBlobsQuery,
  signal?: AbortSignal,
): Promise<AdminBlobsResponse> {
  const sp = new URLSearchParams();
  if (query?.pubkey?.trim()) sp.set('pubkey', query.pubkey.trim());
  if (typeof query?.limit === 'number') sp.set('limit', String(query.limit));
  if (typeof query?.offset === 'number') sp.set('offset', String(query.offset));
  const qs = sp.toString();
  return fetchJson<AdminBlobsResponse>(qs ? `/api/admin/blobs?${qs}` : '/api/admin/blobs', {
    signal,
  });
}

export async function deleteAdminBlob(
  sha256: string,
  reason?: string,
): Promise<AdminDeleteBlobResponse> {
  const sp = new URLSearchParams();
  if (reason?.trim()) sp.set('reason', reason.trim());
  const qs = sp.toString();
  const base = `/api/admin/blobs/${encodeURIComponent(sha256.trim())}`;
  return fetchJson<AdminDeleteBlobResponse>(qs ? `${base}?${qs}` : base, {
    method: 'DELETE',
  });
}

export async function fetchAdminAuditLog(
  query?: AdminAuditQuery,
  signal?: AbortSignal,
): Promise<AdminAuditResponse> {
  const sp = new URLSearchParams();
  if (typeof query?.limit === 'number') sp.set('limit', String(query.limit));
  if (typeof query?.offset === 'number') sp.set('offset', String(query.offset));
  if (query?.action?.trim() && query.action !== 'all') sp.set('action', query.action.trim());
  if (query?.actor?.trim()) sp.set('actor', query.actor.trim());
  const qs = sp.toString();
  return fetchJson<AdminAuditResponse>(qs ? `/api/admin/audit?${qs}` : '/api/admin/audit', {
    signal,
  });
}

export async function fetchAdminSettings(signal?: AbortSignal): Promise<AdminSettingsResponse> {
  return fetchJson<AdminSettingsResponse>('/api/admin/settings', { signal });
}

export async function updateAdminSettings(
  patch: Partial<ModerationPolicy>,
): Promise<AdminUpdateSettingsResponse> {
  return fetchJson<AdminUpdateSettingsResponse>('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function fetchAdminApiKeys(signal?: AbortSignal): Promise<AdminApiKeysResponse> {
  return fetchJson<AdminApiKeysResponse>('/api/admin/api-keys', { signal });
}

export async function createAdminApiKey(
  input: AdminCreateApiKeyInput,
): Promise<CreatedApiKeyDTO> {
  return fetchJson<CreatedApiKeyDTO>('/api/admin/api-keys', {
    method: 'POST',
    body: JSON.stringify({
      name: input.name.trim(),
      scopes: input.scopes,
    }),
  });
}

export async function revokeAdminApiKey(id: string): Promise<AdminRevokeApiKeyResponse> {
  return fetchJson<AdminRevokeApiKeyResponse>(
    `/api/admin/api-keys/${encodeURIComponent(id.trim())}`,
    {
      method: 'DELETE',
    },
  );
}
