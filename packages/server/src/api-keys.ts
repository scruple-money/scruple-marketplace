import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { StatementSync } from 'node:sqlite';
import {
  API_KEY_SCOPES,
  isApiKeyScope,
  type ApiKeyRecordDTO,
  type ApiKeyScope,
  type CreatedApiKeyDTO,
} from '@scruple-marketplace/shared';
import type { DatabaseSync } from '@scruple-marketplace/shared/db';
import { firstHeaderValue } from './cors.js';

export const API_KEY_TOKEN_PREFIX = 'smk_';
export const ENV_MODERATION_API_KEY_ACTOR_ID = 'env:moderation_api_key';

export interface ApiKeyServiceOptions {
  db: DatabaseSync;
  /** Optional static bootstrap API key (from `MODERATION_API_KEY` env var). Grants all 5 scopes. */
  bootstrapApiKey?: string | null;
  nowSeconds?: () => number;
}

export interface CreateApiKeyInput {
  name: string;
  scopes: readonly string[];
  createdBy: string;
}

export interface AuthenticatedApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  actorId: string;
  scopes: ApiKeyScope[];
  isEnvBootstrap: boolean;
}

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes_json: string;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeHashEqual(a: Buffer, b: Buffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

function parseScopesJson(raw: string): ApiKeyScope[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<ApiKeyScope>();
    for (const item of parsed) {
      if (isApiKeyScope(item)) {
        seen.add(item);
      }
    }
    return API_KEY_SCOPES.filter((s) => seen.has(s));
  } catch {
    return [];
  }
}

function rowToRecordDto(row: ApiKeyRow): ApiKeyRecordDTO {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: parseScopesJson(row.scopes_json),
    createdBy: row.created_by,
    createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at !== null ? Number(row.last_used_at) : null,
    revokedAt: row.revoked_at !== null ? Number(row.revoked_at) : null,
  };
}

/** Extract bearer token from an `Authorization: Bearer <token>` HTTP header. */
export function extractBearerToken(
  authHeader: string | string[] | undefined,
): string | null {
  const raw = firstHeaderValue(authHeader);
  const match = /^Bearer\s+(\S+)$/i.exec(raw);
  return match?.[1]?.trim() || null;
}

export function hasRequiredScope(
  scopes: readonly ApiKeyScope[],
  required: ApiKeyScope,
): boolean {
  return scopes.includes(required);
}

/**
 * Scoped agent API key manager backed by SQLite `api_keys` (SHA-256 hashes only — NEVER plaintext)
 * plus optional static `MODERATION_API_KEY` environment bootstrap support.
 */
export class ApiKeyService {
  private readonly bootstrapKeyHash: Buffer | null;
  private readonly bootstrapKeyPrefix: string | null;
  private readonly nowSeconds: () => number;
  private readonly stmtList: StatementSync;
  private readonly stmtGetById: StatementSync;
  private readonly stmtFindByHash: StatementSync;
  private readonly stmtInsert: StatementSync;
  private readonly stmtRevoke: StatementSync;
  private readonly stmtTouchLastUsed: StatementSync;
  private readonly stmtCountActive: StatementSync;

  constructor(options: ApiKeyServiceOptions) {
    const trimmedBootstrap = options.bootstrapApiKey?.trim() ?? '';
    this.bootstrapKeyHash = trimmedBootstrap.length > 0 ? sha256Buffer(trimmedBootstrap) : null;
    this.bootstrapKeyPrefix =
      trimmedBootstrap.length > 0 ? trimmedBootstrap.slice(0, 12) : null;
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));

    this.stmtList = options.db.prepare(
      `SELECT id, name, key_prefix, key_hash, scopes_json, created_by, created_at, last_used_at, revoked_at
       FROM api_keys
       ORDER BY created_at DESC, id ASC`,
    );
    this.stmtGetById = options.db.prepare(
      `SELECT id, name, key_prefix, key_hash, scopes_json, created_by, created_at, last_used_at, revoked_at
       FROM api_keys
       WHERE id = ?
       LIMIT 1`,
    );
    this.stmtFindByHash = options.db.prepare(
      `SELECT id, name, key_prefix, key_hash, scopes_json, created_by, created_at, last_used_at, revoked_at
       FROM api_keys
       WHERE key_hash = ?
       LIMIT 1`,
    );
    this.stmtInsert = options.db.prepare(
      `INSERT INTO api_keys
         (id, name, key_prefix, key_hash, scopes_json, created_by, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    );
    this.stmtRevoke = options.db.prepare(
      `UPDATE api_keys
       SET revoked_at = ?
       WHERE id = ? AND revoked_at IS NULL`,
    );
    this.stmtTouchLastUsed = options.db.prepare(
      'UPDATE api_keys SET last_used_at = ? WHERE id = ?',
    );
    this.stmtCountActive = options.db.prepare(
      'SELECT COUNT(*) AS cnt FROM api_keys WHERE revoked_at IS NULL',
    );
  }

  hasBootstrapKey(): boolean {
    return this.bootstrapKeyHash !== null;
  }

  listApiKeys(): ApiKeyRecordDTO[] {
    const rows = this.stmtList.all() as unknown as ApiKeyRow[];
    return rows.map(rowToRecordDto);
  }

  getApiKeyById(id: string): ApiKeyRecordDTO | null {
    const trimmed = id.trim();
    if (!trimmed) return null;
    const row = this.stmtGetById.get(trimmed) as ApiKeyRow | undefined;
    return row ? rowToRecordDto(row) : null;
  }

  countActiveApiKeys(): number {
    const row = this.stmtCountActive.get() as { cnt: number } | undefined;
    return (row ? Number(row.cnt) : 0) + (this.bootstrapKeyHash ? 1 : 0);
  }

  createApiKey(input: CreateApiKeyInput): CreatedApiKeyDTO {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 100) {
      throw new Error('API key name must be between 1 and 100 characters.');
    }

    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      throw new Error('At least one valid API key scope is required.');
    }

    const validatedScopes = new Set<ApiKeyScope>();
    for (const rawScope of input.scopes) {
      if (!isApiKeyScope(rawScope)) {
        throw new Error(`Unsupported API key scope: ${String(rawScope)}`);
      }
      validatedScopes.add(rawScope);
    }

    const orderedScopes = API_KEY_SCOPES.filter((s) => validatedScopes.has(s));
    if (orderedScopes.length === 0) {
      throw new Error('At least one valid API key scope is required.');
    }

    const createdBy = input.createdBy.trim();
    if (!createdBy) {
      throw new Error('createdBy is required.');
    }

    const id = randomUUID();
    const token = `${API_KEY_TOKEN_PREFIX}${randomBytes(32).toString('hex')}`;
    const keyPrefix = token.slice(0, 12);
    const keyHash = sha256Buffer(token).toString('hex');
    const createdAt = this.nowSeconds();

    this.stmtInsert.run(
      id,
      name,
      keyPrefix,
      keyHash,
      JSON.stringify(orderedScopes),
      createdBy,
      createdAt,
    );

    return {
      id,
      name,
      keyPrefix,
      scopes: orderedScopes,
      createdBy,
      createdAt,
      lastUsedAt: null,
      revokedAt: null,
      token,
    };
  }

  revokeApiKey(id: string): boolean {
    const trimmed = id.trim();
    if (!trimmed) return false;
    const nowSec = this.nowSeconds();
    const result = this.stmtRevoke.run(nowSec, trimmed);
    return Number(result.changes) > 0;
  }

  authenticateBearerToken(
    authHeader: string | string[] | undefined,
  ): AuthenticatedApiKey | null {
    const token = extractBearerToken(authHeader);
    if (!token) return null;

    const presentedHash = sha256Buffer(token);

    // 1. Check optional static MODERATION_API_KEY bootstrap token
    if (
      this.bootstrapKeyHash !== null &&
      constantTimeHashEqual(presentedHash, this.bootstrapKeyHash)
    ) {
      return {
        id: ENV_MODERATION_API_KEY_ACTOR_ID,
        name: 'Environment Bootstrap Key',
        keyPrefix: this.bootstrapKeyPrefix ?? 'env',
        actorId: ENV_MODERATION_API_KEY_ACTOR_ID,
        scopes: [...API_KEY_SCOPES],
        isEnvBootstrap: true,
      };
    }

    // 2. Lookup hashed key in SQLite `api_keys`
    const presentedHex = presentedHash.toString('hex');
    const row = this.stmtFindByHash.get(presentedHex) as ApiKeyRow | undefined;
    if (!row) return null;

    // Constant-time verification on decoded SHA-256 bytes
    let storedHash: Buffer;
    try {
      storedHash = Buffer.from(row.key_hash, 'hex');
    } catch {
      return null;
    }
    if (!constantTimeHashEqual(presentedHash, storedHash)) {
      return null;
    }

    // Reject revoked keys
    if (row.revoked_at !== null) {
      return null;
    }

    const nowSec = this.nowSeconds();
    this.stmtTouchLastUsed.run(nowSec, row.id);

    return {
      id: row.id,
      name: row.name,
      keyPrefix: row.key_prefix,
      actorId: `${row.name} (${row.key_prefix})`,
      scopes: parseScopesJson(row.scopes_json),
      isEnvBootstrap: false,
    };
  }
}
