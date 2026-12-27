import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip19,
  SimplePool,
} from 'nostr-tools';
import * as nip44 from 'nostr-tools/nip44';
import { BunkerSigner, parseBunkerInput, type BunkerPointer } from 'nostr-tools/nip46';
import {
  ensureProtectedTag,
  hasProtectedTag,
  normalizePubkey,
  pubkeyToNpub,
  type NostrEvent,
  type UnsignedEventTemplate,
} from '@scruple-marketplace/shared';

export type SignerMode = 'nip07' | 'bunker' | 'local';

export interface NostrSigner {
  readonly mode: SignerMode;
  readonly supportsNip44: boolean;
  getPublicKey(): Promise<string>;
  signEvent(template: UnsignedEventTemplate): Promise<NostrEvent>;
  nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string>;
  nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string>;
  exportSecretNsec?(): string | null;
  disconnect(): Promise<void>;
}

export interface WindowNostrNip44 {
  encrypt(pubkey: string, plaintext: string): Promise<string>;
  decrypt(pubkey: string, ciphertext: string): Promise<string>;
}

export interface WindowNostr {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEventTemplate): Promise<NostrEvent>;
  nip44?: WindowNostrNip44;
}

declare global {
  interface Window {
    nostr?: WindowNostr;
  }
}

export interface PersistedSignerSession {
  mode: SignerMode;
  bunkerUri?: string;
  clientSecretKeyHex?: string;
  localSecretKeyHex?: string;
  remember?: boolean;
}

const STORAGE_KEY = 'scruple-marketplace:signer:v1';

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function parseSecretKeyInput(input: string): Uint8Array | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return hexToBytes(trimmed);
  }
  if (trimmed.toLowerCase().startsWith('nsec1')) {
    try {
      const decoded = nip19.decode(trimmed);
      if (decoded.type === 'nsec' && decoded.data instanceof Uint8Array && decoded.data.length === 32) {
        return new Uint8Array(decoded.data);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function isNip07Available(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.nostr === 'object' &&
    window.nostr !== null &&
    typeof window.nostr.getPublicKey === 'function' &&
    typeof window.nostr.signEvent === 'function'
  );
}

export function validateBunkerUriFormat(
  input: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a bunker:// connection URI or NIP-05 bunker address.' };
  }
  if (trimmed.toLowerCase().startsWith('bunker://')) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname || parsed.pathname.replace(/^\/+/, '');
      if (!/^[0-9a-fA-F]{64}$/.test(host)) {
        return {
          ok: false,
          error: 'bunker:// URI must contain a valid 64-character hex remote signer pubkey.',
        };
      }
      const relays = parsed.searchParams.getAll('relay').filter((r) => /^wss?:\/\//i.test(r));
      if (relays.length === 0) {
        return {
          ok: false,
          error: 'bunker:// URI must include at least one ?relay=wss://... parameter.',
        };
      }
      return { ok: true, value: trimmed };
    } catch {
      return { ok: false, error: 'Malformed bunker:// URI.' };
    }
  }

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return { ok: true, value: trimmed };
  }

  return {
    ok: false,
    error: 'Signer URI must start with bunker:// or be a NIP-05 bunker handle (name@domain).',
  };
}

export function saveSignerSession(session: PersistedSignerSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_KEY);
    const serialized = JSON.stringify(session);
    // Local secret keys stay strictly in sessionStorage; nip07 & remembered bunker go to localStorage
    if (session.mode === 'local') {
      window.sessionStorage.setItem(STORAGE_KEY, serialized);
    } else if (session.mode === 'nip07' || session.remember) {
      window.localStorage.setItem(STORAGE_KEY, serialized);
    } else {
      window.sessionStorage.setItem(STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

export function loadSignerSession(): PersistedSignerSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.sessionStorage.getItem(STORAGE_KEY) ?? window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSignerSession>;
    if (parsed.mode === 'nip07') {
      return { mode: 'nip07' };
    }
    if (parsed.mode === 'bunker' && typeof parsed.bunkerUri === 'string') {
      return {
        mode: 'bunker',
        bunkerUri: parsed.bunkerUri,
        clientSecretKeyHex:
          typeof parsed.clientSecretKeyHex === 'string' ? parsed.clientSecretKeyHex : undefined,
        remember: Boolean(parsed.remember),
      };
    }
    if (parsed.mode === 'local' && typeof parsed.localSecretKeyHex === 'string') {
      return {
        mode: 'local',
        localSecretKeyHex: parsed.localSecretKeyHex,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearSignerSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

/** NIP-07 browser extension signer (`window.nostr`). */
export class Nip07Signer implements NostrSigner {
  readonly mode: SignerMode = 'nip07';
  private cachedPubkey: string | null = null;
  private readonly provider: WindowNostr;

  constructor(provider?: WindowNostr) {
    const resolved = provider ?? (typeof window !== 'undefined' ? window.nostr : undefined);
    if (
      !resolved ||
      typeof resolved.getPublicKey !== 'function' ||
      typeof resolved.signEvent !== 'function'
    ) {
      throw new Error(
        'No NIP-07 Nostr browser extension detected. Install Sidecar, Alby, or nos2x, connect via bunker://, or create a Local Session Keypair.',
      );
    }
    this.provider = resolved;
  }

  get supportsNip44(): boolean {
    return (
      typeof this.provider.nip44 === 'object' &&
      this.provider.nip44 !== null &&
      typeof this.provider.nip44.encrypt === 'function' &&
      typeof this.provider.nip44.decrypt === 'function'
    );
  }

  async getPublicKey(): Promise<string> {
    if (this.cachedPubkey) return this.cachedPubkey;
    const raw = await this.provider.getPublicKey();
    const normalized = normalizePubkey(raw);
    if (!normalized) {
      throw new Error('Browser extension returned an invalid Nostr public key.');
    }
    this.cachedPubkey = normalized;
    return normalized;
  }

  async signEvent(template: UnsignedEventTemplate): Promise<NostrEvent> {
    const signed = await this.provider.signEvent({
      kind: template.kind,
      created_at: template.created_at,
      tags: template.tags.map((t) => [...t]),
      content: template.content,
    });
    if (!signed || typeof signed.id !== 'string' || typeof signed.sig !== 'string') {
      throw new Error('NIP-07 extension returned an invalid signed event.');
    }
    return signed;
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    if (!this.supportsNip44) {
      throw new Error(
        'Your NIP-07 extension does not support NIP-44 encryption (required for private orders and messages). Update your extension or use bunker:// or a local session keypair.',
      );
    }
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid recipient public key for NIP-44 encryption.');
    }
    const ciphertext = await this.provider.nip44!.encrypt(normalizedPeer, plaintext);
    if (typeof ciphertext !== 'string' || ciphertext.length === 0) {
      throw new Error('NIP-07 extension returned an invalid NIP-44 ciphertext.');
    }
    return ciphertext;
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    if (!this.supportsNip44) {
      throw new Error(
        'Your NIP-07 extension does not support NIP-44 decryption (required for private orders and messages).',
      );
    }
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid sender public key for NIP-44 decryption.');
    }
    const plaintext = await this.provider.nip44!.decrypt(normalizedPeer, ciphertext);
    if (typeof plaintext !== 'string') {
      throw new Error('NIP-07 extension returned an invalid NIP-44 plaintext.');
    }
    return plaintext;
  }

  async disconnect(): Promise<void> {
    this.cachedPubkey = null;
  }
}

export interface Nip46ConnectOptions {
  bunkerUri: string;
  clientSecretKeyHex?: string;
  remember?: boolean;
  timeoutMs?: number;
  onStatus?: (message: string) => void;
  onAuthUrl?: (url: string) => void;
}

/** NIP-46 remote bunker signer (`bunker://...`). */
export class Nip46BunkerSigner implements NostrSigner {
  readonly mode: SignerMode = 'bunker';
  readonly supportsNip44 = true;
  readonly bunkerUri: string;
  readonly clientSecretKeyHex: string;

  private readonly pool: SimplePool;
  private readonly bunker: BunkerSigner;
  private readonly pointer: BunkerPointer;
  private cachedPubkey: string | null = null;

  private constructor(
    bunkerUri: string,
    clientSecretKeyHex: string,
    pool: SimplePool,
    bunker: BunkerSigner,
    pointer: BunkerPointer,
    pubkey: string,
  ) {
    this.bunkerUri = bunkerUri;
    this.clientSecretKeyHex = clientSecretKeyHex;
    this.pool = pool;
    this.bunker = bunker;
    this.pointer = pointer;
    this.cachedPubkey = pubkey;
  }

  static async connect(options: Nip46ConnectOptions): Promise<Nip46BunkerSigner> {
    const check = validateBunkerUriFormat(options.bunkerUri);
    if (!check.ok) {
      throw new Error(check.error);
    }

    options.onStatus?.('Parsing bunker:// connection pointer…');
    const pointer = await parseBunkerInput(check.value);
    if (!pointer || !pointer.pubkey || pointer.relays.length === 0) {
      throw new Error(
        'Could not parse bunker:// URI. Check the pubkey and relay URL(s) and try again.',
      );
    }

    const existingBytes = options.clientSecretKeyHex
      ? hexToBytes(options.clientSecretKeyHex)
      : null;
    const secretKey = existingBytes ?? generateSecretKey();
    const secretKeyHex = bytesToHex(secretKey);
    const timeoutMs = options.timeoutMs ?? 60_000;

    const pool = new SimplePool();
    const bunker = BunkerSigner.fromBunker(secretKey, pointer, {
      pool,
      timeout: timeoutMs,
      onauth: (url: string) => {
        options.onAuthUrl?.(url);
        options.onStatus?.('Approve the connection in your remote signer…');
      },
    });

    try {
      options.onStatus?.('Connecting to remote NIP-46 bunker signer…');
      await bunker.connect();
      options.onStatus?.('Fetching public key from remote signer…');
      const rawPubkey = await bunker.getPublicKey();
      const pubkey = normalizePubkey(rawPubkey);
      if (!pubkey) {
        throw new Error('Remote bunker signer returned an invalid public key.');
      }

      saveSignerSession({
        mode: 'bunker',
        bunkerUri: check.value,
        clientSecretKeyHex: secretKeyHex,
        remember: Boolean(options.remember),
      });

      return new Nip46BunkerSigner(check.value, secretKeyHex, pool, bunker, pointer, pubkey);
    } catch (err) {
      try {
        await bunker.close();
      } catch {
        // ignore
      }
      try {
        pool.close(pointer.relays);
      } catch {
        // ignore
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      if (/timeout|timed out/i.test(rawMsg)) {
        throw new Error(
          'Remote signer timed out. Ensure your bunker app is online and approved the request.',
        );
      }
      throw new Error(`Bunker connection failed: ${rawMsg}`);
    }
  }

  async getPublicKey(): Promise<string> {
    if (this.cachedPubkey) return this.cachedPubkey;
    const raw = await this.bunker.getPublicKey();
    const normalized = normalizePubkey(raw);
    if (!normalized) {
      throw new Error('Remote bunker returned an invalid public key.');
    }
    this.cachedPubkey = normalized;
    return normalized;
  }

  async signEvent(template: UnsignedEventTemplate): Promise<NostrEvent> {
    try {
      const signed = await this.bunker.signEvent({
        kind: template.kind,
        created_at: template.created_at,
        tags: template.tags.map((t) => [...t]),
        content: template.content,
      });
      return signed as NostrEvent;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout|timed out/i.test(msg)) {
        throw new Error('Remote signer timed out waiting for signature approval.');
      }
      throw new Error(`Remote signer rejected signature: ${msg}`);
    }
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid recipient public key for NIP-44 encryption.');
    }
    try {
      const ciphertext = await this.bunker.nip44Encrypt(normalizedPeer, plaintext);
      if (typeof ciphertext !== 'string' || ciphertext.length === 0) {
        throw new Error('Remote signer returned an invalid NIP-44 ciphertext.');
      }
      return ciphertext;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Remote signer NIP-44 encryption failed: ${msg}`);
    }
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid sender public key for NIP-44 decryption.');
    }
    try {
      const plaintext = await this.bunker.nip44Decrypt(normalizedPeer, ciphertext);
      if (typeof plaintext !== 'string') {
        throw new Error('Remote signer returned an invalid NIP-44 plaintext.');
      }
      return plaintext;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Remote signer NIP-44 decryption failed: ${msg}`);
    }
  }

  async disconnect(): Promise<void> {
    this.cachedPubkey = null;
    try {
      await this.bunker.close();
    } catch {
      // ignore
    }
    try {
      this.pool.close(this.pointer.relays);
    } catch {
      // ignore
    }
  }
}

/**
 * Local in-browser session keypair signer with full Schnorr + NIP-44 v2 support.
 * Persists only in `sessionStorage` so users can immediately test or transact
 * without a browser extension while exporting `nsec1...` if desired.
 */
export class LocalKeySigner implements NostrSigner {
  readonly mode: SignerMode = 'local';
  readonly supportsNip44 = true;

  private secretKey: Uint8Array | null;
  private readonly pubkey: string;

  constructor(secretKey: Uint8Array) {
    if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) {
      throw new Error('LocalKeySigner requires a 32-byte secret key.');
    }
    this.secretKey = new Uint8Array(secretKey);
    this.pubkey = getPublicKey(this.secretKey).toLowerCase();
  }

  static generate(): LocalKeySigner {
    return new LocalKeySigner(generateSecretKey());
  }

  static fromNsecOrHex(input: string): LocalKeySigner {
    const parsed = parseSecretKeyInput(input);
    if (!parsed) {
      throw new Error('Enter a valid nsec1... private key or 64-character hex secret key.');
    }
    return new LocalKeySigner(parsed);
  }

  private requireKey(): Uint8Array {
    if (!this.secretKey) {
      throw new Error('Local session signer has been disconnected.');
    }
    return this.secretKey;
  }

  getPublicKeySync(): string {
    return this.pubkey;
  }

  getNpub(): string {
    return pubkeyToNpub(this.pubkey);
  }

  exportSecretKeyHex(): string {
    return bytesToHex(this.requireKey());
  }

  exportSecretNsec(): string | null {
    if (!this.secretKey) return null;
    return nip19.nsecEncode(this.secretKey);
  }

  async getPublicKey(): Promise<string> {
    this.requireKey();
    return this.pubkey;
  }

  async signEvent(template: UnsignedEventTemplate): Promise<NostrEvent> {
    const sk = this.requireKey();
    return finalizeEvent(
      {
        kind: template.kind,
        created_at: template.created_at,
        tags: template.tags.map((t) => [...t]),
        content: template.content,
      },
      sk,
    ) as NostrEvent;
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    const sk = this.requireKey();
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid recipient public key for NIP-44 encryption.');
    }
    const convKey = nip44.v2.utils.getConversationKey(sk, normalizedPeer);
    return nip44.v2.encrypt(plaintext, convKey);
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    const sk = this.requireKey();
    const normalizedPeer = normalizePubkey(peerPubkey);
    if (!normalizedPeer) {
      throw new Error('Invalid sender public key for NIP-44 decryption.');
    }
    const convKey = nip44.v2.utils.getConversationKey(sk, normalizedPeer);
    return nip44.v2.decrypt(ciphertext, convKey);
  }

  async disconnect(): Promise<void> {
    if (this.secretKey) {
      this.secretKey.fill(0);
      this.secretKey = null;
    }
  }
}

/** Sign an event template, attaching NIP-70 `["-"]` when `requireNip70` is enabled. */
export async function signMarketplaceEvent(
  signer: NostrSigner,
  template: UnsignedEventTemplate,
  requireNip70 = false,
): Promise<NostrEvent> {
  const prepared: UnsignedEventTemplate = {
    kind: template.kind,
    created_at: template.created_at,
    tags: requireNip70 ? ensureProtectedTag(template.tags) : template.tags.map((t) => [...t]),
    content: template.content,
  };
  const signed = await signer.signEvent(prepared);
  if (requireNip70 && !hasProtectedTag(signed)) {
    throw new Error('Signer stripped required NIP-70 protected tag (["-"]).');
  }
  return signed;
}
