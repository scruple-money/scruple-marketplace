import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { DatabaseSync } from 'node:sqlite';
import type { HttpHandler, ModerationPolicy, NostrEvent } from '@scruple-marketplace/shared';
import {
  createNip11Handler,
  DEFAULT_RELAY_LIMITS,
  type RelayLimits,
} from './nip11.js';
import { NostrRelay } from './relay.js';
import { SQLiteEventStore } from './store.js';

export {
  DEFAULT_AUTH_WINDOW_SECONDS,
  generateAuthChallenge,
  isValidNostrEventShape,
  normalizeRelayUrl,
  timingSafeStringEqual,
  verifyAuthEvent,
  verifyEventSignature,
  type AuthVerificationResult,
  type VerifyAuthOptions,
} from './nip42.js';

export {
  buildNip11Document,
  createNip11Handler,
  DEFAULT_RELAY_LIMITS,
  SUPPORTED_NIPS,
  type Nip11Document,
  type Nip11Options,
  type RelayLimits,
} from './nip11.js';

export {
  compileFilterToSql,
  matchesAnyFilter,
  matchesFilter,
  validateFilter,
  type CompiledSqlQuery,
  type FilterValidationResult,
  type FilterVisibilityOptions,
} from './filters.js';

export {
  validateMarketplaceEvent,
  type MarketplaceEventValidationResult,
} from './validation.js';

export {
  SlidingWindowRateLimiter,
  type SlidingWindowRateLimiterOptions,
} from './rate-limiter.js';

export {
  extractDTag,
  isAddressableKind,
  isEphemeralKind,
  isReplaceableKind,
  isSafeListingStatusDowngrade,
  SQLiteEventStore,
  type ModerationQueueFilter,
  type ModerationQueueResult,
  type ModerationStatusBreakdown,
  type RawStoredEvent,
  type SaveEventOptions,
  type SetModerationStatusOptions,
  type SetModerationStatusResult,
  type SQLiteEventStoreOptions,
  type StoreEventResult,
} from './store.js';

export {
  AUTHOR_MISMATCH_MESSAGE,
  canConnectionReceiveEvent,
  DEFAULT_RATE_LIMIT_PER_MIN,
  EVENT_AUTH_REQUIRED_MESSAGE,
  GIFT_WRAP_RESTRICTED_MESSAGE,
  MAX_FUTURE_DRIFT_SECONDS,
  MIN_EVENT_CREATED_AT,
  NIP70_REQUIRED_MESSAGE,
  NostrRelay,
  PENDING_REVIEW_OK_MESSAGE,
  PRIVATE_REQ_AUTH_REQUIRED_MESSAGE,
  PUBKEY_BLOCKED_MESSAGE,
  RATE_LIMITED_MESSAGE,
  WRITE_ALLOWLIST_MESSAGE,
  type ActiveSubscription,
  type NostrRelayOptions,
  type RelayConnectionState,
} from './relay.js';

export interface RelayModuleConfig {
  relayPublicUrl: string;
  additionalAllowedRelayUrls?: readonly string[];
  db: DatabaseSync;
  requireNip70?: boolean;
  writeAllowlistPubkeys?: readonly string[];
  blockedPubkeys?: readonly string[];
  adminPubkeys?: readonly string[];
  defaultModerationPolicy?: Partial<ModerationPolicy>;
  rateLimitPerMin?: number;
  authWindowSeconds?: number;
  wsPaths?: readonly string[];
  relayName?: string;
  relayDescription?: string;
  relayPubkey?: string;
  relayContact?: string;
  publicUrl?: string;
  blossomUrl?: string;
  maxConnections?: number;
  pingIntervalMs?: number;
  limits?: Partial<RelayLimits>;
  nowMs?: () => number;
}

export interface RelayModule {
  relay: NostrRelay;
  eventStore: SQLiteEventStore;
  handleNip11: HttpHandler;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  publishApprovedEvent: (event: NostrEvent) => void;
  getStats: () => { connectedClients: number; storedEvents: number; activeListings: number };
  close: () => Promise<void>;
}

/**
 * Create the complete Scruple Marketplace Nostr relay module wired to the shared
 * SQLite database (`node:sqlite` `DatabaseSync`), ready to be mounted in
 * `@scruple-marketplace/server`.
 */
export function createRelayModule(config: RelayModuleConfig): RelayModule {
  const limits: RelayLimits = {
    ...DEFAULT_RELAY_LIMITS,
    ...config.limits,
  };
  const wsPaths = config.wsPaths ?? ['/', '/ws'];
  const eventStore = new SQLiteEventStore(config.db, {
    defaultModerationPolicy: config.defaultModerationPolicy,
  });

  const relay = new NostrRelay({
    relayPublicUrl: config.relayPublicUrl,
    additionalAllowedRelayUrls: config.additionalAllowedRelayUrls,
    eventStore,
    wsPaths,
    requireNip70: config.requireNip70,
    writeAllowlistPubkeys: config.writeAllowlistPubkeys,
    blockedPubkeys: config.blockedPubkeys,
    adminPubkeys: config.adminPubkeys,
    defaultModerationPolicy: config.defaultModerationPolicy,
    rateLimitPerMin: config.rateLimitPerMin,
    authWindowSeconds: config.authWindowSeconds,
    maxConnections: config.maxConnections,
    pingIntervalMs: config.pingIntervalMs,
    limits,
    nowMs: config.nowMs,
  });

  const handleNip11 = createNip11Handler({
    name: config.relayName,
    description: config.relayDescription,
    pubkey: config.relayPubkey,
    contact: config.relayContact,
    publicUrl: config.publicUrl,
    blossomUrl: config.blossomUrl,
    limits,
    paths: wsPaths,
  });

  return {
    relay,
    eventStore,
    handleNip11,
    handleUpgrade: (req, socket, head) => relay.handleUpgrade(req, socket, head),
    publishApprovedEvent: (event) => relay.publishApprovedEvent(event),
    getStats: () => ({
      connectedClients: relay.connectionCount,
      storedEvents: eventStore.countEvents(),
      activeListings: eventStore.countActiveListings(),
    }),
    close: () => relay.close(),
  };
}
