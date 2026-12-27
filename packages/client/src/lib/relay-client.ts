import {
  buildAuthTemplate,
  NOSTR_KINDS,
  normalizePubkey,
  normalizeRelayUrl,
  PENDING_REVIEW_OK_PREFIX,
  PUBLIC_MARKETPLACE_KINDS,
  type NostrEvent,
  type NostrFilter,
  type UnsignedEventTemplate,
} from '@scruple-marketplace/shared';
import { signMarketplaceEvent, type NostrSigner } from './signer';

export type RelayConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'authenticating'
  | 'authenticated'
  | 'error';

export interface RelayStateSnapshot {
  state: RelayConnectionState;
  relayUrl: string;
  authenticated: boolean;
  lastError: string | null;
  lastNotice: string | null;
}

export interface SubscriptionHandlers {
  onEvent: (event: NostrEvent) => void;
  onEose?: () => void;
  onClosed?: (reason: string) => void;
}

export interface SubscribeOptions {
  /** When true, subscription waits until NIP-42 AUTH succeeds and re-subscribes after AUTH. */
  requiresAuth?: boolean;
}

interface ActiveSubscription {
  subId: string;
  filters: NostrFilter[];
  handlers: SubscriptionHandlers;
  requiresAuth: boolean;
  sent: boolean;
}

interface PendingOk {
  resolve: (result: { ok: boolean; message: string }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface RelayPublishResult {
  event: NostrEvent;
  okMessage: string;
  pendingModeration: boolean;
}

export class RelayPublishError extends Error {
  readonly authRequired: boolean;
  readonly restricted: boolean;
  readonly rateLimited: boolean;
  readonly rawMessage: string;

  constructor(message: string) {
    super(message);
    this.name = 'RelayPublishError';
    this.rawMessage = message;
    this.authRequired = message.startsWith('auth-required:');
    this.restricted = message.startsWith('restricted:') || message.startsWith('blocked:');
    this.rateLimited = message.startsWith('rate-limited:');
  }
}

export function resolveSocketConnectUrl(configuredRelayUrl: string): string {
  const trimmed = configuredRelayUrl.trim();
  if (typeof window === 'undefined') {
    return trimmed || 'ws://127.0.0.1:3001/ws';
  }
  const sameOriginWs = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
  if (!trimmed) return sameOriginWs;
  if (trimmed.startsWith('/')) {
    return `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}${trimmed}`;
  }
  try {
    const parsed = new URL(trimmed);
    const isLocal =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1';
    if (window.location.protocol === 'https:' && parsed.protocol === 'ws:' && !isLocal) {
      return sameOriginWs;
    }
    return trimmed;
  } catch {
    return sameOriginWs;
  }
}

/**
 * Marketplace Nostr WebSocket Relay Client:
 * - Connects immediately for zero-paywall public catalog browsing (kinds 0, 5, 30017, 30402–30405).
 * - Automatically completes NIP-42 AUTH whenever a signer is attached and re-subscribes
 *   private `kind: 1059` subscriptions cleanly upon AUTH completion.
 * - Supports NIP-50 remote FTS5 listing searches and exponential backoff reconnection.
 */
export class MarketplaceRelayClient {
  private configuredRelayUrl: string;
  private socketUrl: string;
  private authRelayUrl: string;
  private signer: NostrSigner | null = null;
  private ws: WebSocket | null = null;
  private challenge: string | null = null;
  private authPromise: Promise<boolean> | null = null;
  private manuallyClosed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private searchCounter = 0;

  private state: RelayConnectionState = 'disconnected';
  private lastError: string | null = null;
  private lastNotice: string | null = null;

  private readonly stateListeners = new Set<(snapshot: RelayStateSnapshot) => void>();
  private readonly subscriptions = new Map<string, ActiveSubscription>();
  private readonly pendingOks = new Map<string, PendingOk>();

  constructor(relayUrl: string) {
    this.configuredRelayUrl = relayUrl;
    this.socketUrl = resolveSocketConnectUrl(relayUrl);
    this.authRelayUrl = normalizeRelayUrl(relayUrl) ?? normalizeRelayUrl(this.socketUrl) ?? relayUrl;
  }

  getSnapshot(): RelayStateSnapshot {
    return {
      state: this.state,
      relayUrl: this.authRelayUrl,
      authenticated: this.state === 'authenticated',
      lastError: this.lastError,
      lastNotice: this.lastNotice,
    };
  }

  onStateChange(listener: (snapshot: RelayStateSnapshot) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private emitState(): void {
    const snap = this.getSnapshot();
    for (const listener of this.stateListeners) {
      listener(snap);
    }
  }

  private setState(next: RelayConnectionState, extra?: { lastError?: string | null }): void {
    this.state = next;
    if (extra && 'lastError' in extra) {
      this.lastError = extra.lastError ?? null;
    } else if (next === 'connected' || next === 'authenticated' || next === 'authenticating') {
      this.lastError = null;
    }
    this.emitState();
  }

  setRelayUrl(relayUrl: string): void {
    const nextSocket = resolveSocketConnectUrl(relayUrl);
    const nextAuth = normalizeRelayUrl(relayUrl) ?? normalizeRelayUrl(nextSocket) ?? relayUrl;
    if (nextAuth === this.authRelayUrl && nextSocket === this.socketUrl) {
      return;
    }
    this.configuredRelayUrl = relayUrl;
    this.socketUrl = nextSocket;
    this.authRelayUrl = nextAuth;
    if (this.ws || !this.manuallyClosed) {
      this.disconnect(false);
      this.connect();
    } else {
      this.emitState();
    }
  }

  setSigner(signer: NostrSigner | null): void {
    if (this.signer === signer) return;
    const prevSigner = this.signer;
    this.signer = signer;

    // Case 1: Signing in for the first time while socket is already open and has a challenge
    if (!prevSigner && signer && this.ws?.readyState === WebSocket.OPEN && this.challenge) {
      void this.performNip42Auth(this.challenge);
      return;
    }

    // Case 2: Switching signers, signing out, or no challenge cached yet -> reconnect cleanly
    // so relay connection's authedPubkeys state is guaranteed fresh.
    if (this.ws || !this.manuallyClosed) {
      this.disconnect(false);
      this.connect();
    }
  }

  connect(): void {
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.manuallyClosed = false;
    this.clearReconnectTimer();
    this.setState('connecting');

    let socket: WebSocket;
    try {
      socket = new WebSocket(this.socketUrl);
    } catch (err) {
      this.setState('error', {
        lastError: err instanceof Error ? err.message : 'Failed to open WebSocket connection.',
      });
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.reconnectAttempts = 0;
      this.setState('connected');

      // Immediately open public subscriptions without waiting for sign-in!
      this.flushSubscriptions(false);
    };

    socket.onmessage = (ev) => {
      if (this.ws !== socket) return;
      this.handleRawMessage(typeof ev.data === 'string' ? ev.data : '');
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      this.lastError = `Unable to connect to relay at ${this.socketUrl}`;
      this.emitState();
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.challenge = null;
      this.authPromise = null;
      this.rejectAllPending('Relay WebSocket disconnected.');
      for (const sub of this.subscriptions.values()) {
        sub.sent = false;
      }

      if (this.manuallyClosed) {
        this.setState('disconnected');
        return;
      }

      this.setState('connecting', {
        lastError: this.lastError ?? 'Relay connection closed; reconnecting…',
      });
      this.scheduleReconnect();
    };
  }

  disconnect(manual = true): void {
    this.manuallyClosed = manual;
    this.clearReconnectTimer();
    this.challenge = null;
    this.authPromise = null;
    this.rejectAllPending('Disconnected from relay.');

    for (const sub of this.subscriptions.values()) {
      sub.sent = false;
    }

    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, 'client disconnect');
      } catch {
        // ignore
      }
    }

    if (manual) {
      this.setState('disconnected', { lastError: null });
    }
  }

  subscribe(
    subId: string,
    filters: NostrFilter[],
    handlers: SubscriptionHandlers,
    options?: SubscribeOptions,
  ): () => void {
    const existing = this.subscriptions.get(subId);
    if (existing && existing.sent) {
      this.sendClose(subId);
    }

    const requiresAuth = Boolean(options?.requiresAuth);
    const sub: ActiveSubscription = {
      subId,
      filters,
      handlers,
      requiresAuth,
      sent: false,
    };
    this.subscriptions.set(subId, sub);

    if (this.ws?.readyState === WebSocket.OPEN) {
      if (!requiresAuth || this.state === 'authenticated') {
        this.sendReq(sub);
      }
    }

    return () => {
      const current = this.subscriptions.get(subId);
      if (current === sub) {
        this.subscriptions.delete(subId);
        if (current.sent) {
          this.sendClose(subId);
        }
      }
    };
  }

  /** Subscribe to all public marketplace kinds immediately (zero paywall / no auth needed). */
  subscribePublic(handlers: SubscriptionHandlers, subId = 'mkt-public'): () => void {
    return this.subscribe(
      subId,
      [{ kinds: [...PUBLIC_MARKETPLACE_KINDS] }],
      handlers,
      { requiresAuth: false },
    );
  }

  /**
   * Subscribe to private NIP-59 gift wraps (`kind: 1059`) addressed to `myPubkey`.
   * Automatically activates once NIP-42 AUTH succeeds and re-subscribes on reconnect.
   */
  subscribePrivate(
    myPubkey: string,
    handlers: SubscriptionHandlers,
    subId = 'mkt-private',
  ): () => void {
    const norm = normalizePubkey(myPubkey);
    if (!norm) {
      return () => {};
    }
    return this.subscribe(
      subId,
      [{ kinds: [NOSTR_KINDS.GIFT_WRAP], '#p': [norm] }],
      handlers,
      { requiresAuth: true },
    );
  }

  /** Run a one-shot NIP-50 full-text listing search on the relay (`events_fts`). */
  searchListingsRemote(
    searchText: string,
    extraFilter?: Partial<NostrFilter>,
    timeoutMs = 5_000,
  ): Promise<NostrEvent[]> {
    const trimmed = searchText.trim();
    if (!trimmed) return Promise.resolve([]);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve([]);
    }

    return new Promise<NostrEvent[]>((resolve) => {
      this.searchCounter += 1;
      const subId = `mkt-search-${this.searchCounter}`;
      const results = new Map<string, NostrEvent>();
      let settled = false;
      let unsubscribe: (() => void) | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe?.();
        resolve(Array.from(results.values()));
      };

      const timer = setTimeout(finish, timeoutMs);

      const filter: NostrFilter = {
        ...extraFilter,
        kinds: [NOSTR_KINDS.LISTING],
        search: trimmed,
        limit: extraFilter?.limit ?? 100,
      };

      unsubscribe = this.subscribe(
        subId,
        [filter],
        {
          onEvent: (ev) => {
            results.set(ev.id, ev);
          },
          onEose: finish,
          onClosed: finish,
        },
        { requiresAuth: false },
      );
    });
  }

  /** Ensure the active signer has completed NIP-42 AUTH on the open WebSocket. */
  async ensureAuthenticated(): Promise<void> {
    if (!this.signer) {
      throw new RelayPublishError('auth-required: Sign in with Nostr before publishing.');
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new RelayPublishError('Relay is not connected.');
    }
    if (this.state === 'authenticated') {
      return;
    }
    if (this.authPromise) {
      const ok = await this.authPromise;
      if (!ok) {
        throw new RelayPublishError(
          this.lastError || 'auth-required: NIP-42 authentication failed.',
        );
      }
      return;
    }
    if (this.challenge) {
      const ok = await this.performNip42Auth(this.challenge);
      if (!ok) {
        throw new RelayPublishError(
          this.lastError || 'auth-required: NIP-42 authentication failed.',
        );
      }
      return;
    }
    throw new RelayPublishError('auth-required: Waiting for NIP-42 challenge from relay.');
  }

  /** Sign an event template with the active signer, ensure NIP-42 AUTH, publish, and wait for OK. */
  async publishEvent(
    template: UnsignedEventTemplate,
    options?: { requireNip70?: boolean; timeoutMs?: number },
  ): Promise<RelayPublishResult> {
    await this.ensureAuthenticated();
    const signed = await signMarketplaceEvent(
      this.signer!,
      template,
      Boolean(options?.requireNip70),
    );
    return this.publishRawEvent(signed, options?.timeoutMs);
  }

  /** Publish an already-signed event (e.g. ephemeral `kind: 1059` gift wrap) and wait for OK. */
  async publishRawEvent(
    signedEvent: NostrEvent,
    timeoutMs = 45_000,
  ): Promise<RelayPublishResult> {
    await this.ensureAuthenticated();

    const okPromise = this.waitForOk(signedEvent.id, timeoutMs);
    this.sendFrame(['EVENT', signedEvent]);
    const result = await okPromise;

    if (!result.ok) {
      throw new RelayPublishError(result.message || 'Relay rejected event.');
    }
    const okMessage = result.message ?? '';
    return {
      event: signedEvent,
      okMessage,
      pendingModeration: okMessage.startsWith(PENDING_REVIEW_OK_PREFIX),
    };
  }

  private flushSubscriptions(includeAuthOnly: boolean): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (const sub of this.subscriptions.values()) {
      if (sub.sent) continue;
      if (sub.requiresAuth && !includeAuthOnly) continue;
      this.sendReq(sub);
    }
  }

  private handleRawMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || parsed.length < 2 || typeof parsed[0] !== 'string') {
      return;
    }

    const [verb] = parsed;

    if (verb === 'AUTH' && typeof parsed[1] === 'string') {
      this.challenge = parsed[1];
      if (this.signer && this.state !== 'authenticated') {
        void this.performNip42Auth(parsed[1]);
      }
      return;
    }

    if (verb === 'OK' && typeof parsed[1] === 'string' && typeof parsed[2] === 'boolean') {
      const eventId = parsed[1];
      const ok = parsed[2];
      const message = typeof parsed[3] === 'string' ? parsed[3] : '';
      const pending = this.pendingOks.get(eventId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingOks.delete(eventId);
        pending.resolve({ ok, message });
      }
      return;
    }

    if (
      verb === 'EVENT' &&
      typeof parsed[1] === 'string' &&
      parsed[2] &&
      typeof parsed[2] === 'object'
    ) {
      const subId = parsed[1];
      const event = parsed[2] as NostrEvent;
      const sub = this.subscriptions.get(subId);
      if (sub) {
        sub.handlers.onEvent(event);
      }
      return;
    }

    if (verb === 'EOSE' && typeof parsed[1] === 'string') {
      const sub = this.subscriptions.get(parsed[1]);
      sub?.handlers.onEose?.();
      return;
    }

    if (verb === 'CLOSED' && typeof parsed[1] === 'string') {
      const subId = parsed[1];
      const reason = typeof parsed[2] === 'string' ? parsed[2] : '';
      const sub = this.subscriptions.get(subId);
      if (sub) {
        sub.sent = false;
        sub.handlers.onClosed?.(reason);
      }
      if (reason.startsWith('auth-required:') && this.signer && this.challenge && !this.authPromise) {
        void this.performNip42Auth(this.challenge);
      }
      return;
    }

    if (verb === 'NOTICE' && typeof parsed[1] === 'string') {
      this.lastNotice = parsed[1];
      this.emitState();
    }
  }

  private performNip42Auth(challenge: string): Promise<boolean> {
    if (!this.signer || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve(false);
    }
    if (this.authPromise) {
      return this.authPromise;
    }

    const activeSigner = this.signer;
    const activeSocket = this.ws;

    const run = async (): Promise<boolean> => {
      this.setState('authenticating');
      try {
        const template = buildAuthTemplate(this.authRelayUrl, challenge);
        const signed = await activeSigner.signEvent(template);

        if (this.ws !== activeSocket || activeSocket.readyState !== WebSocket.OPEN) {
          return false;
        }

        const okPromise = this.waitForOk(signed.id, 30_000);
        this.sendFrame(['AUTH', signed]);
        const result = await okPromise;

        if (!result.ok) {
          this.setState('connected', {
            lastError: `NIP-42 authentication rejected: ${result.message || 'unknown error'}`,
          });
          return false;
        }

        this.setState('authenticated');
        // Activate all private kind:1059 subscriptions (and any unsent public ones)
        for (const sub of this.subscriptions.values()) {
          if (sub.requiresAuth) {
            sub.sent = false;
          }
        }
        this.flushSubscriptions(true);
        return true;
      } catch (err) {
        this.setState('connected', {
          lastError:
            err instanceof Error
              ? `NIP-42 authentication failed: ${err.message}`
              : 'NIP-42 authentication failed.',
        });
        return false;
      } finally {
        this.authPromise = null;
      }
    };

    this.authPromise = run();
    return this.authPromise;
  }

  private sendReq(sub: ActiveSubscription): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    sub.sent = true;
    this.sendFrame(['REQ', sub.subId, ...sub.filters]);
  }

  private sendClose(subId: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.sendFrame(['CLOSE', subId]);
  }

  private sendFrame(frame: unknown[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(frame));
  }

  private waitForOk(
    eventId: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; message: string }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingOks.delete(eventId);
        reject(new Error('Timed out waiting for relay OK response.'));
      }, timeoutMs);

      this.pendingOks.set(eventId, { resolve, reject, timer });
    });
  }

  private rejectAllPending(reason: string): void {
    for (const [id, pending] of this.pendingOks.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pendingOks.delete(id);
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    if (this.manuallyClosed) return;
    const delay = Math.min(15_000, 1000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
