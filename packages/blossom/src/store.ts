import { existsSync, mkdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { normalizePubkey } from '@scruple-marketplace/shared';
import { isPubkeyBlockedInDb } from '@scruple-marketplace/shared/db';

export interface BlossomBlobRecord {
  sha256: string;
  pubkey: string;
  mimeType: string;
  size: number;
  extension: string;
  createdAt: number;
  uploadedAt: number;
}

export interface BlossomBlobDescriptor {
  url: string;
  sha256: string;
  size: number;
  type: string;
  uploaded: number;
}

interface BlossomBlobRow {
  sha256: string;
  pubkey: string;
  mime_type: string;
  size: number;
  extension: string;
  created_at: number;
  uploaded_at: number;
}

export interface ListBlobsOptions {
  cursor?: string | null;
  limit?: number;
  since?: number | null;
  until?: number | null;
}

export interface ListAllBlobsOptions {
  pubkey?: string;
  limit?: number;
  offset?: number;
}

const MAX_LIST_LIMIT = 100;
const MAX_ADMIN_LIST_LIMIT = 200;
const DEFAULT_LIST_LIMIT = 50;

function rowToRecord(row: BlossomBlobRow): BlossomBlobRecord {
  return {
    sha256: row.sha256,
    pubkey: row.pubkey,
    mimeType: row.mime_type,
    size: Number(row.size),
    extension: row.extension,
    createdAt: Number(row.created_at),
    uploadedAt: Number(row.uploaded_at),
  };
}

/**
 * Filesystem + SQLite backed Blossom blob store. Blob bytes are addressed by
 * their lowercase hex SHA-256 and stored atomically under two-character shard
 * subdirectories (`<storageDir>/<sha256[0..2]>/<sha256>`).
 */
export class BlossomStore {
  readonly storageDir: string;
  readonly tempDir: string;

  private readonly db: DatabaseSync;
  private readonly stmtGet: StatementSync;
  private readonly stmtUpsert: StatementSync;
  private readonly stmtDelete: StatementSync;
  private readonly stmtList: StatementSync;
  private readonly stmtListAfterCursor: StatementSync;
  private readonly stmtListAll: StatementSync;
  private readonly stmtListAllByPubkey: StatementSync;
  private readonly stmtCount: StatementSync;
  private readonly stmtCountByPubkey: StatementSync;

  constructor(db: DatabaseSync, storageDir: string) {
    const resolvedStorageDir = storageDir.trim() || './data/blossom';
    this.db = db;
    this.storageDir = resolvedStorageDir;
    this.tempDir = join(resolvedStorageDir, '.tmp');
    mkdirSync(this.storageDir, { recursive: true });
    mkdirSync(this.tempDir, { recursive: true });

    this.stmtGet = db.prepare(
      `SELECT sha256, pubkey, mime_type, size, extension, created_at, uploaded_at
       FROM blossom_blobs WHERE sha256 = ? LIMIT 1`,
    );
    this.stmtUpsert = db.prepare(
      `INSERT INTO blossom_blobs
         (sha256, pubkey, mime_type, size, extension, created_at, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET
         mime_type = excluded.mime_type,
         size = excluded.size,
         extension = excluded.extension,
         uploaded_at = excluded.uploaded_at`,
    );
    this.stmtDelete = db.prepare('DELETE FROM blossom_blobs WHERE sha256 = ?');
    this.stmtList = db.prepare(
      `SELECT sha256, pubkey, mime_type, size, extension, created_at, uploaded_at
       FROM blossom_blobs
       WHERE pubkey = ?
         AND (? IS NULL OR uploaded_at >= ?)
         AND (? IS NULL OR uploaded_at <= ?)
       ORDER BY uploaded_at DESC, sha256 ASC
       LIMIT ?`,
    );
    this.stmtListAfterCursor = db.prepare(
      `SELECT sha256, pubkey, mime_type, size, extension, created_at, uploaded_at
       FROM blossom_blobs
       WHERE pubkey = ?
         AND (uploaded_at < ? OR (uploaded_at = ? AND sha256 > ?))
         AND (? IS NULL OR uploaded_at >= ?)
         AND (? IS NULL OR uploaded_at <= ?)
       ORDER BY uploaded_at DESC, sha256 ASC
       LIMIT ?`,
    );
    this.stmtListAll = db.prepare(
      `SELECT sha256, pubkey, mime_type, size, extension, created_at, uploaded_at
       FROM blossom_blobs
       ORDER BY uploaded_at DESC, sha256 ASC
       LIMIT ? OFFSET ?`,
    );
    this.stmtListAllByPubkey = db.prepare(
      `SELECT sha256, pubkey, mime_type, size, extension, created_at, uploaded_at
       FROM blossom_blobs
       WHERE pubkey = ?
       ORDER BY uploaded_at DESC, sha256 ASC
       LIMIT ? OFFSET ?`,
    );
    this.stmtCount = db.prepare('SELECT COUNT(*) AS cnt FROM blossom_blobs');
    this.stmtCountByPubkey = db.prepare(
      'SELECT COUNT(*) AS cnt FROM blossom_blobs WHERE pubkey = ?',
    );
  }

  /** Live-check whether `pubkey` is currently blocked in SQLite `blocked_pubkeys`. */
  isPubkeyBlocked(pubkey: string): boolean {
    return isPubkeyBlockedInDb(this.db, pubkey);
  }

  /** Deterministic on-disk path for a blob (2-char SHA-256 shard directory). */
  blobPath(sha256: string): string {
    return join(this.storageDir, sha256.slice(0, 2), sha256);
  }

  get(sha256: string): BlossomBlobRecord | null {
    const row = this.stmtGet.get(sha256) as BlossomBlobRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  hasFile(sha256: string): boolean {
    return existsSync(this.blobPath(sha256));
  }

  countBlobs(): number {
    const row = this.stmtCount.get() as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  countByPubkey(pubkey: string): number {
    const norm = normalizePubkey(pubkey);
    if (!norm) return 0;
    const row = this.stmtCountByPubkey.get(norm) as { cnt: number } | undefined;
    return row ? Number(row.cnt) : 0;
  }

  /** Admin listing across all blobs (or filtered by pubkey) with offset pagination. */
  listAll(options: ListAllBlobsOptions = {}): BlossomBlobRecord[] {
    const limit = Math.min(
      MAX_ADMIN_LIST_LIMIT,
      Math.max(1, Math.trunc(options.limit ?? DEFAULT_LIST_LIMIT)),
    );
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));

    if (options.pubkey !== undefined && options.pubkey.trim().length > 0) {
      const norm = normalizePubkey(options.pubkey);
      if (!norm) return [];
      const rows = this.stmtListAllByPubkey.all(
        norm,
        limit,
        offset,
      ) as unknown as BlossomBlobRow[];
      return rows.map(rowToRecord);
    }

    const rows = this.stmtListAll.all(limit, offset) as unknown as BlossomBlobRow[];
    return rows.map(rowToRecord);
  }

  /**
   * Atomically move a fully written temporary upload into its 2-char shard path
   * and persist metadata in SQLite `blossom_blobs`. Returns `created: false`
   * when an identical blob already exists.
   */
  storeTempFile(
    tempPath: string,
    record: BlossomBlobRecord,
  ): { created: boolean; record: BlossomBlobRecord } {
    const existing = this.get(record.sha256);
    if (existing && this.hasFile(record.sha256)) {
      this.removeTemp(tempPath);
      return { created: false, record: existing };
    }

    const finalPath = this.blobPath(record.sha256);
    mkdirSync(dirname(finalPath), { recursive: true });
    renameSync(tempPath, finalPath);

    this.stmtUpsert.run(
      record.sha256,
      record.pubkey,
      record.mimeType,
      record.size,
      record.extension,
      record.createdAt,
      record.uploadedAt,
    );

    return { created: true, record: this.get(record.sha256) ?? record };
  }

  delete(sha256: string): boolean {
    const existing = this.get(sha256);
    if (!existing) return false;
    this.stmtDelete.run(sha256);
    try {
      unlinkSync(this.blobPath(sha256));
    } catch {
      // File may already be missing; SQLite metadata row is the source of truth.
    }
    return true;
  }

  listByPubkey(pubkey: string, options: ListBlobsOptions = {}): BlossomBlobRecord[] {
    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, Math.trunc(options.limit ?? DEFAULT_LIST_LIMIT)),
    );
    const since = options.since ?? null;
    const until = options.until ?? null;

    if (options.cursor) {
      const cursor = this.get(options.cursor);
      if (!cursor || cursor.pubkey !== pubkey) return [];
      const rows = this.stmtListAfterCursor.all(
        pubkey,
        cursor.uploadedAt,
        cursor.uploadedAt,
        cursor.sha256,
        since,
        since,
        until,
        until,
        limit,
      ) as unknown as BlossomBlobRow[];
      return rows.map(rowToRecord);
    }

    const rows = this.stmtList.all(
      pubkey,
      since,
      since,
      until,
      until,
      limit,
    ) as unknown as BlossomBlobRow[];
    return rows.map(rowToRecord);
  }

  removeTemp(tempPath: string): void {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Ignore cleanup failures.
    }
  }
}

/** Build the BUD-02 Blob Descriptor served to clients. */
export function toBlobDescriptor(
  record: BlossomBlobRecord,
  publicBaseUrl: string,
): BlossomBlobDescriptor {
  const base = publicBaseUrl.replace(/\/+$/, '');
  return {
    url: `${base}/${record.sha256}.${record.extension}`,
    sha256: record.sha256,
    size: record.size,
    type: record.mimeType,
    uploaded: record.uploadedAt,
  };
}
