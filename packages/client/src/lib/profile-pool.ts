import { SimplePool } from 'nostr-tools';
import {
  DEFAULT_PROFILE_RELAYS,
  NOSTR_KINDS,
  normalizePubkey,
  pubkeyToNpub,
  truncateNpub,
  type NostrEvent,
  type UserProfile,
} from '@scruple-marketplace/shared';

const CACHE_STORAGE_KEY = 'scruple-marketplace:profiles:v1';
const HIT_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
const BATCH_DEBOUNCE_MS = 100;
const QUERY_TIMEOUT_MS = 4000;
const STORAGE_PERSIST_DEBOUNCE_MS = 500;

interface CachedProfileEntry {
  profile: UserProfile | null;
  fetchedAt: number;
}

export interface AvatarMonogramModel {
  bg: string;
  ring: string;
  fg: string;
  initials: string;
  patternSeed: number;
}

const ARCHIVAL_PALETTE: ReadonlyArray<{ bg: string; ring: string; fg: string }> = [
  { bg: '#78a47b', ring: '#59613f', fg: '#faf7ef' },
  { bg: '#a83a1e', ring: '#7d2a15', fg: '#faf7ef' },
  { bg: '#4a5434', ring: '#1e2a21', fg: '#faf7ef' },
  { bg: '#7d5e19', ring: '#5c5647', fg: '#faf7ef' },
  { bg: '#1e2a21', ring: '#78a47b', fg: '#f3efe4' },
  { bg: '#2b271e', ring: '#a8863a', fg: '#f3efe4' },
];

function profilesEqual(
  a: UserProfile | null | undefined,
  b: UserProfile | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pubkey === b.pubkey &&
    a.npub === b.npub &&
    a.name === b.name &&
    a.displayName === b.displayName &&
    a.picture === b.picture &&
    a.banner === b.banner &&
    a.nip05 === b.nip05 &&
    a.about === b.about &&
    a.website === b.website &&
    a.lud16 === b.lud16 &&
    a.updatedAt === b.updatedAt
  );
}

export function isSafeMediaOrHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^\/media\/[a-zA-Z0-9._/-]+$/.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function generateAvatarModel(pubkey: string, displayName?: string): AvatarMonogramModel {
  const clean = normalizePubkey(pubkey) ?? pubkey;
  let hash = 0;
  for (let i = 0; i < clean.length; i += 1) {
    hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  }
  const swatch = ARCHIVAL_PALETTE[hash % ARCHIVAL_PALETTE.length];

  let initials = '℈';
  if (displayName && displayName.trim().length > 0 && !displayName.startsWith('npub1')) {
    const words = displayName
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0);
    if (words.length >= 2) {
      initials = `${words[0][0]}${words[1][0]}`.toUpperCase();
    } else if (words.length === 1) {
      initials = words[0].slice(0, 2).toUpperCase();
    }
  } else if (clean.length >= 2) {
    initials = clean.slice(0, 2).toUpperCase();
  }

  return {
    bg: swatch.bg,
    ring: swatch.ring,
    fg: swatch.fg,
    initials,
    patternSeed: hash,
  };
}

export function getDisplayName(pubkey: string, profile?: UserProfile | null): string {
  const dn = profile?.displayName?.trim();
  if (dn) return dn;
  const n = profile?.name?.trim();
  if (n) return n;
  return truncateNpub(pubkey, 10, 6);
}

export function parseKind0Profile(event: NostrEvent): UserProfile | null {
  if (!event || event.kind !== NOSTR_KINDS.METADATA) return null;
  const pubkey = normalizePubkey(event.pubkey);
  if (!pubkey) return null;

  let meta: Record<string, unknown>;
  try {
    const parsed = JSON.parse(event.content);
    if (!parsed || typeof parsed !== 'object') return null;
    meta = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const pickStr = (key: string): string | undefined => {
    const val = meta[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
  };

  const pictureRaw = pickStr('picture');
  const bannerRaw = pickStr('banner');
  const websiteRaw = pickStr('website');

  return {
    pubkey,
    npub: pubkeyToNpub(pubkey),
    name: pickStr('name'),
    displayName: pickStr('display_name') ?? pickStr('displayName'),
    picture: pictureRaw && isSafeMediaOrHttpUrl(pictureRaw) ? pictureRaw : undefined,
    banner: bannerRaw && isSafeMediaOrHttpUrl(bannerRaw) ? bannerRaw : undefined,
    nip05: pickStr('nip05'),
    about: pickStr('about'),
    website: websiteRaw && /^https?:\/\//i.test(websiteRaw) ? websiteRaw : undefined,
    lud16: pickStr('lud16'),
    updatedAt: event.created_at,
  };
}

export type ProfileFetcher = (relays: string[], pubkeys: string[]) => Promise<NostrEvent[]>;

export class ProfilePool {
  private relays: string[];
  private readonly cache = new Map<string, CachedProfileEntry>();
  private readonly inflight = new Set<string>();
  private readonly pendingQueue = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly pubkeyListeners = new Map<string, Set<() => void>>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPersistedAt = 0;
  private pool: SimplePool | null = null;
  private readonly customFetcher?: ProfileFetcher;
  private readonly storageKey: string;

  constructor(options?: {
    relays?: readonly string[];
    fetcher?: ProfileFetcher;
    storageKey?: string;
  }) {
    this.relays = [...(options?.relays ?? DEFAULT_PROFILE_RELAYS)];
    this.customFetcher = options?.fetcher;
    this.storageKey = options?.storageKey ?? CACHE_STORAGE_KEY;
    this.hydrateFromStorage();
  }

  setRelays(relays: readonly string[]): void {
    const valid = relays.filter((r) => typeof r === 'string' && /^wss?:\/\//i.test(r.trim()));
    if (valid.length > 0) {
      this.relays = valid;
    }
  }

  getRelays(): string[] {
    return [...this.relays];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribePubkey(pubkeyInput: string, listener: () => void): () => void {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return () => {};
    let set = this.pubkeyListeners.get(pubkey);
    if (!set) {
      set = new Set();
      this.pubkeyListeners.set(pubkey, set);
    }
    set.add(listener);
    return () => {
      const current = this.pubkeyListeners.get(pubkey);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.pubkeyListeners.delete(pubkey);
      }
    };
  }

  private notify(changedPubkeys?: Iterable<string>): void {
    if (changedPubkeys) {
      const notified = new Set<() => void>();
      for (const pk of changedPubkeys) {
        const set = this.pubkeyListeners.get(pk);
        if (!set) continue;
        for (const listener of Array.from(set)) {
          if (!notified.has(listener)) {
            notified.add(listener);
            listener();
          }
        }
      }
    } else {
      for (const set of Array.from(this.pubkeyListeners.values())) {
        for (const listener of Array.from(set)) {
          listener();
        }
      }
    }
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  getCached(pubkeyInput: string): UserProfile | null {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return null;
    const entry = this.cache.get(pubkey);
    return entry?.profile ?? null;
  }

  isFresh(pubkeyInput: string, nowMs = Date.now()): boolean {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return false;
    const entry = this.cache.get(pubkey);
    if (!entry) return false;
    const ttl = entry.profile ? HIT_TTL_MS : MISS_TTL_MS;
    return nowMs - entry.fetchedAt <= ttl;
  }

  /** Directly ingest a `kind: 0` profile (e.g. from our local marketplace relay). */
  setProfile(profile: UserProfile, nowMs = Date.now()): void {
    const pubkey = normalizePubkey(profile.pubkey) ?? profile.pubkey;
    const normalized = pubkey === profile.pubkey ? profile : { ...profile, pubkey };
    this.pendingQueue.delete(pubkey);
    const existing = this.cache.get(pubkey);
    if (existing?.profile && existing.profile.updatedAt > normalized.updatedAt) {
      return;
    }
    const changed = !profilesEqual(existing?.profile ?? null, normalized);
    this.cache.set(pubkey, { profile: normalized, fetchedAt: nowMs });
    this.schedulePersist();
    if (changed) {
      this.notify([pubkey]);
    }
  }

  /**
   * Mark a freshly generated local pubkey as having no published `kind: 0` yet
   * so we do not leak brand-new session keys to third-party profile relays.
   */
  markUnpublished(pubkeyInput: string, nowMs = Date.now()): void {
    const pubkey = normalizePubkey(pubkeyInput);
    if (!pubkey) return;
    this.pendingQueue.delete(pubkey);
    if (this.cache.get(pubkey)?.profile) return;
    this.cache.set(pubkey, { profile: null, fetchedAt: nowMs });
  }

  ingestKind0Event(event: NostrEvent): UserProfile | null {
    const parsed = parseKind0Profile(event);
    if (parsed) {
      this.setProfile(parsed);
    }
    return parsed;
  }

  request(pubkeys: Iterable<string>): void {
    let added = false;
    const now = Date.now();
    for (const raw of pubkeys) {
      const pk = normalizePubkey(raw);
      if (!pk) continue;
      if (this.isFresh(pk, now) || this.inflight.has(pk) || this.pendingQueue.has(pk)) {
        continue;
      }
      this.pendingQueue.add(pk);
      added = true;
    }

    if (added && this.batchTimer === null) {
      this.batchTimer = setTimeout(() => {
        this.batchTimer = null;
        void this.flushBatch();
      }, BATCH_DEBOUNCE_MS);
    }
  }

  async flushBatch(): Promise<void> {
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.pendingQueue.size === 0 || this.relays.length === 0) return;

    const nowBefore = Date.now();
    const batch = Array.from(this.pendingQueue).filter(
      (pk) => !this.isFresh(pk, nowBefore) && !this.inflight.has(pk),
    );
    this.pendingQueue.clear();
    if (batch.length === 0) return;
    for (const pk of batch) {
      this.inflight.add(pk);
    }

    try {
      const events = await this.fetchKind0Events(batch);
      const newestByPubkey = new Map<string, NostrEvent>();

      for (const ev of events) {
        if (ev.kind !== NOSTR_KINDS.METADATA) continue;
        const pk = normalizePubkey(ev.pubkey);
        if (!pk) continue;
        const prev = newestByPubkey.get(pk);
        if (!prev || ev.created_at > prev.created_at) {
          newestByPubkey.set(pk, ev);
        }
      }

      const now = Date.now();
      const changedPubkeys: string[] = [];
      for (const pk of batch) {
        const ev = newestByPubkey.get(pk);
        const parsed = ev ? parseKind0Profile(ev) : null;
        const existing = this.cache.get(pk);
        const prevProfile = existing?.profile ?? null;
        const nextProfile =
          parsed && (!prevProfile || parsed.updatedAt >= prevProfile.updatedAt)
            ? parsed
            : prevProfile;
        this.cache.set(pk, { profile: nextProfile, fetchedAt: now });
        if (!profilesEqual(prevProfile, nextProfile)) {
          changedPubkeys.push(pk);
        }
      }

      this.schedulePersist();
      if (changedPubkeys.length > 0) {
        this.notify(changedPubkeys);
      }
    } catch {
      const now = Date.now();
      for (const pk of batch) {
        const existing = this.cache.get(pk);
        this.cache.set(pk, { profile: existing?.profile ?? null, fetchedAt: now });
      }
    } finally {
      for (const pk of batch) {
        this.inflight.delete(pk);
      }
    }
  }

  private async fetchKind0Events(pubkeys: string[]): Promise<NostrEvent[]> {
    if (this.customFetcher) {
      return this.customFetcher(this.relays, pubkeys);
    }
    if (!this.pool) {
      this.pool = new SimplePool();
    }

    const timeoutPromise = new Promise<NostrEvent[]>((resolve) => {
      setTimeout(() => resolve([]), QUERY_TIMEOUT_MS + 500);
    });
    const queryPromise = this.pool
      .querySync(
        this.relays,
        { kinds: [NOSTR_KINDS.METADATA], authors: pubkeys },
        { maxWait: QUERY_TIMEOUT_MS },
      )
      .then((evs) => evs as NostrEvent[])
      .catch(() => [] as NostrEvent[]);

    return Promise.race([queryPromise, timeoutPromise]);
  }

  private hydrateFromStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, CachedProfileEntry>;
      if (!parsed || typeof parsed !== 'object') return;
      const now = Date.now();
      for (const [pk, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry.fetchedAt !== 'number') continue;
        const ttl = entry.profile ? HIT_TTL_MS : MISS_TTL_MS;
        if (now - entry.fetchedAt <= ttl * 2) {
          this.cache.set(pk, entry);
        }
      }
    } catch {
      // Ignore corrupted localStorage cache
    }
  }

  private schedulePersist(): void {
    if (typeof window === 'undefined') return;
    const now = Date.now();
    if (
      this.persistTimer === null &&
      (this.lastPersistedAt === 0 || now - this.lastPersistedAt >= STORAGE_PERSIST_DEBOUNCE_MS)
    ) {
      this.persistToStorage();
      return;
    }
    if (this.persistTimer !== null) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistToStorage();
    }, STORAGE_PERSIST_DEBOUNCE_MS);
  }

  private persistToStorage(): void {
    if (typeof window === 'undefined') return;
    this.lastPersistedAt = Date.now();
    try {
      const obj: Record<string, CachedProfileEntry> = {};
      let count = 0;
      for (const [pk, entry] of this.cache.entries()) {
        if (count >= 400) break;
        obj[pk] = entry;
        count += 1;
      }
      window.localStorage.setItem(this.storageKey, JSON.stringify(obj));
    } catch {
      // Ignore storage quota errors
    }
  }

  clearCache(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.cache.clear();
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(this.storageKey);
      } catch {
        // Ignore
      }
    }
    this.notify();
  }
}

export const profilePool = new ProfilePool();
