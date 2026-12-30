import {
  finalizeEvent,
  generateSecretKey,
  SimplePool,
  type EventTemplate,
  type VerifiedEvent,
} from 'nostr-tools';
import {
  buildOrderStatusNotification,
  DEFAULT_DM_DISCOVERY_RELAYS,
  NOSTR_KINDS,
  normalizePubkey,
  normalizeRelayUrl,
  selectLatestDmRelayList,
  type DerivedOrder,
  type NostrEvent,
  type OrderStatusNotification,
  type OrderStepPayload,
} from '@scruple-marketplace/shared';
import { createDmWraps } from './nip59';
import type { NostrSigner } from './signer';

const DEFAULT_HIT_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_MISS_TTL_MS = 2 * 60 * 1000; // 2 minutes
const DEFAULT_DISCOVERY_TIMEOUT_MS = 4_000;
const DEFAULT_DISCOVERY_GRACE_AFTER_EVENT_MS = 1_200;
const DEFAULT_PUBLISH_TIMEOUT_MS = 5_000;
const DEFAULT_POST_SUCCESS_GRACE_MS = 1_200;
const DEFAULT_IDLE_TIMEOUT_MS = 15_000;

interface CachedDmRelaysEntry {
  relays: string[];
  hasPublishedList: boolean;
  fetchedAt: number;
}

export interface DmRelayPublishFailure {
  url: string;
  reason: string;
}

export interface DmRelayPublishSummary {
  deliveredRelays: string[];
  failedRelays: DmRelayPublishFailure[];
}

export interface Nip17DeliveryResult {
  status: 'sent' | 'failed' | 'no_dm_relays' | 'skipped';
  recipientPubkey: string;
  relays: string[];
  deliveredRelays: string[];
  failedRelays: DmRelayPublishFailure[];
  wrapId?: string;
  reason?: string;
}

export type DmRelayQueryFn = (
  relays: string[],
  filter: { kinds: number[]; authors: string[] },
) => Promise<NostrEvent[]>;

export type DmRelayPublishFn = (
  relays: string[],
  event: NostrEvent,
) => Promise<DmRelayPublishSummary>;

export interface DmRelayClientOptions {
  discoveryRelays?: readonly string[];
  hitTtlMs?: number;
  missTtlMs?: number;
  discoveryTimeoutMs?: number;
  discoveryGraceAfterEventMs?: number;
  publishTimeoutMs?: number;
  postSuccessGraceMs?: number;
  nowMs?: () => number;
  queryEvents?: DmRelayQueryFn;
  publishEvent?: DmRelayPublishFn;
  pool?: SimplePool;
}

function normalizeRelayList(relays: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of relays) {
    const normalized = normalizeRelayUrl(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function isLocalRelayUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function isHttpsBrowserPage(): boolean {
  return typeof window !== 'undefined' && window.location?.protocol === 'https:';
}

function errorToReason(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err || 'unknown error');
}

/**
 * NIP-17 DM Relay Discovery (`kind: 10050`) & Gift-Wrap Delivery Client.
 *
 * - Discovers recipients' published DM relays (`kind: 10050`) by querying well-known
 *   public discovery relays (Damus, Primal, nos.lol, Coracle Indexer, Ditto) with
 *   strict BIP-340 Schnorr signature verification and NIP-01 replaceable selection.
 * - Caches discovered relay lists in memory with in-flight deduplication and prefetch support.
 * - Delivers NIP-17 gift wraps (`kind: 1059` -> `kind: 13` -> `kind: 14`) directly to
 *   the recipient's published DM relays without leaking sender identity.
 */
export class DmRelayClient {
  private discoveryRelays: string[];
  private readonly hitTtlMs: number;
  private readonly missTtlMs: number;
  private readonly discoveryTimeoutMs: number;
  private readonly discoveryGraceAfterEventMs: number;
  private readonly publishTimeoutMs: number;
  private readonly postSuccessGraceMs: number;
  private readonly nowMs: () => number;
  private readonly customQueryEvents?: DmRelayQueryFn;
  private readonly customPublishEvent?: DmRelayPublishFn;
  private pool: SimplePool | null;
  private readonly ownsPool: boolean;
  private readonly cache = new Map<string, CachedDmRelaysEntry>();
  private readonly inflight = new Map<string, Promise<string[]>>();

  constructor(options?: DmRelayClientOptions) {
    this.discoveryRelays =
      options?.discoveryRelays !== undefined
        ? normalizeRelayList(options.discoveryRelays)
        : [...DEFAULT_DM_DISCOVERY_RELAYS];
    this.hitTtlMs = options?.hitTtlMs ?? DEFAULT_HIT_TTL_MS;
    this.missTtlMs = options?.missTtlMs ?? DEFAULT_MISS_TTL_MS;
    this.discoveryTimeoutMs = options?.discoveryTimeoutMs ?? DEFAULT_DISCOVERY_TIMEOUT_MS;
    this.discoveryGraceAfterEventMs =
      options?.discoveryGraceAfterEventMs ?? DEFAULT_DISCOVERY_GRACE_AFTER_EVENT_MS;
    this.publishTimeoutMs = options?.publishTimeoutMs ?? DEFAULT_PUBLISH_TIMEOUT_MS;
    this.postSuccessGraceMs = options?.postSuccessGraceMs ?? DEFAULT_POST_SUCCESS_GRACE_MS;
    this.nowMs = options?.nowMs ?? (() => Date.now());
    this.customQueryEvents = options?.queryEvents;
    this.customPublishEvent = options?.publishEvent;
    this.pool = options?.pool ?? null;
    this.ownsPool = !options?.pool;
  }

  getDiscoveryRelays(): string[] {
    return [...this.discoveryRelays];
  }

  setDiscoveryRelays(relays: readonly string[]): void {
    const normalized = normalizeRelayList(relays);
    if (normalized.length === 0) return;

    const changed =
      normalized.length !== this.discoveryRelays.length ||
      normalized.some((url, idx) => url !== this.discoveryRelays[idx]);
    this.discoveryRelays = normalized;

    if (changed) {
      // Clear cached misses so newly configured discovery relays can resolve them
      for (const [pk, entry] of this.cache.entries()) {
        if (!entry.hasPublishedList || entry.relays.length === 0) {
          this.cache.delete(pk);
        }
      }
    }
  }

  getCachedRelays(pubkeyInput: string): string[] | null {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return null;
    const entry = this.cache.get(pubkey);
    if (!entry) return null;
    const ttl = entry.hasPublishedList && entry.relays.length > 0 ? this.hitTtlMs : this.missTtlMs;
    if (this.nowMs() - entry.fetchedAt > ttl) return null;
    return [...entry.relays];
  }

  /**
   * Discover a recipient's published NIP-17 DM relays (`kind: 10050`) from the
   * configured discovery relays, caching hits and misses with in-flight deduplication.
   */
  async discoverDmRelays(
    pubkeyInput: string,
    options?: { forceRefresh?: boolean },
  ): Promise<string[]> {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return [];

    if (!options?.forceRefresh) {
      const cached = this.getCachedRelays(pubkey);
      if (cached !== null) {
        return cached;
      }
    }

    const existingInflight = this.inflight.get(pubkey);
    if (existingInflight && !options?.forceRefresh) {
      return existingInflight.then((relays) => [...relays]);
    }

    if (this.discoveryRelays.length === 0) {
      return [];
    }

    const runDiscovery = async (): Promise<string[]> => {
      try {
        const events = await this.queryDiscoveryRelays(pubkey);
        const latest = selectLatestDmRelayList(events, pubkey, { verifySignatures: true });
        const relays = latest ? [...latest.relays] : [];
        this.cache.set(pubkey, {
          relays,
          hasPublishedList: latest !== null,
          fetchedAt: this.nowMs(),
        });
        return relays;
      } catch {
        this.cache.set(pubkey, {
          relays: [],
          hasPublishedList: false,
          fetchedAt: this.nowMs(),
        });
        return [];
      }
    };

    const queryPromise = runDiscovery().finally(() => {
      if (this.inflight.get(pubkey) === queryPromise) {
        this.inflight.delete(pubkey);
      }
    });

    this.inflight.set(pubkey, queryPromise);
    return queryPromise.then((relays) => [...relays]);
  }

  /** Warm the DM relay cache in the background for one or more pubkeys. */
  prefetch(pubkeys: Iterable<string>): void {
    if (this.discoveryRelays.length === 0) return;
    for (const raw of pubkeys) {
      const pubkey = normalizePubkey(raw);
      if (!pubkey) continue;
      if (this.getCachedRelays(pubkey) !== null || this.inflight.has(pubkey)) continue;
      void this.discoverDmRelays(pubkey).catch(() => {});
    }
  }

  /**
   * Publish a NIP-59 `kind: 1059` gift wrap to all provided DM relays in parallel.
   * Uses a fresh ephemeral key for NIP-42 AUTH ONLY if a relay demands auth on write,
   * preserving NIP-17 sender metadata privacy.
   */
  async publishGiftWrap(
    relays: readonly string[],
    wrap: NostrEvent,
  ): Promise<DmRelayPublishSummary> {
    const normalized = normalizeRelayList(relays);
    if (normalized.length === 0) {
      return { deliveredRelays: [], failedRelays: [] };
    }

    const failedRelays: DmRelayPublishFailure[] = [];
    const targetRelays: string[] = [];
    const httpsPage = isHttpsBrowserPage();

    for (const url of normalized) {
      if (httpsPage && url.startsWith('ws://') && !isLocalRelayUrl(url)) {
        failedRelays.push({
          url,
          reason: 'skipped insecure ws:// relay from HTTPS page',
        });
        continue;
      }
      targetRelays.push(url);
    }

    if (targetRelays.length === 0) {
      return { deliveredRelays: [], failedRelays };
    }

    if (this.customPublishEvent) {
      try {
        const res = await this.customPublishEvent(targetRelays, wrap);
        return {
          deliveredRelays: [...res.deliveredRelays],
          failedRelays: [...failedRelays, ...res.failedRelays],
        };
      } catch (err) {
        const reason = errorToReason(err);
        return {
          deliveredRelays: [],
          failedRelays: [
            ...failedRelays,
            ...targetRelays.map((url) => ({ url, reason })),
          ],
        };
      }
    }

    const pool = this.getPool();
    const ephemeralAuthSign = async (evt: EventTemplate): Promise<VerifiedEvent> =>
      finalizeEvent(evt, generateSecretKey());

    type RelayOutcome =
      | { url: string; ok: true }
      | { url: string; ok: false; reason: string };

    const delivered: string[] = [];
    const failed: DmRelayPublishFailure[] = [...failedRelays];

    return new Promise<DmRelayPublishSummary>((resolve) => {
      let settled = false;
      let completedCount = 0;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (graceTimer !== null) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        resolve({
          deliveredRelays: [...delivered],
          failedRelays: [...failed],
        });
      };

      const hardTimer = setTimeout(finish, this.publishTimeoutMs + 250);

      for (const url of targetRelays) {
        const rawPromises = pool.publish([url], wrap, {
          maxWait: this.publishTimeoutMs,
          onauth: ephemeralAuthSign,
        });
        const rawPromise = rawPromises[0];

        const bounded: Promise<RelayOutcome> = new Promise<RelayOutcome>((resolveRelay) => {
          let relayDone = false;
          const relayTimer = setTimeout(() => {
            if (relayDone) return;
            relayDone = true;
            resolveRelay({ url, ok: false, reason: 'publish timed out' });
          }, this.publishTimeoutMs);

          rawPromise
            .then(() => {
              if (relayDone) return;
              relayDone = true;
              clearTimeout(relayTimer);
              resolveRelay({ url, ok: true });
            })
            .catch((err) => {
              if (relayDone) return;
              relayDone = true;
              clearTimeout(relayTimer);
              resolveRelay({ url, ok: false, reason: errorToReason(err) });
            });
        });

        void bounded.then((outcome) => {
          completedCount += 1;
          if (!settled) {
            if (outcome.ok) {
              delivered.push(outcome.url);
              if (
                graceTimer === null &&
                completedCount < targetRelays.length &&
                this.postSuccessGraceMs > 0 &&
                this.postSuccessGraceMs < this.publishTimeoutMs
              ) {
                graceTimer = setTimeout(finish, this.postSuccessGraceMs);
              }
            } else {
              failed.push({ url: outcome.url, reason: outcome.reason });
            }
            if (completedCount >= targetRelays.length) {
              finish();
            }
          }
        });
      }
    });
  }

  /**
   * Discover `recipientPubkey`'s published `kind: 10050` DM relays, build a NIP-17
   * recipient gift wrap (`kind: 1059` -> `kind: 13` -> `kind: 14`), and publish it
   * to their DM relays. Never calls the signer if no DM relays are published.
   */
  async sendNip17Notification(params: {
    signer: NostrSigner;
    senderPubkey: string;
    recipientPubkey: string;
    content: string;
    createdAt?: number;
  }): Promise<Nip17DeliveryResult> {
    const normSender = normalizePubkey(params.senderPubkey);
    const normRecipient = normalizePubkey(params.recipientPubkey);
    if (!normSender || !normRecipient || normSender === normRecipient) {
      return {
        status: 'skipped',
        recipientPubkey: normRecipient ?? params.recipientPubkey,
        relays: [],
        deliveredRelays: [],
        failedRelays: [],
        reason: 'invalid or self-addressed recipient',
      };
    }

    if (!params.signer.supportsNip44) {
      return {
        status: 'skipped',
        recipientPubkey: normRecipient,
        relays: [],
        deliveredRelays: [],
        failedRelays: [],
        reason: 'signer does not support NIP-44',
      };
    }

    const relays = await this.discoverDmRelays(normRecipient);
    if (relays.length === 0) {
      return {
        status: 'no_dm_relays',
        recipientPubkey: normRecipient,
        relays: [],
        deliveredRelays: [],
        failedRelays: [],
      };
    }

    const bundle = await createDmWraps(
      params.signer,
      normSender,
      normRecipient,
      params.content,
      params.createdAt,
      { protect: false, includeSelfCopy: false },
    );

    const publishResult = await this.publishGiftWrap(relays, bundle.recipientWrap);
    return {
      status: publishResult.deliveredRelays.length > 0 ? 'sent' : 'failed',
      recipientPubkey: normRecipient,
      relays,
      deliveredRelays: publishResult.deliveredRelays,
      failedRelays: publishResult.failedRelays,
      wrapId: bundle.recipientWrap.id,
    };
  }

  /**
   * High-level helper for order status transitions: formats the notification for
   * the appropriate counterparty (skipping `order_note`), discovers their published
   * DM relays, and delivers the NIP-17 DM.
   */
  async notifyOrderStatusUpdate(params: {
    signer: NostrSigner;
    senderPubkey: string;
    counterpartyPubkey: string;
    payload: OrderStepPayload;
    order?: DerivedOrder | null;
    publicOrigin?: string | null;
    createdAt?: number;
  }): Promise<(Nip17DeliveryResult & { notification: OrderStatusNotification }) | null> {
    const notification = buildOrderStatusNotification({
      payload: params.payload,
      senderPubkey: params.senderPubkey,
      fallbackCounterpartyPubkey: params.counterpartyPubkey,
      order: params.order,
      publicOrigin: params.publicOrigin,
    });
    if (!notification) return null;

    const delivery = await this.sendNip17Notification({
      signer: params.signer,
      senderPubkey: params.senderPubkey,
      recipientPubkey: notification.recipientPubkey,
      content: notification.content,
      createdAt: params.createdAt,
    });
    return {
      ...delivery,
      notification,
    };
  }

  clearCache(): void {
    this.cache.clear();
  }

  destroy(): void {
    this.cache.clear();
    this.inflight.clear();
    if (this.ownsPool && this.pool) {
      try {
        this.pool.destroy();
      } catch {
        // ignore
      }
      this.pool = null;
    }
  }

  private getPool(): SimplePool {
    if (!this.pool) {
      const pool = new SimplePool({ enableReconnect: false });
      pool.idleTimeout = DEFAULT_IDLE_TIMEOUT_MS;
      pool.maxWaitForConnection = Math.min(3_000, this.discoveryTimeoutMs);
      this.pool = pool;
    }
    return this.pool;
  }

  private queryDiscoveryRelays(pubkey: string): Promise<NostrEvent[]> {
    const relays = this.discoveryRelays;
    if (relays.length === 0) return Promise.resolve([]);

    if (this.customQueryEvents) {
      return this.customQueryEvents([...relays], {
        kinds: [NOSTR_KINDS.DM_RELAY_LIST],
        authors: [pubkey],
      }).catch(() => []);
    }

    const pool = this.getPool();
    return new Promise<NostrEvent[]>((resolve) => {
      const events: NostrEvent[] = [];
      let settled = false;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      let closer: { close: (reason?: string) => void } | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (graceTimer !== null) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        try {
          closer?.close('dm-relay-discovery-complete');
        } catch {
          // ignore
        }
        resolve(events);
      };

      const hardTimer = setTimeout(finish, this.discoveryTimeoutMs);

      closer = pool.subscribe(
        [...relays],
        { kinds: [NOSTR_KINDS.DM_RELAY_LIST], authors: [pubkey] },
        {
          maxWait: this.discoveryTimeoutMs,
          onevent: (ev) => {
            const candidate = ev as NostrEvent;
            events.push(candidate);
            if (
              graceTimer === null &&
              this.discoveryGraceAfterEventMs > 0 &&
              this.discoveryGraceAfterEventMs < this.discoveryTimeoutMs &&
              selectLatestDmRelayList([candidate], pubkey, { verifySignatures: true }) !== null
            ) {
              graceTimer = setTimeout(finish, this.discoveryGraceAfterEventMs);
            }
          },
          oneose: finish,
          onclose: finish,
        },
      );

      if (settled) {
        try {
          closer.close('dm-relay-discovery-complete');
        } catch {
          // ignore
        }
      }
    });
  }
}

export const dmRelayClient = new DmRelayClient();
