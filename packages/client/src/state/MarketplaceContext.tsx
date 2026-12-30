import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buildDeletionTemplate,
  buildListingTemplate,
  buildOrderReceiptTemplate,
  buildReviewReplyTemplate,
  buildReviewTemplate,
  buildStallTemplate,
  computeListingReputation,
  computeMerchantReputation,
  computeVerifiedOrderSet,
  DEFAULT_MODERATION_POLICY,
  deriveAllOrders,
  getAllTagValues,
  listingAddressTag,
  NOSTR_KINDS,
  normalizeModerationPolicy,
  normalizePubkey,
  parseListingAddressTag,
  parseListingEvent,
  parseOrderReceiptEvent,
  parseReviewEvent,
  parseReviewReplyEvent,
  parseStallEvent,
  type AppConfigResponse,
  type ChainAddressCheckResponse,
  type ChainTxVerificationResponse,
  type DerivedOrder,
  type MarketplaceListing,
  type MarketplaceListingInput,
  type MarketplaceReview,
  type MarketplaceReviewInput,
  type MerchantStall,
  type MerchantStallInput,
  type MerchantSubmissionDTO,
  type ModerationPolicy,
  type NostrEvent,
  type NostrFilter,
  type OrderAction,
  type OrderReceipt,
  type OrderReceiptInput,
  type OrderStepPayload,
  type ReputationSummary,
  type ReviewReply,
  type ReviewReplyInput,
  type UserProfile,
  type VerifiedOrderRecord,
} from '@scruple-marketplace/shared';
import {
  buildDefaultAppConfig,
  fetchAdminStats,
  fetchAppConfig,
  fetchChainAddress,
  fetchChainTx,
  fetchMySubmissions,
} from '../lib/api-client';
import { dmRelayClient } from '../lib/dm-relays';
import {
  createDmWraps,
  createOrderStepWraps,
  unwrapGiftWrap,
  type DirectMessage,
  type OrderStepEvent,
} from '../lib/nip59';
import { profilePool } from '../lib/profile-pool';
import {
  MarketplaceRelayClient,
  type RelayStateSnapshot,
} from '../lib/relay-client';
import { useAuth } from './AuthContext';

export interface DmThread {
  peerPubkey: string;
  messages: DirectMessage[];
  lastMessage: DirectMessage;
  lastTimestamp: number;
  unreadCount: number;
}

export interface PublishListingResult {
  event: NostrEvent;
  listing: MarketplaceListing;
  pendingModeration: boolean;
  okMessage: string;
}

export interface MarketplaceContextValue {
  config: AppConfigResponse;
  configLoaded: boolean;
  moderationPolicy: ModerationPolicy;
  relayState: RelayStateSnapshot;
  publicLoaded: boolean;
  privateLoaded: boolean;
  listings: MarketplaceListing[];
  stalls: MerchantStall[];
  receipts: OrderReceipt[];
  reviews: MarketplaceReview[];
  reviewReplies: ReviewReply[];
  verifiedOrders: ReadonlyMap<string, VerifiedOrderRecord>;
  orders: DerivedOrder[];
  dmThreads: DmThread[];
  unreadDmCount: number;
  pendingOrderActionCount: number;
  mySubmissions: MerchantSubmissionDTO[];
  mySubmissionsLoading: boolean;
  mySubmissionsError: string | null;
  refreshMySubmissions: () => Promise<MerchantSubmissionDTO[]>;
  adminPendingCount: number;
  refreshAdminPendingCount: () => Promise<number>;
  syncModerationPolicy: (policy: ModerationPolicy) => void;
  markDmThreadRead: (peerPubkey: string) => void;
  markOrderRead: (orderId: string) => void;
  publishStall: (input: MerchantStallInput) => Promise<MerchantStall>;
  publishListing: (input: MarketplaceListingInput) => Promise<PublishListingResult>;
  deleteListing: (listing: MarketplaceListing, reason?: string) => Promise<void>;
  sendOrderStep: (
    counterpartyPubkey: string,
    payload: OrderStepPayload,
  ) => Promise<OrderStepEvent>;
  prefetchDmRelays?: (pubkeys: readonly string[]) => void;
  publishOrderReceipt: (input: OrderReceiptInput) => Promise<OrderReceipt>;
  publishReview: (input: MarketplaceReviewInput) => Promise<MarketplaceReview>;
  publishReviewReply: (input: ReviewReplyInput) => Promise<ReviewReply>;
  sendDirectMessage: (recipientPubkey: string, content: string) => Promise<DirectMessage>;
  searchListingsRemote: (
    searchText: string,
    extraFilter?: Partial<NostrFilter>,
  ) => Promise<MarketplaceListing[]>;
  getProfile: (pubkey: string) => UserProfile | null;
  getStall: (pubkey: string, stallId?: string) => MerchantStall | null;
  getListing: (pubkey: string, slug: string) => MarketplaceListing | null;
  getListingByAddress: (addressTag: string) => MarketplaceListing | null;
  getListingsByMerchant: (pubkey: string) => MarketplaceListing[];
  getListingReviews: (listingAddress: string) => MarketplaceReview[];
  getMerchantReviews: (merchantPubkey: string) => MarketplaceReview[];
  getReviewReplies: (reviewEventId: string) => ReviewReply[];
  getMerchantReputation: (pubkey: string) => ReputationSummary;
  getListingReputation: (listingAddress: string) => ReputationSummary;
  isOrderVerified: (orderId: string, listingAddress?: string) => boolean;
  hasPublishedReceipt: (orderId: string, actorPubkey?: string) => boolean;
  verifyChainTx: (txid: string) => Promise<ChainTxVerificationResponse>;
  checkChainAddress: (address: string) => Promise<ChainAddressCheckResponse>;
  reconnectRelay: () => void;
}

const MarketplaceContext = createContext<MarketplaceContextValue | null>(null);

const PRIMARY_ORDER_ACTIONS: ReadonlySet<OrderAction> = new Set([
  'accept',
  'send_payment',
  'confirm_payment',
  'fulfill',
  'complete',
]);

function dmReadStorageKey(pubkey: string): string {
  return `scruple-marketplace:dm-read:${pubkey}`;
}

function orderReadStorageKey(pubkey: string): string {
  return `scruple-marketplace:order-read:${pubkey}`;
}

function loadReadMap(key: string): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveReadMap(key: string, map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

function isNewerAddressable(
  next: { createdAt: number; id: string },
  prev: { createdAt: number; id: string } | undefined,
): boolean {
  if (!prev) return true;
  if (next.createdAt !== prev.createdAt) return next.createdAt > prev.createdAt;
  return next.id < prev.id;
}

export const MarketplaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    signer,
    pubkey,
    supportsNip44,
    httpSession,
    httpSessionVerifiedForActivePubkey,
    isAdmin,
    syncSessionPolicy,
  } = useAuth();

  const [config, setConfig] = useState<AppConfigResponse>(() => buildDefaultAppConfig());
  const [configLoaded, setConfigLoaded] = useState(false);
  const [moderationPolicy, setModerationPolicy] = useState<ModerationPolicy>(() => ({
    ...DEFAULT_MODERATION_POLICY,
  }));

  const [mySubmissions, setMySubmissions] = useState<MerchantSubmissionDTO[]>([]);
  const [mySubmissionsLoading, setMySubmissionsLoading] = useState(false);
  const [mySubmissionsError, setMySubmissionsError] = useState<string | null>(null);
  const [adminPendingCount, setAdminPendingCount] = useState(0);

  const relayRef = useRef<MarketplaceRelayClient | null>(null);
  if (!relayRef.current) {
    relayRef.current = new MarketplaceRelayClient(config.relayUrl);
  }

  const [relayState, setRelayState] = useState<RelayStateSnapshot>(() =>
    relayRef.current!.getSnapshot(),
  );
  const [publicLoaded, setPublicLoaded] = useState(false);
  const [privateLoaded, setPrivateLoaded] = useState(false);

  // Public marketplace state keyed by canonical addressable coordinates
  const [stallsMap, setStallsMap] = useState<Map<string, MerchantStall>>(() => new Map());
  const [listingsMap, setListingsMap] = useState<Map<string, MarketplaceListing>>(() => new Map());
  const [receiptsMap, setReceiptsMap] = useState<Map<string, OrderReceipt>>(() => new Map());
  const [reviewsMap, setReviewsMap] = useState<Map<string, MarketplaceReview>>(() => new Map());
  const [repliesMap, setRepliesMap] = useState<Map<string, ReviewReply>>(() => new Map());

  // NIP-09 deletion state (verified by event author!)
  const [deletedEventIds, setDeletedEventIds] = useState<Map<string, Set<string>>>(() => new Map());
  const [deletedCoords, setDeletedCoords] = useState<Map<string, number>>(() => new Map());

  // Private decrypted NIP-59 state
  const [orderStepsMap, setOrderStepsMap] = useState<Map<string, OrderStepEvent>>(() => new Map());
  const [dmMap, setDmMap] = useState<Map<string, DirectMessage>>(() => new Map());
  const [dmReadCursors, setDmReadCursors] = useState<Record<string, number>>({});
  const [orderReadCursors, setOrderReadCursors] = useState<Record<string, number>>({});

  // Profile pool reactivity ticker
  const [, setProfileTick] = useState(0);

  const seenWrapIdsRef = useRef<Set<string>>(new Set());
  const decryptChainRef = useRef<Promise<void>>(Promise.resolve());

  // Subscribe to profilePool updates so getProfile() consumers re-render smoothly
  useEffect(() => {
    return profilePool.subscribe(() => {
      setProfileTick((t) => t + 1);
    });
  }, []);

  // 1. Load runtime configuration from GET /api/config
  useEffect(() => {
    const controller = new AbortController();
    fetchAppConfig(controller.signal)
      .then((loaded) => {
        setConfig(loaded);
        setConfigLoaded(true);
        if (loaded.moderationPolicy) {
          setModerationPolicy(normalizeModerationPolicy(loaded.moderationPolicy));
        }
        if (Array.isArray(loaded.profileRelays) && loaded.profileRelays.length > 0) {
          profilePool.setRelays(loaded.profileRelays);
        }
        if (Array.isArray(loaded.dmDiscoveryRelays) && loaded.dmDiscoveryRelays.length > 0) {
          dmRelayClient.setDiscoveryRelays(loaded.dmDiscoveryRelays);
        }
        relayRef.current?.setRelayUrl(loaded.relayUrl);
      })
      .catch(() => {
        // Retain fallback default config if API is not yet up
        setConfigLoaded(true);
      });
    return () => controller.abort();
  }, []);

  // Keep live moderation policy synced with HTTP session responses
  useEffect(() => {
    if (httpSession?.policy) {
      setModerationPolicy(normalizeModerationPolicy(httpSession.policy));
    }
  }, [httpSession?.policy]);

  const syncModerationPolicy = useCallback(
    (nextPolicy: ModerationPolicy) => {
      const normalized = normalizeModerationPolicy(nextPolicy);
      setModerationPolicy(normalized);
      setConfig((prev) => ({ ...prev, moderationPolicy: normalized }));
      syncSessionPolicy(normalized);
    },
    [syncSessionPolicy],
  );

  const refreshMySubmissions = useCallback(async (): Promise<MerchantSubmissionDTO[]> => {
    setMySubmissionsLoading(true);
    setMySubmissionsError(null);
    try {
      const res = await fetchMySubmissions();
      const list = Array.isArray(res.submissions) ? res.submissions : [];
      setMySubmissions(list);
      return list;
    } catch (err) {
      setMySubmissionsError(
        err instanceof Error ? err.message : 'Unable to load merchant moderation status.',
      );
      return [];
    } finally {
      setMySubmissionsLoading(false);
    }
  }, []);

  const refreshAdminPendingCount = useCallback(async (): Promise<number> => {
    try {
      const stats = await fetchAdminStats();
      const count = stats.counts?.pending ?? 0;
      setAdminPendingCount(count);
      if (stats.policy) {
        setModerationPolicy(normalizeModerationPolicy(stats.policy));
      }
      return count;
    } catch {
      return 0;
    }
  }, []);

  // Auto-load merchant's own moderation submissions once their HTTP session is verified
  useEffect(() => {
    if (!pubkey || !httpSessionVerifiedForActivePubkey) {
      setMySubmissions([]);
      setMySubmissionsError(null);
      return;
    }
    void refreshMySubmissions();
  }, [pubkey, httpSessionVerifiedForActivePubkey, refreshMySubmissions]);

  // Auto-load & gently refresh admin pending badge count when authenticated as admin
  useEffect(() => {
    if (!isAdmin) {
      setAdminPendingCount(0);
      return;
    }
    void refreshAdminPendingCount();
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refreshAdminPendingCount();
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [isAdmin, refreshAdminPendingCount]);

  // Ingest a single public Nostr event into reactive marketplace stores
  const ingestPublicEvent = useCallback((event: NostrEvent) => {
    if (!event || typeof event.kind !== 'number' || typeof event.id !== 'string') return;

    if (event.kind === NOSTR_KINDS.METADATA) {
      profilePool.ingestKind0Event(event);
      return;
    }

    if (event.kind === NOSTR_KINDS.DELETION) {
      const author = normalizePubkey(event.pubkey);
      if (!author) return;
      const eIds = getAllTagValues(event.tags, 'e').map((id) => id.trim().toLowerCase());
      const aCoords = getAllTagValues(event.tags, 'a');

      if (eIds.length > 0) {
        setDeletedEventIds((prev) => {
          const next = new Map(prev);
          for (const id of eIds) {
            const set = new Set(next.get(id) ?? []);
            set.add(author);
            next.set(id, set);
          }
          return next;
        });
      }

      if (aCoords.length > 0) {
        setDeletedCoords((prev) => {
          let changed = false;
          const next = new Map(prev);
          for (const rawCoord of aCoords) {
            const parts = rawCoord.trim().split(':');
            if (parts.length !== 3) continue;
            const coordAuthor = normalizePubkey(parts[1]);
            if (coordAuthor !== author) continue;
            const canonical = `${parts[0]}:${coordAuthor}:${parts[2].toLowerCase()}`;
            const prevAt = next.get(canonical) ?? -1;
            if (event.created_at > prevAt) {
              next.set(canonical, event.created_at);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
      return;
    }

    if (event.kind === NOSTR_KINDS.MERCHANT_STALL) {
      const parsed = parseStallEvent(event);
      if (!parsed) return;
      profilePool.request([parsed.pubkey]);
      setStallsMap((prev) => {
        const current = prev.get(parsed.addressTag);
        if (!isNewerAddressable(parsed, current)) return prev;
        const next = new Map(prev);
        next.set(parsed.addressTag, parsed);
        return next;
      });
      return;
    }

    if (event.kind === NOSTR_KINDS.LISTING) {
      const parsed = parseListingEvent(event);
      if (!parsed) return;
      profilePool.request([parsed.pubkey]);
      setListingsMap((prev) => {
        const current = prev.get(parsed.addressTag);
        if (!isNewerAddressable(parsed, current)) return prev;
        const next = new Map(prev);
        next.set(parsed.addressTag, parsed);
        return next;
      });
      return;
    }

    if (event.kind === NOSTR_KINDS.ORDER_RECEIPT) {
      const parsed = parseOrderReceiptEvent(event);
      if (!parsed) return;
      const key = `${parsed.pubkey}:${parsed.orderId}`;
      setReceiptsMap((prev) => {
        const current = prev.get(key);
        if (!isNewerAddressable(parsed, current)) return prev;
        const next = new Map(prev);
        next.set(key, parsed);
        return next;
      });
      return;
    }

    if (event.kind === NOSTR_KINDS.REVIEW) {
      const parsed = parseReviewEvent(event);
      if (!parsed) return;
      profilePool.request([parsed.pubkey, parsed.merchantPubkey]);
      const key = `${parsed.pubkey}:${parsed.reviewId}`;
      setReviewsMap((prev) => {
        const current = prev.get(key);
        if (!isNewerAddressable(parsed, current)) return prev;
        const next = new Map(prev);
        next.set(key, parsed);
        return next;
      });
      return;
    }

    if (event.kind === NOSTR_KINDS.REVIEW_REPLY) {
      const parsed = parseReviewReplyEvent(event);
      if (!parsed) return;
      profilePool.request([parsed.pubkey, parsed.reviewerPubkey]);
      const key = `${parsed.pubkey}:${parsed.reviewEventId}`;
      setRepliesMap((prev) => {
        const current = prev.get(key);
        if (!isNewerAddressable(parsed, current)) return prev;
        const next = new Map(prev);
        next.set(key, parsed);
        return next;
      });
    }
  }, []);

  // 2. Connect relay immediately (zero paywall!) and subscribe to all public marketplace kinds
  useEffect(() => {
    const relay = relayRef.current!;
    const unsubState = relay.onStateChange(setRelayState);
    const unsubPublic = relay.subscribePublic({
      onEvent: ingestPublicEvent,
      onEose: () => setPublicLoaded(true),
    });
    relay.connect();

    return () => {
      unsubPublic();
      unsubState();
      relay.disconnect(true);
    };
  }, [ingestPublicEvent]);

  // 3. Attach active signer to relay client for NIP-42 AUTH & writes
  useEffect(() => {
    relayRef.current?.setSigner(signer);
  }, [signer]);

  // 4. Load per-pubkey read cursors & subscribe to private kind:1059 gift wraps when signed in
  useEffect(() => {
    seenWrapIdsRef.current.clear();
    setOrderStepsMap(new Map());
    setDmMap(new Map());
    setPrivateLoaded(false);

    if (!pubkey) {
      setDmReadCursors({});
      setOrderReadCursors({});
      return;
    }

    setDmReadCursors(loadReadMap(dmReadStorageKey(pubkey)));
    setOrderReadCursors(loadReadMap(orderReadStorageKey(pubkey)));
    profilePool.request([pubkey]);

    if (!signer || !supportsNip44) {
      setPrivateLoaded(true);
      return;
    }

    let cancelled = false;
    const relay = relayRef.current!;

    const unsubPrivate = relay.subscribePrivate(pubkey, {
      onEvent: (wrap) => {
        if (cancelled || wrap.kind !== NOSTR_KINDS.GIFT_WRAP) return;
        if (seenWrapIdsRef.current.has(wrap.id)) return;
        seenWrapIdsRef.current.add(wrap.id);

        decryptChainRef.current = decryptChainRef.current.then(async () => {
          if (cancelled) return;
          try {
            const unwrapped = await unwrapGiftWrap(signer, wrap, pubkey);
            if (cancelled) return;
            if (unwrapped.kind === 'dm') {
              const msg = unwrapped.message;
              profilePool.request([msg.peerPubkey]);
              setDmMap((prev) => {
                if (prev.has(msg.id)) return prev;
                const next = new Map(prev);
                next.set(msg.id, msg);
                return next;
              });
            } else {
              const step = unwrapped.step;
              profilePool.request([step.peerPubkey, step.senderPubkey]);
              setOrderStepsMap((prev) => {
                if (prev.has(step.id)) return prev;
                const next = new Map(prev);
                next.set(step.id, step);
                return next;
              });
            }
          } catch {
            // Silently skip non-marketplace or undecryptable wraps
          }
        });
      },
      onEose: () => {
        if (!cancelled) setPrivateLoaded(true);
      },
    });

    return () => {
      cancelled = true;
      unsubPrivate();
    };
  }, [signer, pubkey, supportsNip44]);

  // Helper to check NIP-09 deletion status
  const isDeletedEvent = useCallback(
    (eventId: string, authorPubkey: string, addressCoord?: string, createdAt = 0): boolean => {
      const delAuthors = deletedEventIds.get(eventId.toLowerCase());
      if (delAuthors && delAuthors.has(authorPubkey)) return true;
      if (addressCoord) {
        const delAt = deletedCoords.get(addressCoord);
        if (delAt !== undefined && delAt >= createdAt) return true;
      }
      return false;
    },
    [deletedEventIds, deletedCoords],
  );

  // Derived public collections
  const stalls = useMemo(() => {
    const out: MerchantStall[] = [];
    for (const s of stallsMap.values()) {
      if (isDeletedEvent(s.id, s.pubkey, s.addressTag, s.createdAt)) continue;
      out.push(s);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }, [stallsMap, isDeletedEvent]);

  const listings = useMemo(() => {
    const out: MarketplaceListing[] = [];
    for (const l of listingsMap.values()) {
      if (isDeletedEvent(l.id, l.pubkey, l.addressTag, l.createdAt)) continue;
      out.push(l);
    }
    return out.sort((a, b) => {
      if (b.publishedAt !== a.publishedAt) return b.publishedAt - a.publishedAt;
      return b.createdAt - a.createdAt;
    });
  }, [listingsMap, isDeletedEvent]);

  const receipts = useMemo(() => Array.from(receiptsMap.values()), [receiptsMap]);

  const reviews = useMemo(() => {
    const out: MarketplaceReview[] = [];
    for (const r of reviewsMap.values()) {
      const coord = `${NOSTR_KINDS.REVIEW}:${r.pubkey}:${r.reviewId}`;
      if (isDeletedEvent(r.id, r.pubkey, coord, r.createdAt)) continue;
      out.push(r);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }, [reviewsMap, isDeletedEvent]);

  const reviewReplies = useMemo(() => {
    const out: ReviewReply[] = [];
    for (const rep of repliesMap.values()) {
      const coord = `${NOSTR_KINDS.REVIEW_REPLY}:${rep.pubkey}:${rep.reviewEventId}`;
      if (isDeletedEvent(rep.id, rep.pubkey, coord, rep.createdAt)) continue;
      out.push(rep);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }, [repliesMap, isDeletedEvent]);

  const verifiedOrders = useMemo(() => computeVerifiedOrderSet(receipts), [receipts]);

  // Derived private orders
  const orders = useMemo(() => {
    if (!pubkey) return [];
    return deriveAllOrders(Array.from(orderStepsMap.values()), pubkey);
  }, [orderStepsMap, pubkey]);

  const ordersRef = useRef<DerivedOrder[]>([]);
  ordersRef.current = orders;

  const prefetchDmRelays = useCallback((pubkeys: readonly string[]) => {
    if (!pubkeys || pubkeys.length === 0) return;
    dmRelayClient.prefetch(pubkeys);
  }, []);

  // Warm counterparty NIP-17 DM relays (kind: 10050) for active orders so status notifications send promptly
  useEffect(() => {
    if (!pubkey || !supportsNip44 || orders.length === 0) return;
    const activePeers: string[] = [];
    for (const order of orders) {
      if (
        order.counterpartyPubkey &&
        order.status !== 'completed' &&
        order.status !== 'declined' &&
        order.status !== 'cancelled'
      ) {
        activePeers.push(order.counterpartyPubkey);
      }
    }
    if (activePeers.length > 0) {
      dmRelayClient.prefetch(activePeers);
    }
  }, [orders, pubkey, supportsNip44]);

  // Derived DM threads grouped by peer
  const dmThreads = useMemo<DmThread[]>(() => {
    if (!pubkey) return [];
    const byPeer = new Map<string, DirectMessage[]>();
    for (const msg of dmMap.values()) {
      const list = byPeer.get(msg.peerPubkey);
      if (list) list.push(msg);
      else byPeer.set(msg.peerPubkey, [msg]);
    }
    const threads: DmThread[] = [];
    for (const [peerPubkey, msgs] of byPeer.entries()) {
      msgs.sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
      const lastMessage = msgs[msgs.length - 1];
      const readAt = dmReadCursors[peerPubkey] ?? 0;
      const unreadCount = msgs.filter((m) => !m.outgoing && m.createdAt > readAt).length;
      threads.push({
        peerPubkey,
        messages: msgs,
        lastMessage,
        lastTimestamp: lastMessage.createdAt,
        unreadCount,
      });
    }
    return threads.sort((a, b) => b.lastTimestamp - a.lastTimestamp);
  }, [dmMap, pubkey, dmReadCursors]);

  const unreadDmCount = useMemo(
    () => dmThreads.reduce((sum, t) => sum + t.unreadCount, 0),
    [dmThreads],
  );

  const pendingOrderActionCount = useMemo(() => {
    let count = 0;
    for (const order of orders) {
      const hasPrimary = order.allowedActions.some((a) => PRIMARY_ORDER_ACTIONS.has(a));
      if (hasPrimary) {
        count += 1;
        continue;
      }
      const lastEntry = order.timeline[order.timeline.length - 1];
      const readAt = orderReadCursors[order.orderId] ?? 0;
      if (lastEntry && lastEntry.senderPubkey !== pubkey && order.updatedAt > readAt) {
        count += 1;
      }
    }
    return count;
  }, [orders, orderReadCursors, pubkey]);

  const markDmThreadRead = useCallback(
    (peerPubkey: string) => {
      if (!pubkey) return;
      const norm = normalizePubkey(peerPubkey);
      if (!norm) return;
      const nowSec = Math.floor(Date.now() / 1000) + 1;
      setDmReadCursors((prev) => {
        const next = { ...prev, [norm]: Math.max(prev[norm] ?? 0, nowSec) };
        saveReadMap(dmReadStorageKey(pubkey), next);
        return next;
      });
    },
    [pubkey],
  );

  const markOrderRead = useCallback(
    (orderId: string) => {
      if (!pubkey || !orderId.trim()) return;
      const nowSec = Math.floor(Date.now() / 1000) + 1;
      setOrderReadCursors((prev) => {
        const next = { ...prev, [orderId]: Math.max(prev[orderId] ?? 0, nowSec) };
        saveReadMap(orderReadStorageKey(pubkey), next);
        return next;
      });
    },
    [pubkey],
  );

  // ---------------------------------------------------------------------------
  // Write Actions for Wave 3 UI Workers
  // ---------------------------------------------------------------------------

  const publishStall = useCallback(
    async (input: MerchantStallInput): Promise<MerchantStall> => {
      const template = buildStallTemplate(
        { ...input, protect: Boolean(config.requireNip70) },
        config.scrupleNetwork,
      );
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      const parsed = parseStallEvent(result.event);
      if (!parsed) throw new Error('Published stall event could not be parsed.');
      if (!result.pendingModeration) {
        ingestPublicEvent(result.event);
      } else {
        setMySubmissions((prev) => {
          const entry: MerchantSubmissionDTO = {
            eventId: result.event.id,
            kind: result.event.kind,
            dTag: parsed.stallId,
            createdAt: result.event.created_at,
            moderationStatus: 'pending',
            moderatedAt: null,
            moderationReason: '',
            event: result.event,
            parsedStall: parsed,
          };
          const filtered = prev.filter(
            (s) => !(s.kind === NOSTR_KINDS.MERCHANT_STALL && s.dTag === parsed.stallId),
          );
          return [entry, ...filtered];
        });
        if (isAdmin) void refreshAdminPendingCount();
      }
      if (httpSessionVerifiedForActivePubkey) {
        void refreshMySubmissions();
      }
      return parsed;
    },
    [
      config.requireNip70,
      config.scrupleNetwork,
      ingestPublicEvent,
      httpSessionVerifiedForActivePubkey,
      refreshMySubmissions,
      isAdmin,
      refreshAdminPendingCount,
    ],
  );

  const publishListing = useCallback(
    async (input: MarketplaceListingInput): Promise<PublishListingResult> => {
      const template = buildListingTemplate(
        { ...input, protect: Boolean(config.requireNip70) },
        config.scrupleNetwork,
      );
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      const parsed = parseListingEvent(result.event);
      if (!parsed) throw new Error('Published listing event could not be parsed.');

      if (!result.pendingModeration) {
        ingestPublicEvent(result.event);
      } else {
        // Pending revisions must NOT be optimistically injected into the public catalog;
        // also evict any superseded live version of this addressable slug locally.
        setListingsMap((prev) => {
          if (!prev.has(parsed.addressTag)) return prev;
          const next = new Map(prev);
          next.delete(parsed.addressTag);
          return next;
        });
        // Optimistically track in merchant submissions so /sell reflects PENDING immediately
        setMySubmissions((prev) => {
          const entry: MerchantSubmissionDTO = {
            eventId: result.event.id,
            kind: result.event.kind,
            dTag: parsed.slug,
            createdAt: result.event.created_at,
            moderationStatus: 'pending',
            moderatedAt: null,
            moderationReason: '',
            event: result.event,
            parsedListing: parsed,
          };
          const filtered = prev.filter(
            (s) => !(s.kind === NOSTR_KINDS.LISTING && s.dTag === parsed.slug),
          );
          return [entry, ...filtered];
        });
        if (isAdmin) void refreshAdminPendingCount();
      }

      if (httpSessionVerifiedForActivePubkey) {
        void refreshMySubmissions();
      }

      return {
        event: result.event,
        listing: parsed,
        pendingModeration: result.pendingModeration,
        okMessage: result.okMessage,
      };
    },
    [
      config.requireNip70,
      config.scrupleNetwork,
      ingestPublicEvent,
      httpSessionVerifiedForActivePubkey,
      refreshMySubmissions,
      isAdmin,
      refreshAdminPendingCount,
    ],
  );

  const deleteListing = useCallback(
    async (listing: MarketplaceListing, reason?: string): Promise<void> => {
      const template = buildDeletionTemplate({
        targetIds: [listing.id],
        targetAddresses: [listing.addressTag],
        targetKind: NOSTR_KINDS.LISTING,
        reason: reason ?? 'Listing removed by merchant',
        protect: Boolean(config.requireNip70),
      });
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      ingestPublicEvent(result.event);
      setMySubmissions((prev) =>
        prev.filter(
          (s) =>
            s.eventId !== listing.id &&
            !(s.kind === NOSTR_KINDS.LISTING && s.dTag === listing.slug),
        ),
      );
      if (httpSessionVerifiedForActivePubkey) {
        void refreshMySubmissions();
      }
      if (isAdmin) {
        void refreshAdminPendingCount();
      }
    },
    [
      config.requireNip70,
      ingestPublicEvent,
      httpSessionVerifiedForActivePubkey,
      refreshMySubmissions,
      isAdmin,
      refreshAdminPendingCount,
    ],
  );

  const sendOrderStep = useCallback(
    async (counterpartyPubkey: string, payload: OrderStepPayload): Promise<OrderStepEvent> => {
      if (!signer || !pubkey) {
        throw new Error('Sign in with Nostr before placing or updating an order.');
      }
      if (!supportsNip44) {
        throw new Error('Active signer must support NIP-44 encryption for private orders.');
      }
      const existingOrder =
        ordersRef.current.find((o) => o.orderId === payload.orderId.trim()) ?? null;

      const bundle = await createOrderStepWraps(signer, pubkey, counterpartyPubkey, payload);
      for (const wrap of bundle.wraps) {
        seenWrapIdsRef.current.add(wrap.id);
        await relayRef.current!.publishRawEvent(wrap);
      }
      setOrderStepsMap((prev) => {
        const next = new Map(prev);
        next.set(bundle.step.id, bundle.step);
        return next;
      });

      // Best-effort NIP-17 DM notification to the counterparty's published kind: 10050 DM relays
      // for order status updates (never fails or rolls back the saved marketplace order step).
      const publicOrigin =
        typeof window !== 'undefined' && window.location?.origin ? window.location.origin : null;
      try {
        await dmRelayClient.notifyOrderStatusUpdate({
          signer,
          senderPubkey: pubkey,
          counterpartyPubkey,
          payload: bundle.step.payload,
          order: existingOrder,
          publicOrigin,
          createdAt: bundle.step.createdAt,
        });
      } catch (err) {
        console.warn('NIP-17 order status notification failed:', err);
      }

      return bundle.step;
    },
    [signer, pubkey, supportsNip44],
  );

  const publishOrderReceipt = useCallback(
    async (input: OrderReceiptInput): Promise<OrderReceipt> => {
      const template = buildOrderReceiptTemplate({
        ...input,
        protect: Boolean(config.requireNip70),
      });
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      const parsed = parseOrderReceiptEvent(result.event);
      if (!parsed) throw new Error('Published order receipt could not be parsed.');
      ingestPublicEvent(result.event);
      return parsed;
    },
    [config.requireNip70, ingestPublicEvent],
  );

  const publishReview = useCallback(
    async (input: MarketplaceReviewInput): Promise<MarketplaceReview> => {
      const template = buildReviewTemplate({
        ...input,
        protect: Boolean(config.requireNip70),
      });
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      const parsed = parseReviewEvent(result.event);
      if (!parsed) throw new Error('Published review event could not be parsed.');
      if (!result.pendingModeration) {
        ingestPublicEvent(result.event);
      } else if (isAdmin) {
        void refreshAdminPendingCount();
      }
      return parsed;
    },
    [config.requireNip70, ingestPublicEvent, isAdmin, refreshAdminPendingCount],
  );

  const publishReviewReply = useCallback(
    async (input: ReviewReplyInput): Promise<ReviewReply> => {
      const template = buildReviewReplyTemplate({
        ...input,
        protect: Boolean(config.requireNip70),
      });
      const result = await relayRef.current!.publishEvent(template, {
        requireNip70: Boolean(config.requireNip70),
      });
      const parsed = parseReviewReplyEvent(result.event);
      if (!parsed) throw new Error('Published review reply could not be parsed.');
      if (!result.pendingModeration) {
        ingestPublicEvent(result.event);
      } else if (isAdmin) {
        void refreshAdminPendingCount();
      }
      return parsed;
    },
    [config.requireNip70, ingestPublicEvent, isAdmin, refreshAdminPendingCount],
  );

  const sendDirectMessage = useCallback(
    async (recipientPubkey: string, content: string): Promise<DirectMessage> => {
      if (!signer || !pubkey) {
        throw new Error('Sign in with Nostr before sending private messages.');
      }
      if (!supportsNip44) {
        throw new Error('Active signer must support NIP-44 encryption for direct messages.');
      }
      const bundle = await createDmWraps(signer, pubkey, recipientPubkey, content);
      for (const wrap of bundle.wraps) {
        seenWrapIdsRef.current.add(wrap.id);
        await relayRef.current!.publishRawEvent(wrap);
      }
      setDmMap((prev) => {
        const next = new Map(prev);
        next.set(bundle.message.id, bundle.message);
        return next;
      });
      markDmThreadRead(bundle.message.peerPubkey);
      return bundle.message;
    },
    [signer, pubkey, supportsNip44, markDmThreadRead],
  );

  const searchListingsRemote = useCallback(
    async (
      searchText: string,
      extraFilter?: Partial<NostrFilter>,
    ): Promise<MarketplaceListing[]> => {
      const events = await relayRef.current!.searchListingsRemote(searchText, extraFilter);
      const out: MarketplaceListing[] = [];
      for (const ev of events) {
        ingestPublicEvent(ev);
        const parsed = parseListingEvent(ev);
        if (parsed && !isDeletedEvent(parsed.id, parsed.pubkey, parsed.addressTag, parsed.createdAt)) {
          out.push(parsed);
        }
      }
      return out;
    },
    [ingestPublicEvent, isDeletedEvent],
  );

  // ---------------------------------------------------------------------------
  // Read Selectors & Chain Helpers
  // ---------------------------------------------------------------------------

  const getProfile = useCallback((targetPubkey: string): UserProfile | null => {
    const norm = normalizePubkey(targetPubkey);
    if (!norm) return null;
    const cached = profilePool.getCached(norm);
    if (!profilePool.isFresh(norm)) {
      profilePool.request([norm]);
    }
    return cached;
  }, []);

  const getStall = useCallback(
    (merchantPubkey: string, stallId?: string): MerchantStall | null => {
      const norm = normalizePubkey(merchantPubkey);
      if (!norm) return null;
      if (stallId) {
        const exact = stalls.find(
          (s) => s.pubkey === norm && s.stallId === stallId.trim().toLowerCase(),
        );
        if (exact) return exact;
      }
      return (
        stalls.find((s) => s.pubkey === norm && s.stallId === 'default') ??
        stalls.find((s) => s.pubkey === norm) ??
        null
      );
    },
    [stalls],
  );

  const getListing = useCallback(
    (merchantPubkey: string, slug: string): MarketplaceListing | null => {
      const norm = normalizePubkey(merchantPubkey);
      if (!norm) return null;
      const addr = listingAddressTag(norm, slug);
      return listings.find((l) => l.addressTag === addr) ?? null;
    },
    [listings],
  );

  const getListingByAddress = useCallback(
    (addressTag: string): MarketplaceListing | null => {
      const parsed = parseListingAddressTag(addressTag);
      if (!parsed) return null;
      const canonical = listingAddressTag(parsed.pubkey, parsed.slug);
      return listings.find((l) => l.addressTag === canonical) ?? null;
    },
    [listings],
  );

  const getListingsByMerchant = useCallback(
    (merchantPubkey: string): MarketplaceListing[] => {
      const norm = normalizePubkey(merchantPubkey);
      if (!norm) return [];
      return listings.filter((l) => l.pubkey === norm);
    },
    [listings],
  );

  const getListingReviews = useCallback(
    (listingAddress: string): MarketplaceReview[] => {
      const parsed = parseListingAddressTag(listingAddress);
      if (!parsed) return [];
      const canonical = listingAddressTag(parsed.pubkey, parsed.slug);
      return reviews.filter((r) => r.listingAddress === canonical && r.pubkey !== parsed.pubkey);
    },
    [reviews],
  );

  const getMerchantReviews = useCallback(
    (merchantPubkey: string): MarketplaceReview[] => {
      const norm = normalizePubkey(merchantPubkey);
      if (!norm) return [];
      return reviews.filter((r) => r.merchantPubkey === norm && r.pubkey !== norm);
    },
    [reviews],
  );

  const getReviewReplies = useCallback(
    (reviewEventId: string): ReviewReply[] => {
      const cleanId = reviewEventId.trim().toLowerCase();
      return reviewReplies.filter((rep) => rep.reviewEventId === cleanId);
    },
    [reviewReplies],
  );

  const getMerchantReputation = useCallback(
    (merchantPubkey: string): ReputationSummary =>
      computeMerchantReputation(merchantPubkey, reviews, verifiedOrders),
    [reviews, verifiedOrders],
  );

  const getListingReputation = useCallback(
    (listingAddress: string): ReputationSummary =>
      computeListingReputation(listingAddress, reviews, verifiedOrders),
    [reviews, verifiedOrders],
  );

  const isOrderVerified = useCallback(
    (orderId: string, listingAddress?: string): boolean => {
      const record = verifiedOrders.get(orderId.trim());
      if (!record) return false;
      if (listingAddress) {
        const parsed = parseListingAddressTag(listingAddress);
        if (!parsed) return false;
        return record.listingAddress === listingAddressTag(parsed.pubkey, parsed.slug);
      }
      return true;
    },
    [verifiedOrders],
  );

  const hasPublishedReceipt = useCallback(
    (orderId: string, actorPubkey?: string): boolean => {
      const pk = normalizePubkey(actorPubkey ?? pubkey ?? '');
      if (!pk) return false;
      return receiptsMap.has(`${pk}:${orderId.trim()}`);
    },
    [receiptsMap, pubkey],
  );

  const verifyChainTx = useCallback(
    (txid: string): Promise<ChainTxVerificationResponse> => fetchChainTx(txid),
    [],
  );

  const checkChainAddress = useCallback(
    (address: string): Promise<ChainAddressCheckResponse> => fetchChainAddress(address),
    [],
  );

  const reconnectRelay = useCallback(() => {
    relayRef.current?.disconnect(false);
    relayRef.current?.connect();
  }, []);

  const value: MarketplaceContextValue = {
    config,
    configLoaded,
    moderationPolicy,
    relayState,
    publicLoaded,
    privateLoaded,
    listings,
    stalls,
    receipts,
    reviews,
    reviewReplies,
    verifiedOrders,
    orders,
    dmThreads,
    unreadDmCount,
    pendingOrderActionCount,
    mySubmissions,
    mySubmissionsLoading,
    mySubmissionsError,
    refreshMySubmissions,
    adminPendingCount,
    refreshAdminPendingCount,
    syncModerationPolicy,
    markDmThreadRead,
    markOrderRead,
    publishStall,
    publishListing,
    deleteListing,
    sendOrderStep,
    prefetchDmRelays,
    publishOrderReceipt,
    publishReview,
    publishReviewReply,
    sendDirectMessage,
    searchListingsRemote,
    getProfile,
    getStall,
    getListing,
    getListingByAddress,
    getListingsByMerchant,
    getListingReviews,
    getMerchantReviews,
    getReviewReplies,
    getMerchantReputation,
    getListingReputation,
    isOrderVerified,
    hasPublishedReceipt,
    verifyChainTx,
    checkChainAddress,
    reconnectRelay,
  };

  return (
    <MarketplaceContext.Provider value={value}>{children}</MarketplaceContext.Provider>
  );
};

export function useMarketplace(): MarketplaceContextValue {
  const ctx = useContext(MarketplaceContext);
  if (!ctx) {
    throw new Error('useMarketplace must be used inside <MarketplaceProvider>.');
  }
  return ctx;
}
