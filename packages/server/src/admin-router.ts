import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  isModerationStatus,
  type ApiKeyScope,
  type HttpHandler,
  type ModerationPolicy,
  type ModerationStatus,
} from '@scruple-marketplace/shared';
import { hasRequiredScope } from './api-keys.js';
import type { AuthSessionService, RequestAuthResult } from './auth-session.js';
import {
  BodyReadError,
  buildCorsHeaders,
  readJsonBody,
  sendApiError,
  sendJson,
} from './cors.js';
import {
  ModerationValidationError,
  type ModerationActor,
  type ModerationService,
} from './moderation-service.js';

export interface AdminRouterOptions {
  authSession: AuthSessionService;
  moderation: ModerationService;
  corsOrigin?: string;
}

function parseOptionalInt(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseKindsParam(searchParams: URLSearchParams): number[] | undefined {
  const rawValues: string[] = [];
  const kindSingle = searchParams.get('kind');
  const kindsMulti = searchParams.get('kinds');
  if (kindSingle) rawValues.push(...kindSingle.split(','));
  if (kindsMulti) rawValues.push(...kindsMulti.split(','));

  if (rawValues.length === 0) return undefined;
  const kinds: number[] = [];
  for (const part of rawValues) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const n = Number.parseInt(trimmed, 10);
    if (Number.isSafeInteger(n)) {
      kinds.push(n);
    }
  }
  return kinds;
}

function authResultToModerationActor(
  auth: Extract<RequestAuthResult, { ok: true }>,
): ModerationActor {
  if (auth.method === 'bearer') {
    return {
      actorType: 'api_key',
      actorId: auth.actorId,
      keyId: auth.apiKey.id,
      keyName: auth.apiKey.name,
    };
  }
  return {
    actorType: 'admin',
    actorId: auth.pubkey,
    pubkey: auth.pubkey,
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * HTTP router handling:
 * - Zero-password Nostr Auth (`/api/auth/challenge`, `/api/auth/verify`, `/api/auth/session`, `/api/auth/logout`, `/api/dev/claim-admin`)
 * - Merchant Self-Submissions (`GET /api/submissions/mine`)
 * - Admin & Scoped Agent Moderation REST API (`/api/admin/*`)
 */
export function createAdminRouter(options: AdminRouterOptions): HttpHandler {
  const { authSession, moderation } = options;
  const corsOrigin = options.corsOrigin?.trim() || '*';

  const requireAdminOrScopedKey = (
    req: IncomingMessage,
    res: ServerResponse,
    requiredScope: ApiKeyScope,
  ): { auth: Extract<RequestAuthResult, { ok: true }>; actor: ModerationActor } | null => {
    const auth = authSession.authenticateRequest(req);
    if (!auth.ok) {
      sendApiError(req, res, 401, auth.error, auth.message, corsOrigin);
      return null;
    }

    if (auth.method === 'bearer') {
      if (!hasRequiredScope(auth.scopes, requiredScope)) {
        sendApiError(
          req,
          res,
          403,
          'insufficient_scope',
          `API key is missing required scope "${requiredScope}".`,
          corsOrigin,
        );
        return null;
      }
      return { auth, actor: authResultToModerationActor(auth) };
    }

    if (!auth.isAdmin) {
      sendApiError(
        req,
        res,
        403,
        'forbidden',
        'Marketplace administrator privileges are required.',
        corsOrigin,
      );
      return null;
    }

    return { auth, actor: authResultToModerationActor(auth) };
  };

  const requireHumanAdminOnly = (
    req: IncomingMessage,
    res: ServerResponse,
  ): { pubkey: string; actor: ModerationActor } | null => {
    const auth = authSession.authenticateRequest(req);
    if (!auth.ok) {
      sendApiError(req, res, 401, auth.error, auth.message, corsOrigin);
      return null;
    }

    if (auth.method === 'bearer') {
      sendApiError(
        req,
        res,
        403,
        'admin_session_required',
        'API key management strictly requires an authenticated admin Nostr session or NIP-98 header (Bearer API keys cannot mint or revoke keys).',
        corsOrigin,
      );
      return null;
    }

    if (!auth.isAdmin) {
      sendApiError(
        req,
        res,
        403,
        'forbidden',
        'Marketplace administrator privileges are required.',
        corsOrigin,
      );
      return null;
    }

    return {
      pubkey: auth.pubkey,
      actor: authResultToModerationActor(auth),
    };
  };

  const readBodySafe = async (
    req: IncomingMessage,
    res: ServerResponse,
    allowEmpty = false,
  ): Promise<{ ok: true; body: unknown } | { ok: false }> => {
    try {
      const body = await readJsonBody(req, { allowEmpty });
      return { ok: true, body };
    } catch (err) {
      if (err instanceof BodyReadError) {
        sendApiError(req, res, err.statusCode, err.code, err.message, corsOrigin);
      } else {
        sendApiError(req, res, 400, 'invalid_json', 'Failed to parse JSON body.', corsOrigin);
      }
      return { ok: false };
    }
  };

  const handleValidationCatch = (
    req: IncomingMessage,
    res: ServerResponse,
    err: unknown,
  ): void => {
    if (err instanceof ModerationValidationError) {
      sendApiError(req, res, 400, err.code, err.message, corsOrigin);
      return;
    }
    sendApiError(
      req,
      res,
      500,
      'internal_error',
      err instanceof Error ? err.message : 'Internal server error.',
      corsOrigin,
    );
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      return false;
    }

    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    const isOwnedPath =
      pathname.startsWith('/api/auth/') ||
      pathname === '/api/dev/claim-admin' ||
      pathname === '/api/submissions/mine' ||
      pathname === '/api/admin' ||
      pathname.startsWith('/api/admin/');

    if (!isOwnedPath) {
      return false;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req, corsOrigin));
      res.end();
      return true;
    }

    // -----------------------------------------------------------------------
    // 1. Nostr Auth & Session Endpoints
    // -----------------------------------------------------------------------

    if (pathname === '/api/auth/challenge') {
      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected POST /api/auth/challenge.',
          corsOrigin,
        );
        return true;
      }
      const parsed = await readBodySafe(req, res, true);
      if (!parsed.ok) return true;

      const rawPubkey =
        isObjectRecord(parsed.body) && typeof parsed.body.pubkey === 'string'
          ? parsed.body.pubkey
          : undefined;
      try {
        const challenge = authSession.issueChallenge(rawPubkey);
        sendJson(req, res, 200, challenge, corsOrigin);
      } catch (err) {
        sendApiError(
          req,
          res,
          400,
          'invalid_pubkey',
          err instanceof Error ? err.message : 'Invalid pubkey.',
          corsOrigin,
        );
      }
      return true;
    }

    if (pathname === '/api/auth/verify') {
      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected POST /api/auth/verify.',
          corsOrigin,
        );
        return true;
      }
      const parsed = await readBodySafe(req, res, false);
      if (!parsed.ok) return true;

      const rawEvent = isObjectRecord(parsed.body) ? parsed.body.event : undefined;
      const verified = authSession.verifyChallengeEvent(rawEvent);
      if (!verified.ok) {
        sendApiError(req, res, verified.status, verified.error, verified.message, corsOrigin);
        return true;
      }

      const cookieHeader = authSession.buildSetSessionCookieHeader(verified.token, req);
      sendJson(req, res, 200, verified.session, corsOrigin, {
        extraHeaders: { 'Set-Cookie': cookieHeader },
      });
      return true;
    }

    if (pathname === '/api/auth/session') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected GET /api/auth/session.',
          corsOrigin,
        );
        return true;
      }
      const session = authSession.inspectSession(req);
      sendJson(req, res, 200, session, corsOrigin, { method });
      return true;
    }

    if (pathname === '/api/auth/logout') {
      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected POST /api/auth/logout.',
          corsOrigin,
        );
        return true;
      }
      const clearHeader = authSession.buildClearSessionCookieHeader(req);
      sendJson(
        req,
        res,
        200,
        { ok: true },
        corsOrigin,
        { extraHeaders: { 'Set-Cookie': clearHeader } },
      );
      return true;
    }

    if (pathname === '/api/dev/claim-admin') {
      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected POST /api/dev/claim-admin.',
          corsOrigin,
        );
        return true;
      }

      if (!authSession.canClaimDevAdmin) {
        sendApiError(
          req,
          res,
          403,
          'forbidden',
          'Local dev admin claim is disabled in production or when ADMIN_PUBKEYS/ADMIN_NPUBS is configured.',
          corsOrigin,
        );
        return true;
      }

      const auth = authSession.authenticateRequest(req);
      if (!auth.ok) {
        sendApiError(req, res, 401, auth.error, auth.message, corsOrigin);
        return true;
      }
      if (auth.method === 'bearer') {
        sendApiError(
          req,
          res,
          403,
          'nostr_auth_required',
          'Claiming dev admin requires an authenticated Nostr session or NIP-98 header.',
          corsOrigin,
        );
        return true;
      }

      authSession.claimDevAdmin(auth.pubkey);
      const updatedSession = authSession.buildNostrSessionDto(auth.pubkey);
      sendJson(req, res, 200, updatedSession, corsOrigin);
      return true;
    }

    // -----------------------------------------------------------------------
    // 2. Merchant Self-Submissions (`GET /api/submissions/mine`)
    // -----------------------------------------------------------------------

    if (pathname === '/api/submissions/mine') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected GET /api/submissions/mine.',
          corsOrigin,
        );
        return true;
      }

      const auth = authSession.authenticateRequest(req);
      if (!auth.ok) {
        sendApiError(req, res, 401, auth.error, auth.message, corsOrigin);
        return true;
      }
      if (auth.method === 'bearer') {
        sendApiError(
          req,
          res,
          403,
          'nostr_auth_required',
          'Viewing personal submissions requires Nostr user authentication (session cookie or NIP-98).',
          corsOrigin,
        );
        return true;
      }

      const submissions = moderation.getMySubmissions(auth.pubkey);
      sendJson(req, res, 200, { pubkey: auth.pubkey, submissions }, corsOrigin, { method });
      return true;
    }

    // -----------------------------------------------------------------------
    // 3. Admin & Scoped Agent Moderation Endpoints (`/api/admin/*`)
    // -----------------------------------------------------------------------

    // GET /api/admin/stats
    if (pathname === '/api/admin/stats') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Expected GET /api/admin/stats.', corsOrigin);
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
      if (!gate) return true;
      sendJson(req, res, 200, moderation.getStats(), corsOrigin, { method });
      return true;
    }

    // GET /api/admin/queue
    if (pathname === '/api/admin/queue') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Expected GET /api/admin/queue.', corsOrigin);
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
      if (!gate) return true;

      const rawStatus = parsedUrl.searchParams.get('status')?.trim().toLowerCase();
      let status: ModerationStatus | 'all' | undefined;
      if (rawStatus) {
        if (rawStatus === 'all' || isModerationStatus(rawStatus)) {
          status = rawStatus;
        } else {
          sendApiError(
            req,
            res,
            400,
            'invalid_status',
            'status must be one of pending, approved, rejected, removed, or all.',
            corsOrigin,
          );
          return true;
        }
      }

      const result = moderation.listQueue({
        status,
        kinds: parseKindsParam(parsedUrl.searchParams),
        pubkey: parsedUrl.searchParams.get('pubkey')?.trim() || undefined,
        search: parsedUrl.searchParams.get('search')?.trim() || undefined,
        limit: parseOptionalInt(parsedUrl.searchParams.get('limit')),
        offset: parseOptionalInt(parsedUrl.searchParams.get('offset')),
      });

      sendJson(req, res, 200, result, corsOrigin, { method });
      return true;
    }

    // Event detail & transitions: /api/admin/events/:eventId[/approve|reject|remove|restore]
    const eventActionMatch = pathname.match(
      /^\/api\/admin\/events\/([^/]+)(?:\/(approve|reject|remove|restore))?$/,
    );
    if (eventActionMatch) {
      let eventId: string;
      try {
        eventId = decodeURIComponent(eventActionMatch[1]).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_event_id', 'Malformed eventId encoding.', corsOrigin);
        return true;
      }
      const action = eventActionMatch[2];

      if (!action) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendApiError(
            req,
            res,
            405,
            'method_not_allowed',
            'Expected GET /api/admin/events/:eventId.',
            corsOrigin,
          );
          return true;
        }
        const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
        if (!gate) return true;

        const detail = moderation.inspectEvent(eventId);
        if (!detail) {
          sendApiError(req, res, 404, 'not_found', 'Moderation event not found.', corsOrigin);
          return true;
        }
        sendJson(req, res, 200, detail, corsOrigin, { method });
        return true;
      }

      if (method !== 'POST') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          `Expected POST /api/admin/events/:eventId/${action}.`,
          corsOrigin,
        );
        return true;
      }

      const gate = requireAdminOrScopedKey(req, res, 'moderation:write');
      if (!gate) return true;

      const allowEmpty = action === 'approve' || action === 'restore';
      const parsed = await readBodySafe(req, res, allowEmpty);
      if (!parsed.ok) return true;

      const bodyObj = isObjectRecord(parsed.body) ? parsed.body : {};
      const reason = typeof bodyObj.reason === 'string' ? bodyObj.reason : '';

      try {
        let result;
        if (action === 'approve') {
          result = moderation.approveEvent(eventId, gate.actor, reason);
        } else if (action === 'reject') {
          result = moderation.rejectEvent(eventId, gate.actor, reason);
        } else if (action === 'remove') {
          result = moderation.removeEvent(eventId, gate.actor, reason);
        } else {
          const rawTarget =
            bodyObj.targetStatus !== undefined
              ? bodyObj.targetStatus
              : bodyObj.target_status !== undefined
                ? bodyObj.target_status
                : 'approved';
          if (rawTarget !== 'approved' && rawTarget !== 'pending') {
            sendApiError(
              req,
              res,
              400,
              'validation_error',
              'targetStatus must be "approved" or "pending".',
              corsOrigin,
            );
            return true;
          }
          result = moderation.restoreEvent(eventId, gate.actor, rawTarget, reason);
        }

        if (!result) {
          sendApiError(req, res, 404, 'not_found', 'Moderation event not found.', corsOrigin);
          return true;
        }
        sendJson(req, res, 200, result, corsOrigin);
      } catch (err) {
        handleValidationCatch(req, res, err);
      }
      return true;
    }

    // GET /api/admin/merchants
    if (pathname === '/api/admin/merchants') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected GET /api/admin/merchants.',
          corsOrigin,
        );
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
      if (!gate) return true;
      sendJson(req, res, 200, { merchants: moderation.listMerchants() }, corsOrigin, { method });
      return true;
    }

    // GET/POST /api/admin/blocked
    if (pathname === '/api/admin/blocked') {
      if (method === 'GET' || method === 'HEAD') {
        const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
        if (!gate) return true;
        sendJson(req, res, 200, { blocked: moderation.listBlockedPubkeys() }, corsOrigin, {
          method,
        });
        return true;
      }

      if (method === 'POST') {
        const gate = requireAdminOrScopedKey(req, res, 'merchants:manage');
        if (!gate) return true;
        const parsed = await readBodySafe(req, res, false);
        if (!parsed.ok) return true;

        const bodyObj = isObjectRecord(parsed.body) ? parsed.body : {};
        const pubkey = typeof bodyObj.pubkey === 'string' ? bodyObj.pubkey : '';
        const reason = typeof bodyObj.reason === 'string' ? bodyObj.reason : '';
        const removeEvents =
          typeof bodyObj.removeEvents === 'boolean'
            ? bodyObj.removeEvents
            : typeof bodyObj.remove_events === 'boolean'
              ? bodyObj.remove_events
              : true;

        try {
          const result = moderation.banPubkey(pubkey, gate.actor, reason, removeEvents);
          sendJson(req, res, 201, result, corsOrigin);
        } catch (err) {
          handleValidationCatch(req, res, err);
        }
        return true;
      }

      sendApiError(
        req,
        res,
        405,
        'method_not_allowed',
        'Expected GET or POST /api/admin/blocked.',
        corsOrigin,
      );
      return true;
    }

    // DELETE /api/admin/blocked/:pubkey
    if (pathname.startsWith('/api/admin/blocked/')) {
      if (method !== 'DELETE') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected DELETE /api/admin/blocked/:pubkey.',
          corsOrigin,
        );
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'merchants:manage');
      if (!gate) return true;

      let pubkeyParam: string;
      try {
        pubkeyParam = decodeURIComponent(pathname.slice('/api/admin/blocked/'.length)).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_pubkey', 'Malformed pubkey encoding.', corsOrigin);
        return true;
      }

      const reason = parsedUrl.searchParams.get('reason') ?? '';
      try {
        const result = moderation.unbanPubkey(pubkeyParam, gate.actor, reason);
        sendJson(req, res, 200, result, corsOrigin);
      } catch (err) {
        handleValidationCatch(req, res, err);
      }
      return true;
    }

    // GET /api/admin/blobs
    if (pathname === '/api/admin/blobs') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Expected GET /api/admin/blobs.', corsOrigin);
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
      if (!gate) return true;

      const blobs = moderation.listBlobs({
        pubkey: parsedUrl.searchParams.get('pubkey')?.trim() || undefined,
        limit: parseOptionalInt(parsedUrl.searchParams.get('limit')),
        offset: parseOptionalInt(parsedUrl.searchParams.get('offset')),
      });
      sendJson(req, res, 200, { blobs }, corsOrigin, { method });
      return true;
    }

    // DELETE /api/admin/blobs/:sha256
    if (pathname.startsWith('/api/admin/blobs/')) {
      if (method !== 'DELETE') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected DELETE /api/admin/blobs/:sha256.',
          corsOrigin,
        );
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:write');
      if (!gate) return true;

      let sha256Param: string;
      try {
        sha256Param = decodeURIComponent(pathname.slice('/api/admin/blobs/'.length)).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_sha256', 'Malformed sha256 encoding.', corsOrigin);
        return true;
      }

      const reason = parsedUrl.searchParams.get('reason') ?? '';
      try {
        const result = await moderation.deleteBlob(sha256Param, gate.actor, reason);
        sendJson(req, res, 200, result, corsOrigin);
      } catch (err) {
        handleValidationCatch(req, res, err);
      }
      return true;
    }

    // GET /api/admin/audit
    if (pathname === '/api/admin/audit') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendApiError(req, res, 405, 'method_not_allowed', 'Expected GET /api/admin/audit.', corsOrigin);
        return true;
      }
      const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
      if (!gate) return true;

      const entries = moderation.getAuditLog({
        targetType: parsedUrl.searchParams.get('targetType')?.trim() || undefined,
        targetId: parsedUrl.searchParams.get('targetId')?.trim() || undefined,
        action: parsedUrl.searchParams.get('action')?.trim() || undefined,
        actorId:
          parsedUrl.searchParams.get('actor')?.trim() ||
          parsedUrl.searchParams.get('actorId')?.trim() ||
          undefined,
        limit: parseOptionalInt(parsedUrl.searchParams.get('limit')),
        offset: parseOptionalInt(parsedUrl.searchParams.get('offset')),
      });
      sendJson(req, res, 200, { entries }, corsOrigin, { method });
      return true;
    }

    // GET / PATCH /api/admin/settings
    if (pathname === '/api/admin/settings') {
      if (method === 'GET' || method === 'HEAD') {
        const gate = requireAdminOrScopedKey(req, res, 'moderation:read');
        if (!gate) return true;
        sendJson(req, res, 200, { policy: moderation.getPolicy() }, corsOrigin, { method });
        return true;
      }

      if (method === 'PATCH') {
        const gate = requireAdminOrScopedKey(req, res, 'settings:manage');
        if (!gate) return true;
        const parsed = await readBodySafe(req, res, false);
        if (!parsed.ok) return true;
        if (!isObjectRecord(parsed.body)) {
          sendApiError(
            req,
            res,
            400,
            'validation_error',
            'Request body must be a JSON object.',
            corsOrigin,
          );
          return true;
        }

        const patch: Partial<ModerationPolicy> = {};
        if (parsed.body.listingsRequireApproval !== undefined) {
          patch.listingsRequireApproval = parsed.body.listingsRequireApproval as boolean;
        }
        if (parsed.body.stallsRequireApproval !== undefined) {
          patch.stallsRequireApproval = parsed.body.stallsRequireApproval as boolean;
        }
        if (parsed.body.reviewsRequireApproval !== undefined) {
          patch.reviewsRequireApproval = parsed.body.reviewsRequireApproval as boolean;
        }

        try {
          const result = moderation.updatePolicy(patch, gate.actor);
          sendJson(req, res, 200, result, corsOrigin);
        } catch (err) {
          handleValidationCatch(req, res, err);
        }
        return true;
      }

      sendApiError(
        req,
        res,
        405,
        'method_not_allowed',
        'Expected GET or PATCH /api/admin/settings.',
        corsOrigin,
      );
      return true;
    }

    // API Keys Management — STRICTLY Admin Nostr session/NIP-98 ONLY (NEVER Bearer API keys!)
    if (pathname === '/api/admin/api-keys') {
      if (method === 'GET' || method === 'HEAD') {
        const gate = requireHumanAdminOnly(req, res);
        if (!gate) return true;
        sendJson(req, res, 200, { keys: moderation.listApiKeys() }, corsOrigin, { method });
        return true;
      }

      if (method === 'POST') {
        const gate = requireHumanAdminOnly(req, res);
        if (!gate) return true;
        const parsed = await readBodySafe(req, res, false);
        if (!parsed.ok) return true;

        const bodyObj = isObjectRecord(parsed.body) ? parsed.body : {};
        const name = typeof bodyObj.name === 'string' ? bodyObj.name : '';
        const scopes = Array.isArray(bodyObj.scopes)
          ? bodyObj.scopes.map((s) => String(s))
          : [];

        try {
          const created = moderation.createApiKey(
            { name, scopes, createdBy: gate.pubkey },
            gate.actor,
          );
          sendJson(req, res, 201, created, corsOrigin);
        } catch (err) {
          handleValidationCatch(req, res, err);
        }
        return true;
      }

      sendApiError(
        req,
        res,
        405,
        'method_not_allowed',
        'Expected GET or POST /api/admin/api-keys.',
        corsOrigin,
      );
      return true;
    }

    if (pathname.startsWith('/api/admin/api-keys/')) {
      if (method !== 'DELETE') {
        sendApiError(
          req,
          res,
          405,
          'method_not_allowed',
          'Expected DELETE /api/admin/api-keys/:id.',
          corsOrigin,
        );
        return true;
      }
      const gate = requireHumanAdminOnly(req, res);
      if (!gate) return true;

      let keyId: string;
      try {
        keyId = decodeURIComponent(pathname.slice('/api/admin/api-keys/'.length)).trim();
      } catch {
        sendApiError(req, res, 400, 'invalid_key_id', 'Malformed API key id.', corsOrigin);
        return true;
      }

      const result = moderation.revokeApiKey(keyId, gate.actor);
      sendJson(req, res, 200, result, corsOrigin);
      return true;
    }

    sendApiError(req, res, 404, 'not_found', 'Admin API route not found.', corsOrigin);
    return true;
  };
}
