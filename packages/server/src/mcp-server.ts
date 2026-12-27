import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  API_KEY_SCOPES,
  isModerationStatus,
  type ApiKeyScope,
  type HttpHandler,
  type ModerationPolicy,
  type ModerationStatus,
} from '@scruple-marketplace/shared';
import { hasRequiredScope } from './api-keys.js';
import type { AuthSessionService } from './auth-session.js';
import {
  BodyReadError,
  buildCorsHeaders,
  readRawBody,
  sendApiError,
  sendJson,
} from './cors.js';
import {
  ModerationValidationError,
  type ModerationActor,
  type ModerationService,
} from './moderation-service.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_MOUNT_PATH = '/mcp';
const MAX_MCP_BODY_BYTES = 256 * 1024;

export interface McpServerOptions {
  authSession: AuthSessionService;
  moderation: ModerationService;
  corsOrigin?: string;
  mountPath?: string;
  version?: string;
}

interface JsonRpcRequest {
  jsonrpc: string;
  id?: unknown;
  method: string;
  params?: unknown;
}

interface McpToolDefinition {
  name: string;
  description: string;
  requiredScope: ApiKeyScope;
  inputSchema: Record<string, unknown>;
}

interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'marketplace_get_stats',
    description:
      'Retrieve live Scruple Marketplace moderation statistics: pending/approved/rejected/removed counts across listings, stalls, and reviews, active approved listings, merchant count, blocked pubkeys, active API keys, Blossom media count, and connected relay clients. Requires scope: moderation:read.',
    requiredScope: 'moderation:read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'marketplace_list_queue',
    description:
      'List marketplace submissions in the moderation queue (listings, stalls, reviews, review replies — NEVER private kind:1059 order messages). Supports filtering by moderation status, event kind(s), author pubkey/npub, search text, and pagination. Requires scope: moderation:read.',
    requiredScope: 'moderation:read',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'approved', 'rejected', 'removed', 'all'],
          description: 'Filter by moderation status (defaults to all if omitted).',
        },
        kind: {
          type: 'integer',
          description: 'Single Nostr event kind filter (e.g. 30402 listing, 30017 stall, 30404 review, 30405 reply).',
        },
        kinds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional list of Nostr event kinds to include.',
        },
        pubkey: {
          type: 'string',
          description: 'Filter by author 64-char hex pubkey or npub1...',
        },
        search: {
          type: 'string',
          description: 'Case-insensitive substring search across title, tags, description, d-tag, and moderation reason.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'marketplace_inspect_event',
    description:
      'Inspect a single public marketplace event (listing, stall, review, or reply) together with its parsed fields, author submission history, moderation audit log, and whether the author is currently blocked. Strictly excludes private kind:1059 messages. Requires scope: moderation:read.',
    requiredScope: 'moderation:read',
    inputSchema: {
      type: 'object',
      required: ['event_id'],
      properties: {
        event_id: {
          type: 'string',
          description: '64-character lowercase hexadecimal Nostr event ID.',
        },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_approve_item',
    description:
      'Approve a pending/rejected/removed marketplace submission, atomically index it into NIP-50 SQLite FTS5 search, log the decision, and immediately broadcast it live to connected public WebSocket clients. Requires scope: moderation:write.',
    requiredScope: 'moderation:write',
    inputSchema: {
      type: 'object',
      required: ['event_id'],
      properties: {
        event_id: { type: 'string', description: '64-character hex Nostr event ID.' },
        reason: { type: 'string', description: 'Optional approval note recorded in the audit log.' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_reject_item',
    description:
      'Reject a marketplace submission with a required human-readable reason (shown to the merchant on their dashboard), purge it from NIP-50 FTS5 search, and keep it hidden from public readers. Requires scope: moderation:write.',
    requiredScope: 'moderation:write',
    inputSchema: {
      type: 'object',
      required: ['event_id', 'reason'],
      properties: {
        event_id: { type: 'string', description: '64-character hex Nostr event ID.' },
        reason: {
          type: 'string',
          minLength: 1,
          description: 'Required clear explanation of why the submission was rejected.',
        },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_remove_item',
    description:
      'Remove a previously approved or queued public marketplace event from public visibility and NIP-50 search with a required reason recorded in the audit log. Requires scope: moderation:write.',
    requiredScope: 'moderation:write',
    inputSchema: {
      type: 'object',
      required: ['event_id', 'reason'],
      properties: {
        event_id: { type: 'string', description: '64-character hex Nostr event ID.' },
        reason: {
          type: 'string',
          minLength: 1,
          description: 'Required explanation for removing this item.',
        },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_restore_item',
    description:
      'Restore a rejected or removed marketplace event back to "approved" (re-indexed and broadcast live) or "pending" (returned to review queue). Requires scope: moderation:write.',
    requiredScope: 'moderation:write',
    inputSchema: {
      type: 'object',
      required: ['event_id'],
      properties: {
        event_id: { type: 'string', description: '64-character hex Nostr event ID.' },
        target_status: {
          type: 'string',
          enum: ['approved', 'pending'],
          description: 'Destination status (defaults to "approved").',
        },
        reason: { type: 'string', description: 'Optional restoration note.' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_list_merchants',
    description:
      'List all marketplace merchants (authors with stalls or listings), including profile/stall name, listing counts by moderation status, review count, Blossom blob count, ban status, and last activity timestamp. Requires scope: moderation:read.',
    requiredScope: 'moderation:read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'marketplace_ban_pubkey',
    description:
      'Dynamically ban a Nostr pubkey (hex or npub1...) from publishing relay events and uploading Blossom media, and optionally remove all existing public events from that author (preserving private kind:1059 order messages). Requires scope: merchants:manage.',
    requiredScope: 'merchants:manage',
    inputSchema: {
      type: 'object',
      required: ['pubkey', 'reason'],
      properties: {
        pubkey: { type: 'string', description: '64-character hex pubkey or npub1... identifier.' },
        reason: { type: 'string', minLength: 1, description: 'Required reason for banning this pubkey.' },
        remove_events: {
          type: 'boolean',
          description: 'Whether to mark all existing public events by this pubkey as removed (defaults to true).',
        },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_unban_pubkey',
    description:
      'Remove a pubkey (hex or npub1...) from the dynamic SQLite blocklist so it may publish again (note: static env BLOCKED_PUBKEYS cannot be removed dynamically). Requires scope: merchants:manage.',
    requiredScope: 'merchants:manage',
    inputSchema: {
      type: 'object',
      required: ['pubkey'],
      properties: {
        pubkey: { type: 'string', description: '64-character hex pubkey or npub1... identifier.' },
        reason: { type: 'string', description: 'Optional reason recorded in the audit log.' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_delete_media',
    description:
      'Delete an uploaded Blossom media blob by its 64-character SHA-256 hash from both SQLite and disk storage, recording the takedown in the audit log. Requires scope: moderation:write.',
    requiredScope: 'moderation:write',
    inputSchema: {
      type: 'object',
      required: ['sha256'],
      properties: {
        sha256: { type: 'string', description: '64-character hexadecimal SHA-256 hash of the Blossom blob.' },
        reason: { type: 'string', description: 'Optional takedown reason recorded in the audit log.' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_get_audit_log',
    description:
      'Query the chronological immutable moderation audit log across admin UI, REST API, and MCP agent actions. Requires scope: moderation:read.',
    requiredScope: 'moderation:read',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
        action: { type: 'string', description: 'Filter by action (approve, reject, remove, restore, ban_pubkey, unban_pubkey, delete_blob, update_settings, create_api_key, revoke_api_key).' },
        actor: { type: 'string', description: 'Filter by exact actorId.' },
        target_type: { type: 'string', description: 'Filter by targetType (event, pubkey, blob, settings, api_key).' },
        target_id: { type: 'string', description: 'Filter by exact targetId.' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'marketplace_update_policy',
    description:
      'Update live marketplace pre-moderation policy flags (whether listings, merchant stalls, or reviews require admin/agent approval before becoming publicly visible). Requires scope: settings:manage.',
    requiredScope: 'settings:manage',
    inputSchema: {
      type: 'object',
      properties: {
        listings_require_approval: {
          type: 'boolean',
          description: 'Hold new/edited kind:30402 listings in pending review until approved.',
        },
        stalls_require_approval: {
          type: 'boolean',
          description: 'Hold kind:30017 merchant stalls in pending review until approved.',
        },
        reviews_require_approval: {
          type: 'boolean',
          description: 'Hold kind:30404 reviews and kind:30405 replies in pending review until approved.',
        },
      },
      additionalProperties: true,
    },
  },
];

export const MCP_RESOURCES: readonly McpResourceDefinition[] = [
  {
    uri: 'marketplace://stats',
    name: 'Marketplace Moderation Stats',
    description:
      'Live counts of pending, approved, rejected, and removed submissions, merchants, blocked pubkeys, active API keys, Blossom blobs, and relay clients.',
    mimeType: 'application/json',
  },
  {
    uri: 'marketplace://policy',
    name: 'Marketplace Moderation Policy',
    description:
      'Active pre-moderation policy configuration for listings, merchant stalls, and reviews.',
    mimeType: 'application/json',
  },
  {
    uri: 'marketplace://queue/pending',
    name: 'Pending Moderation Queue',
    description:
      'All pending marketplace submissions currently awaiting admin or agent approval.',
    mimeType: 'application/json',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sendJsonRpcOk(
  req: IncomingMessage,
  res: ServerResponse,
  id: unknown,
  result: unknown,
  corsOrigin: string,
): void {
  sendJson(
    req,
    res,
    200,
    {
      jsonrpc: '2.0',
      id,
      result,
    },
    corsOrigin,
  );
}

function sendJsonRpcError(
  req: IncomingMessage,
  res: ServerResponse,
  id: unknown,
  code: number,
  message: string,
  corsOrigin: string,
  data?: unknown,
): void {
  const errorObj: Record<string, unknown> = { code, message };
  if (data !== undefined) {
    errorObj.data = data;
  }
  sendJson(
    req,
    res,
    200,
    {
      jsonrpc: '2.0',
      id: id === undefined ? null : id,
      error: errorObj,
    },
    corsOrigin,
  );
}

function buildToolSuccessResult(payload: unknown): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    isError: false,
  };
}

function buildToolErrorResult(error: string, message: string): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error, message }, null, 2) }],
    isError: true,
  };
}

function readStringArg(args: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof args[key] === 'string') {
      return args[key] as string;
    }
  }
  return undefined;
}

function readBooleanArg(args: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  for (const key of keys) {
    if (typeof args[key] === 'boolean') {
      return args[key] as boolean;
    }
  }
  return undefined;
}

function readIntArg(args: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'number' && Number.isSafeInteger(val)) {
      return val;
    }
  }
  return undefined;
}

/**
 * Native Streamable HTTP Model Context Protocol (MCP 2025-03-26) JSON-RPC 2.0 server at `/mcp`.
 *
 * Authenticates via:
 * - `Authorization: Bearer <smk_...>` (or static `MODERATION_API_KEY`) with `mcp:access` scope
 * - OR authenticated Admin Nostr session cookie / NIP-98 `Authorization: Nostr <base64(kind:27235)>`
 */
export function createMcpHandler(options: McpServerOptions): HttpHandler {
  const { authSession, moderation } = options;
  const corsOrigin = options.corsOrigin?.trim() || '*';
  const mountPath = (options.mountPath ?? MCP_MOUNT_PATH).replace(/\/+$/, '') || '/mcp';
  const version = options.version ?? '0.1.0';

  const toolByName = new Map<string, McpToolDefinition>();
  for (const def of MCP_TOOL_DEFINITIONS) {
    toolByName.set(def.name, def);
  }

  async function executeToolCall(
    toolName: string,
    args: Record<string, unknown>,
    scopes: readonly ApiKeyScope[],
    actor: ModerationActor,
  ): Promise<Record<string, unknown>> {
    const def = toolByName.get(toolName);
    if (!def) {
      return buildToolErrorResult('unknown_tool', `Unknown MCP tool: ${toolName}`);
    }

    if (!hasRequiredScope(scopes, def.requiredScope)) {
      return buildToolErrorResult(
        'insufficient_scope',
        `API key is missing required scope "${def.requiredScope}" for tool "${toolName}".`,
      );
    }

    try {
      switch (toolName) {
        case 'marketplace_get_stats': {
          return buildToolSuccessResult(moderation.getStats());
        }

        case 'marketplace_list_queue': {
          const rawStatus = readStringArg(args, 'status')?.trim().toLowerCase();
          let status: ModerationStatus | 'all' | undefined;
          if (rawStatus) {
            if (rawStatus === 'all' || isModerationStatus(rawStatus)) {
              status = rawStatus;
            } else {
              return buildToolErrorResult(
                'validation_error',
                'status must be one of pending, approved, rejected, removed, or all.',
              );
            }
          }

          let kinds: number[] | undefined;
          const singleKind = readIntArg(args, 'kind');
          if (Array.isArray(args.kinds)) {
            kinds = args.kinds.filter(
              (k): k is number => typeof k === 'number' && Number.isSafeInteger(k),
            );
          }
          if (singleKind !== undefined) {
            kinds = kinds ? [...kinds, singleKind] : [singleKind];
          }

          const queue = moderation.listQueue({
            status,
            kinds,
            pubkey: readStringArg(args, 'pubkey'),
            search: readStringArg(args, 'search'),
            limit: readIntArg(args, 'limit'),
            offset: readIntArg(args, 'offset'),
          });
          return buildToolSuccessResult(queue);
        }

        case 'marketplace_inspect_event': {
          const eventId = readStringArg(args, 'event_id', 'eventId')?.trim() ?? '';
          if (!eventId) {
            return buildToolErrorResult('validation_error', 'event_id is required.');
          }
          const detail = moderation.inspectEvent(eventId);
          if (!detail) {
            return buildToolErrorResult('not_found', `Moderation event not found: ${eventId}`);
          }
          return buildToolSuccessResult(detail);
        }

        case 'marketplace_approve_item': {
          const eventId = readStringArg(args, 'event_id', 'eventId')?.trim() ?? '';
          if (!eventId) {
            return buildToolErrorResult('validation_error', 'event_id is required.');
          }
          const reason = readStringArg(args, 'reason');
          const res = moderation.approveEvent(eventId, actor, reason);
          if (!res) {
            return buildToolErrorResult('not_found', `Moderation event not found: ${eventId}`);
          }
          return buildToolSuccessResult(res);
        }

        case 'marketplace_reject_item': {
          const eventId = readStringArg(args, 'event_id', 'eventId')?.trim() ?? '';
          const reason = readStringArg(args, 'reason') ?? '';
          if (!eventId) {
            return buildToolErrorResult('validation_error', 'event_id is required.');
          }
          const res = moderation.rejectEvent(eventId, actor, reason);
          if (!res) {
            return buildToolErrorResult('not_found', `Moderation event not found: ${eventId}`);
          }
          return buildToolSuccessResult(res);
        }

        case 'marketplace_remove_item': {
          const eventId = readStringArg(args, 'event_id', 'eventId')?.trim() ?? '';
          const reason = readStringArg(args, 'reason') ?? '';
          if (!eventId) {
            return buildToolErrorResult('validation_error', 'event_id is required.');
          }
          const res = moderation.removeEvent(eventId, actor, reason);
          if (!res) {
            return buildToolErrorResult('not_found', `Moderation event not found: ${eventId}`);
          }
          return buildToolSuccessResult(res);
        }

        case 'marketplace_restore_item': {
          const eventId = readStringArg(args, 'event_id', 'eventId')?.trim() ?? '';
          if (!eventId) {
            return buildToolErrorResult('validation_error', 'event_id is required.');
          }
          const rawTarget = readStringArg(args, 'target_status', 'targetStatus') ?? 'approved';
          if (rawTarget !== 'approved' && rawTarget !== 'pending') {
            return buildToolErrorResult(
              'validation_error',
              'target_status must be "approved" or "pending".',
            );
          }
          const reason = readStringArg(args, 'reason');
          const res = moderation.restoreEvent(eventId, actor, rawTarget, reason);
          if (!res) {
            return buildToolErrorResult('not_found', `Moderation event not found: ${eventId}`);
          }
          return buildToolSuccessResult(res);
        }

        case 'marketplace_list_merchants': {
          return buildToolSuccessResult({ merchants: moderation.listMerchants() });
        }

        case 'marketplace_ban_pubkey': {
          const pubkey = readStringArg(args, 'pubkey') ?? '';
          const reason = readStringArg(args, 'reason') ?? '';
          const removeEvents = readBooleanArg(args, 'remove_events', 'removeEvents') ?? true;
          const res = moderation.banPubkey(pubkey, actor, reason, removeEvents);
          return buildToolSuccessResult(res);
        }

        case 'marketplace_unban_pubkey': {
          const pubkey = readStringArg(args, 'pubkey') ?? '';
          const reason = readStringArg(args, 'reason');
          const res = moderation.unbanPubkey(pubkey, actor, reason);
          return buildToolSuccessResult(res);
        }

        case 'marketplace_delete_media': {
          const sha256 = readStringArg(args, 'sha256') ?? '';
          const reason = readStringArg(args, 'reason');
          const res = await moderation.deleteBlob(sha256, actor, reason);
          return buildToolSuccessResult(res);
        }

        case 'marketplace_get_audit_log': {
          const entries = moderation.getAuditLog({
            limit: readIntArg(args, 'limit'),
            offset: readIntArg(args, 'offset'),
            action: readStringArg(args, 'action'),
            actorId: readStringArg(args, 'actor', 'actor_id', 'actorId'),
            targetType: readStringArg(args, 'target_type', 'targetType'),
            targetId: readStringArg(args, 'target_id', 'targetId'),
          });
          return buildToolSuccessResult({ entries });
        }

        case 'marketplace_update_policy': {
          const patch: Partial<ModerationPolicy> = {};
          const listings = readBooleanArg(
            args,
            'listings_require_approval',
            'listingsRequireApproval',
          );
          const stalls = readBooleanArg(args, 'stalls_require_approval', 'stallsRequireApproval');
          const reviews = readBooleanArg(
            args,
            'reviews_require_approval',
            'reviewsRequireApproval',
          );

          if (listings !== undefined) patch.listingsRequireApproval = listings;
          if (stalls !== undefined) patch.stallsRequireApproval = stalls;
          if (reviews !== undefined) patch.reviewsRequireApproval = reviews;

          const res = moderation.updatePolicy(patch, actor);
          return buildToolSuccessResult(res);
        }

        default:
          return buildToolErrorResult('unknown_tool', `Unknown MCP tool: ${toolName}`);
      }
    } catch (err) {
      if (err instanceof ModerationValidationError) {
        return buildToolErrorResult(err.code, err.message);
      }
      return buildToolErrorResult(
        'internal_error',
        err instanceof Error ? err.message : 'Unexpected tool execution error.',
      );
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    } catch {
      return false;
    }

    if (pathname !== mountPath) {
      return false;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req, corsOrigin));
      res.end();
      return true;
    }

    if (method === 'GET') {
      sendApiError(
        req,
        res,
        405,
        'method_not_allowed',
        'Scruple Marketplace MCP uses stateless Streamable HTTP; send JSON-RPC 2.0 requests via POST /mcp.',
        corsOrigin,
        undefined,
        { Allow: 'POST' },
      );
      return true;
    }

    if (method !== 'POST') {
      sendApiError(
        req,
        res,
        405,
        'method_not_allowed',
        'Expected POST /mcp for JSON-RPC 2.0 MCP requests.',
        corsOrigin,
        undefined,
        { Allow: 'POST' },
      );
      return true;
    }

    // Authenticate Bearer smk_... (with mcp:access scope) OR Admin Nostr session/NIP-98
    const auth = authSession.authenticateRequest(req);
    if (!auth.ok) {
      sendApiError(req, res, 401, auth.error, auth.message, corsOrigin);
      return true;
    }

    let scopes: ApiKeyScope[];
    let actor: ModerationActor;

    if (auth.method === 'bearer') {
      if (!hasRequiredScope(auth.scopes, 'mcp:access')) {
        sendApiError(
          req,
          res,
          403,
          'insufficient_scope',
          'API key is missing required scope "mcp:access".',
          corsOrigin,
        );
        return true;
      }
      scopes = auth.scopes;
      actor = {
        actorType: 'mcp',
        actorId: auth.actorId,
        keyId: auth.apiKey.id,
        keyName: auth.apiKey.name,
      };
    } else {
      if (!auth.isAdmin) {
        sendApiError(
          req,
          res,
          403,
          'forbidden',
          'Admin privileges or an authorized Bearer API key with "mcp:access" are required for /mcp.',
          corsOrigin,
        );
        return true;
      }
      scopes = [...API_KEY_SCOPES];
      actor = {
        actorType: 'mcp',
        actorId: auth.pubkey,
        pubkey: auth.pubkey,
      };
    }

    let rawBody: Buffer;
    try {
      rawBody = await readRawBody(req, MAX_MCP_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyReadError) {
        sendApiError(req, res, err.statusCode, err.code, err.message, corsOrigin);
      } else {
        sendApiError(req, res, 400, 'body_read_error', 'Failed to read MCP request body.', corsOrigin);
      }
      return true;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch (err) {
      sendJsonRpcError(
        req,
        res,
        null,
        -32700,
        `Parse error: ${err instanceof Error ? err.message : 'invalid JSON'}`,
        corsOrigin,
      );
      return true;
    }

    if (!isRecord(parsed)) {
      sendJsonRpcError(req, res, null, -32600, 'Invalid Request: body must be a JSON object.', corsOrigin);
      return true;
    }

    const rpc = parsed as unknown as JsonRpcRequest;
    const hasId = Object.prototype.hasOwnProperty.call(parsed, 'id') && rpc.id !== undefined;

    if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' || rpc.method.trim() === '') {
      sendJsonRpcError(
        req,
        res,
        hasId ? rpc.id : null,
        -32600,
        'Invalid Request: jsonrpc must be "2.0" and method must be a non-empty string.',
        corsOrigin,
      );
      return true;
    }

    // JSON-RPC notifications (no `id`, e.g. `notifications/initialized`) return 202 Accepted with empty body
    if (!hasId) {
      res.writeHead(202, buildCorsHeaders(req, corsOrigin));
      res.end();
      return true;
    }

    const id = rpc.id;

    switch (rpc.method) {
      case 'initialize': {
        sendJsonRpcOk(
          req,
          res,
          id,
          {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: 'scruple-marketplace',
              version,
            },
            instructions:
              'Scruple Marketplace non-custodial moderation MCP server. Inspect the pre-moderation queue, approve/reject/remove/restore submissions, manage merchants and pubkey bans, delete Blossom media, update policy, and read the audit log. Private kind:1059 order messages are strictly inaccessible.',
          },
          corsOrigin,
        );
        return true;
      }

      case 'ping': {
        sendJsonRpcOk(req, res, id, {}, corsOrigin);
        return true;
      }

      case 'tools/list': {
        const tools = MCP_TOOL_DEFINITIONS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        }));
        sendJsonRpcOk(req, res, id, { tools }, corsOrigin);
        return true;
      }

      case 'tools/call': {
        if (!isRecord(rpc.params) || typeof rpc.params.name !== 'string') {
          sendJsonRpcError(
            req,
            res,
            id,
            -32602,
            'Invalid params: tools/call requires { name: string, arguments?: object }.',
            corsOrigin,
          );
          return true;
        }
        const toolName = rpc.params.name;
        const rawArgs = rpc.params.arguments;
        if (rawArgs !== undefined && rawArgs !== null && !isRecord(rawArgs)) {
          sendJsonRpcError(
            req,
            res,
            id,
            -32602,
            'Invalid params: arguments must be a JSON object.',
            corsOrigin,
          );
          return true;
        }
        if (!toolByName.has(toolName)) {
          sendJsonRpcError(req, res, id, -32602, `Unknown tool: ${toolName}`, corsOrigin);
          return true;
        }

        const toolResult = await executeToolCall(
          toolName,
          isRecord(rawArgs) ? rawArgs : {},
          scopes,
          actor,
        );
        sendJsonRpcOk(req, res, id, toolResult, corsOrigin);
        return true;
      }

      case 'resources/list': {
        sendJsonRpcOk(req, res, id, { resources: MCP_RESOURCES }, corsOrigin);
        return true;
      }

      case 'resources/read': {
        if (!hasRequiredScope(scopes, 'moderation:read')) {
          sendJsonRpcError(
            req,
            res,
            id,
            -32003,
            'API key is missing required scope "moderation:read" to read MCP resources.',
            corsOrigin,
            { code: 'insufficient_scope' },
          );
          return true;
        }
        if (!isRecord(rpc.params) || typeof rpc.params.uri !== 'string') {
          sendJsonRpcError(
            req,
            res,
            id,
            -32602,
            'Invalid params: resources/read requires { uri: string }.',
            corsOrigin,
          );
          return true;
        }

        const uri = rpc.params.uri.trim();
        let data: unknown;
        if (uri === 'marketplace://stats') {
          data = moderation.getStats();
        } else if (uri === 'marketplace://policy') {
          data = moderation.getPolicy();
        } else if (uri === 'marketplace://queue/pending') {
          data = moderation.listQueue({ status: 'pending', limit: 100 });
        } else {
          sendJsonRpcError(req, res, id, -32002, `Resource not found: ${uri}`, corsOrigin);
          return true;
        }

        sendJsonRpcOk(
          req,
          res,
          id,
          {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
          corsOrigin,
        );
        return true;
      }

      default: {
        sendJsonRpcError(req, res, id, -32601, `Method not found: ${rpc.method}`, corsOrigin);
        return true;
      }
    }
  };
}
