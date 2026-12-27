import type { DatabaseSync } from 'node:sqlite';
import type { BlossomBlobAdminDTO, HttpHandler } from '@scruple-marketplace/shared';
import {
  createBlossomServer,
  DEFAULT_ALLOWED_MIME_TYPES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_MOUNT_PATH,
  normalizeMountPath,
  type BlossomServer,
  type BlossomServerOptions,
} from './server.js';
import { BlossomStore, type ListAllBlobsOptions } from './store.js';

export {
  parseBlossomAuthorization,
  validateBlossomAuthorization,
  type BlossomAuthFailure,
  type BlossomAuthResult,
  type BlossomAuthSuccess,
  type BlossomVerb,
  type ValidateBlossomAuthOptions,
} from './auth.js';

export {
  BlossomStore,
  toBlobDescriptor,
  type BlossomBlobDescriptor,
  type BlossomBlobRecord,
  type ListAllBlobsOptions,
  type ListBlobsOptions,
} from './store.js';

export {
  createBlossomServer,
  DEFAULT_ALLOWED_MIME_TYPES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_MOUNT_PATH,
  normalizeMountPath,
  type BlossomServer,
  type BlossomServerOptions,
};

const LOWER_HEX_64_RE = /^[0-9a-f]{64}$/;

export interface BlossomModuleConfig {
  db: DatabaseSync;
  storageDir: string;
  mountPath?: string;
  publicUrl?: string;
  maxUploadBytes?: number;
  allowedMimeTypes?: readonly string[];
  writeAllowlistPubkeys?: readonly string[];
  blockedPubkeys?: readonly string[];
  adminPubkeys?: readonly string[];
  enabled?: boolean;
  nowSec?: () => number;
}

export interface BlossomModule {
  enabled: boolean;
  mountPath: string;
  handleHttp: HttpHandler;
  listAllBlobs: (options?: ListAllBlobsOptions) => BlossomBlobAdminDTO[];
  adminDeleteBlob: (sha256: string) => Promise<boolean>;
  getStats: () => { enabled: boolean; blobCount: number };
  close: () => Promise<void>;
}

/**
 * Create the Scruple Marketplace Blossom media module (BUD-01/BUD-02/BUD-06/BUD-11/BUD-12),
 * wired to the shared SQLite `blossom_blobs` table and sharded filesystem storage.
 */
export function createBlossomModule(config: BlossomModuleConfig): BlossomModule {
  const enabled = config.enabled ?? true;
  const mountPath = normalizeMountPath(config.mountPath);

  if (!enabled) {
    return {
      enabled: false,
      mountPath,
      handleHttp: async () => false,
      listAllBlobs: () => [],
      adminDeleteBlob: async () => false,
      getStats: () => ({ enabled: false, blobCount: 0 }),
      close: async () => {},
    };
  }

  const store = new BlossomStore(config.db, config.storageDir);
  const server = createBlossomServer({
    store,
    mountPath,
    publicUrl: config.publicUrl,
    maxUploadBytes: config.maxUploadBytes,
    allowedMimeTypes: config.allowedMimeTypes,
    writeAllowlistPubkeys: config.writeAllowlistPubkeys,
    blockedPubkeys: config.blockedPubkeys,
    adminPubkeys: config.adminPubkeys,
    nowSec: config.nowSec,
  });

  const descriptorBase = (config.publicUrl?.trim() || server.mountPath).replace(/\/+$/, '');

  return {
    enabled: true,
    mountPath: server.mountPath,
    handleHttp: server.handler,
    listAllBlobs: (options?: ListAllBlobsOptions): BlossomBlobAdminDTO[] =>
      store.listAll(options).map((record) => ({
        sha256: record.sha256,
        url: `${descriptorBase}/${record.sha256}.${record.extension}`,
        pubkey: record.pubkey,
        mimeType: record.mimeType,
        size: record.size,
        extension: record.extension,
        createdAt: record.createdAt,
        uploadedAt: record.uploadedAt,
      })),
    adminDeleteBlob: async (sha256: string): Promise<boolean> => {
      const normalized = sha256.trim().toLowerCase();
      if (!LOWER_HEX_64_RE.test(normalized)) {
        return false;
      }
      return store.delete(normalized);
    },
    getStats: () => ({
      enabled: true,
      blobCount: store.countBlobs(),
    }),
    close: async () => {
      // Shared SQLite DB is owned by the host server; nothing extra to close.
    },
  };
}
