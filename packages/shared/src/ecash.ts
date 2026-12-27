import { blake3 } from '@noble/hashes/blake3.js';
import type { MintGuardianInfoDTO, MintInfoResponse } from './api.js';
import { isValidMintUrl } from './marketplace.js';
import { isHex64, normalizeNetwork, type ScrupleNetwork } from './scruple-address.js';

/** Portable SIP-0002 bearer token prefix (`scashA...`). */
export const SCASH_TOKEN_PREFIX = 'scashA';
export const SCASH_TOKEN_VERSION_V1 = 0x01;
export const SCASH_SUITE_PQ_STARK_BLAKE3 = 0x01;
export const SCASH_TOKEN_CHECKSUM_LEN = 4;
export const SCASH_MAX_URL_LEN = 256;
export const SCASH_MAX_MEMO_LEN = 256;
export const SCASH_MAX_LOCK_DESC_LEN = 512;
export const SCASH_MAX_TOKEN_NOTES = 256;
export const SCASH_MAX_SWAP_INPUTS = 4;
export const SCASH_MAX_TREE_LEAVES = 1 << 28; // 2^28
export const SCASH_MAX_NOTE_AMOUNT = (1n << 62n) - 1n; // 1 <= amount < 2^62
export const SCASH_NOTE_FLAG_HAS_LOCK_DESCRIPTOR = 0x01;
export const SCASH_SQISIGN_PK_LEN = 83;

export const DEFAULT_MAINNET_ECASH_MINTS: readonly string[] = [
  'https://scruple.grownostr.org',
] as const;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

const DOMAIN_FEDERATION = TEXT_ENCODER.encode('scruple-ecash-fed-v1');
const DOMAIN_TOKEN = TEXT_ENCODER.encode('scruple-ecash-token-v1');
const DOMAIN_NOTE_ID = TEXT_ENCODER.encode('scruple-ecash-noteid-v1');
const DOMAIN_COMMITMENT = TEXT_ENCODER.encode('scruple-ecash-cm-v1');
const DOMAIN_NULLIFIER = TEXT_ENCODER.encode('scruple-ecash-nf-v1');
const BEARER_LOCK_HASH = new Uint8Array(32);

export interface ScashCompactNote {
  treeId: number;
  leafIndex: number;
  amount: bigint;
  secret: Uint8Array; // 32 bytes
  lockDesc: Uint8Array | null;
}

export interface DecodedScashToken {
  version: number;
  suiteId: number;
  fedId: string; // 64 lowercase hex
  fedIdBytes: Uint8Array; // 32 bytes
  gatewayUrl: string;
  memo: string;
  notes: ScashCompactNote[];
  totalAmountGrains: bigint;
}

export interface ValidatedBearerScashToken extends DecodedScashToken {
  rawToken: string;
  treeId: number;
  nullifiers: string[];
}

export interface DecodedScashSummary {
  fedId: string;
  gatewayUrl: string;
  memo: string;
  noteCount: number;
  totalAmountGrains: number;
  hasLockedNotes: boolean;
  isBearer: boolean;
}

export type ParseScashTokenResult =
  | { ok: true; token: DecodedScashToken }
  | { ok: false; code: string; error: string };

export type ValidateBearerScashTokenResult =
  | { ok: true; token: ValidatedBearerScashToken }
  | { ok: false; code: string; error: string };

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function u32LeBytes(val: number): Uint8Array {
  const buf = new Uint8Array(4);
  const view = new DataView(buf.buffer);
  view.setUint32(0, val >>> 0, true);
  return buf;
}

function u64LeBytes(val: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setBigUint64(0, val, true);
  return buf;
}

function base64UrlDecodeNoPad(input: string): Uint8Array | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  if (input.length % 4 === 1) return null;
  const padded =
    input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  if (typeof Buffer !== 'undefined') {
    const decoded = Buffer.from(padded, 'base64');
    const canonical = decoded.toString('base64url');
    if (canonical !== input) return null;
    return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  }
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (base64UrlEncodeNoPad(bytes) !== input) return null;
    return bytes;
  } catch {
    return null;
  }
}

function base64UrlEncodeNoPad(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Compute the 4-byte SIP-0002 BLAKE3 integrity checksum over raw TokenV1 payload bytes:
 * `BLAKE3("scruple-ecash-token-v1" || payload)[0..4]`
 */
export function computeScashTokenChecksum(payload: Uint8Array): Uint8Array {
  return blake3(concatBytes(DOMAIN_TOKEN, payload)).slice(0, SCASH_TOKEN_CHECKSUM_LEN);
}

class BinaryDecoder {
  private offset = 0;
  constructor(private readonly data: Uint8Array) {}

  readU8(): number {
    if (this.offset >= this.data.length) {
      throw new Error('Unexpected EOF while decoding token.');
    }
    const v = this.data[this.offset];
    this.offset += 1;
    return v;
  }

  readExact(len: number): Uint8Array {
    if (len < 0 || this.offset + len > this.data.length) {
      throw new Error('Unexpected EOF while reading token field.');
    }
    const slice = this.data.slice(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  /** Strict canonical unsigned LEB128 varint (up to u64). */
  readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i += 1) {
      const byte = this.readU8();
      if (i > 0 && byte === 0) {
        throw new Error('Non-canonical varint in token.');
      }
      if (i === 9 && byte > 1) {
        throw new Error('Varint overflow in token.');
      }
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7n;
    }
    throw new Error('Varint overflow in token.');
  }

  readVarintNumber(max: number): number {
    const v = this.readVarintBigInt();
    if (v > BigInt(max)) {
      throw new Error(`Varint value ${v} exceeds maximum ${max}.`);
    }
    return Number(v);
  }

  ensureEof(): void {
    if (this.offset !== this.data.length) {
      throw new Error(
        `Token contains ${this.data.length - this.offset} unexpected trailing byte(s).`,
      );
    }
  }
}

function writeVarint(out: number[], value: bigint | number): void {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  if (v < 0n) throw new Error('Varint cannot be negative.');
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

/**
 * Encode a SIP-0002 `TokenV1` structure into a canonical `scashA...` string.
 */
export function encodeScashToken(input: {
  version?: number;
  suiteId?: number;
  fedId: string;
  gatewayUrl: string;
  memo?: string;
  notes: Array<{
    treeId: number;
    leafIndex: number;
    amount: bigint | number;
    secret: Uint8Array;
    lockDesc?: Uint8Array | null;
  }>;
}): string {
  const version = input.version ?? SCASH_TOKEN_VERSION_V1;
  const suiteId = input.suiteId ?? SCASH_SUITE_PQ_STARK_BLAKE3;
  const fedBytes = hexToBytes(input.fedId);
  if (!fedBytes || fedBytes.length !== 32) {
    throw new Error('fedId must be a 64-char hex string.');
  }

  const out: number[] = [];
  out.push(version & 0xff, suiteId & 0xff);
  for (const b of fedBytes) out.push(b);

  const urlBytes = TEXT_ENCODER.encode(input.gatewayUrl);
  writeVarint(out, urlBytes.length);
  for (const b of urlBytes) out.push(b);

  const memoBytes = TEXT_ENCODER.encode(input.memo ?? '');
  writeVarint(out, memoBytes.length);
  for (const b of memoBytes) out.push(b);

  writeVarint(out, input.notes.length);
  for (const note of input.notes) {
    if (note.secret.length !== 32) {
      throw new Error('Note secret must be 32 bytes.');
    }
    writeVarint(out, note.treeId);
    writeVarint(out, note.leafIndex);
    writeVarint(out, typeof note.amount === 'bigint' ? note.amount : BigInt(note.amount));
    const hasLock = note.lockDesc !== undefined && note.lockDesc !== null;
    out.push(hasLock ? SCASH_NOTE_FLAG_HAS_LOCK_DESCRIPTOR : 0);
    for (const b of note.secret) out.push(b);
    if (hasLock && note.lockDesc) {
      writeVarint(out, note.lockDesc.length);
      for (const b of note.lockDesc) out.push(b);
    }
  }

  const payload = new Uint8Array(out);
  const checksum = computeScashTokenChecksum(payload);
  return `${SCASH_TOKEN_PREFIX}${base64UrlEncodeNoPad(concatBytes(payload, checksum))}`;
}

/** Extract a candidate `scashA...` token from free-form text (trimming whitespace/prefixes). */
export function extractScashToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/scashA[A-Za-z0-9_-]+/);
  return match ? match[0] : null;
}

/**
 * Strictly decode a SIP-0002 `scashA...` token string, verifying prefix, Base64url encoding,
 * 4-byte BLAKE3 integrity checksum, canonical varints, field bounds, and zero trailing bytes.
 */
export function parseScashToken(rawToken: unknown): ParseScashTokenResult {
  if (typeof rawToken !== 'string') {
    return { ok: false, code: 'invalid_ecash_token', error: 'eCash token must be a string.' };
  }
  const trimmed = rawToken.trim();
  if (!trimmed) {
    return { ok: false, code: 'invalid_ecash_token', error: 'eCash token cannot be empty.' };
  }
  if (!trimmed.startsWith(SCASH_TOKEN_PREFIX)) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: 'Invalid eCash token prefix (expected scashA...).',
    };
  }

  const b64 = trimmed.slice(SCASH_TOKEN_PREFIX.length);
  const raw = base64UrlDecodeNoPad(b64);
  if (!raw) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: 'Invalid Base64url encoding in eCash token.',
    };
  }
  if (raw.length < SCASH_TOKEN_CHECKSUM_LEN + 2) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: 'eCash token is truncated.',
    };
  }

  const payload = raw.slice(0, raw.length - SCASH_TOKEN_CHECKSUM_LEN);
  const checksum = raw.slice(raw.length - SCASH_TOKEN_CHECKSUM_LEN);
  const expected = computeScashTokenChecksum(payload);
  for (let i = 0; i < SCASH_TOKEN_CHECKSUM_LEN; i += 1) {
    if (checksum[i] !== expected[i]) {
      return {
        ok: false,
        code: 'invalid_ecash_checksum',
        error: 'eCash token BLAKE3 checksum mismatch (corrupted or truncated token).',
      };
    }
  }

  try {
    const dec = new BinaryDecoder(payload);
    const version = dec.readU8();
    if (version !== SCASH_TOKEN_VERSION_V1) {
      return {
        ok: false,
        code: 'unsupported_token_version',
        error: `Unsupported eCash token version ${version}.`,
      };
    }

    const suiteId = dec.readU8();
    if (suiteId === 0) {
      return { ok: false, code: 'invalid_ecash_token', error: 'Token suite_id cannot be 0.' };
    }

    const fedIdBytes = dec.readExact(32);
    const fedId = bytesToHex(fedIdBytes);

    const urlLen = dec.readVarintNumber(SCASH_MAX_URL_LEN);
    const gatewayUrl = TEXT_DECODER.decode(dec.readExact(urlLen));

    const memoLen = dec.readVarintNumber(SCASH_MAX_MEMO_LEN);
    const memo = TEXT_DECODER.decode(dec.readExact(memoLen));

    const noteCount = dec.readVarintNumber(SCASH_MAX_TOKEN_NOTES);
    if (noteCount === 0) {
      return { ok: false, code: 'invalid_ecash_token', error: 'eCash token contains zero notes.' };
    }

    const notes: ScashCompactNote[] = [];
    let totalAmountGrains = 0n;

    for (let i = 0; i < noteCount; i += 1) {
      const treeId = dec.readVarintNumber(0xffff_ffff);
      const leafIndex = dec.readVarintNumber(SCASH_MAX_TREE_LEAVES - 1);
      const amount = dec.readVarintBigInt();
      if (amount <= 0n || amount > SCASH_MAX_NOTE_AMOUNT) {
        return {
          ok: false,
          code: 'invalid_ecash_token',
          error: `Note amount ${amount} is out of valid SIP-0002 bounds.`,
        };
      }
      const flags = dec.readU8();
      if ((flags & ~SCASH_NOTE_FLAG_HAS_LOCK_DESCRIPTOR) !== 0) {
        return {
          ok: false,
          code: 'invalid_ecash_token',
          error: `Token note has reserved flag bits set (0x${flags.toString(16)}).`,
        };
      }
      const secret = dec.readExact(32);
      let lockDesc: Uint8Array | null = null;
      if ((flags & SCASH_NOTE_FLAG_HAS_LOCK_DESCRIPTOR) !== 0) {
        const lockLen = dec.readVarintNumber(SCASH_MAX_LOCK_DESC_LEN);
        if (lockLen === 0) {
          return {
            ok: false,
            code: 'invalid_ecash_token',
            error: 'Token note lock flag set with zero-length lock descriptor.',
          };
        }
        lockDesc = dec.readExact(lockLen);
      }
      totalAmountGrains += amount;
      notes.push({ treeId, leafIndex, amount, secret, lockDesc });
    }

    dec.ensureEof();

    return {
      ok: true,
      token: {
        version,
        suiteId,
        fedId,
        fedIdBytes,
        gatewayUrl,
        memo,
        notes,
        totalAmountGrains,
      },
    };
  } catch (err) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: err instanceof Error ? err.message : 'Malformed eCash token payload.',
    };
  }
}

/**
 * Strictly decode and pre-validate an unconditional SIP-0002 bearer token:
 * - `suiteId === 1` (`SUITE_PQ_STARK_BLAKE3`)
 * - `1 <= notes.length <= 4` (`MAX_SWAP_INPUTS`)
 * - all notes belong to a single `treeId`
 * - unconditional bearer only (`lockDesc === null`)
 * - no duplicate `(treeId, leafIndex)` or duplicate nullifiers
 */
export function validateBearerScashToken(rawToken: unknown): ValidateBearerScashTokenResult {
  const parsed = parseScashToken(rawToken);
  if (!parsed.ok) return parsed;

  const token = parsed.token;
  const trimmed = (rawToken as string).trim();

  if (token.suiteId !== SCASH_SUITE_PQ_STARK_BLAKE3) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: `Unsupported eCash cipher suite 0x${token.suiteId.toString(16)}.`,
    };
  }

  if (token.notes.length === 0 || token.notes.length > SCASH_MAX_SWAP_INPUTS) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: `eCash token must contain between 1 and ${SCASH_MAX_SWAP_INPUTS} notes (got ${token.notes.length}).`,
    };
  }

  const firstTreeId = token.notes[0].treeId;
  const seenLeaves = new Set<string>();
  const seenNullifiers = new Set<string>();
  const nullifiers: string[] = [];

  for (const note of token.notes) {
    if (note.treeId !== firstTreeId) {
      return {
        ok: false,
        code: 'invalid_ecash_token',
        error: 'All notes in an eCash token must belong to the same commitment tree.',
      };
    }
    if (note.lockDesc !== null) {
      return {
        ok: false,
        code: 'ecash_locked_token_unsupported',
        error:
          'Locked eCash tokens (P2PK/HTLC) are not accepted as bearer payments; submit an unconditional bearer token.',
      };
    }
    const leafKey = `${note.treeId}:${note.leafIndex}`;
    if (seenLeaves.has(leafKey)) {
      return {
        ok: false,
        code: 'invalid_ecash_token',
        error: 'eCash token contains duplicate note leaf indices.',
      };
    }
    seenLeaves.add(leafKey);

    const noteId = blake3(concatBytes(DOMAIN_NOTE_ID, note.secret));
    const cm = blake3(
      concatBytes(
        DOMAIN_COMMITMENT,
        token.fedIdBytes,
        u32LeBytes(note.treeId),
        u64LeBytes(note.amount),
        BEARER_LOCK_HASH,
        noteId,
      ),
    );
    const nf = bytesToHex(
      blake3(
        concatBytes(
          DOMAIN_NULLIFIER,
          token.fedIdBytes,
          u32LeBytes(note.treeId),
          cm,
          note.secret,
        ),
      ),
    );
    if (seenNullifiers.has(nf)) {
      return {
        ok: false,
        code: 'invalid_ecash_token',
        error: 'eCash token contains duplicate note nullifiers.',
      };
    }
    seenNullifiers.add(nf);
    nullifiers.push(nf);
  }

  if (token.totalAmountGrains > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      code: 'invalid_ecash_token',
      error: 'eCash token total exceeds safe integer range.',
    };
  }

  return {
    ok: true,
    token: {
      ...token,
      rawToken: trimmed,
      treeId: firstTreeId,
      nullifiers,
    },
  };
}

/** Decode a SIP-0002 `scashA...` token into a compact display summary (never exposing note secrets). */
export function summarizeScashToken(rawToken: string): DecodedScashSummary | null {
  const extracted = extractScashToken(rawToken);
  if (!extracted) return null;
  const parsed = parseScashToken(extracted);
  if (!parsed.ok) return null;
  const t = parsed.token;
  const totalGrains =
    t.totalAmountGrains > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.MAX_SAFE_INTEGER
      : Number(t.totalAmountGrains);
  const hasLockedNotes = t.notes.some((n) => n.lockDesc !== null);
  const isBearer = validateBearerScashToken(extracted).ok;
  return {
    fedId: t.fedId,
    gatewayUrl: t.gatewayUrl,
    memo: t.memo,
    noteCount: t.notes.length,
    totalAmountGrains: totalGrains,
    hasLockedNotes,
    isBearer,
  };
}

function shellQuote(arg: string): string {
  if (/^[a-zA-Z0-9._:/@-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build a copy-pasteable `scruple-cash` CLI command for a buyer to mint/export
 * an exact SIP-0002 bearer `scashA...` token for an order.
 */
export function buildScrupleCashSendCommand(options: {
  amountGrains: bigint | number;
  fedId?: string;
  network?: ScrupleNetwork;
  memo?: string;
  walletDir?: string;
}): string {
  const amount =
    typeof options.amountGrains === 'bigint'
      ? options.amountGrains
      : BigInt(Math.trunc(options.amountGrains));
  if (amount <= 0n) {
    throw new Error('amountGrains must be positive.');
  }
  const network = options.network ?? 'mainnet';
  const parts: string[] = ['scruple-cash', '--network', network];
  if (options.walletDir?.trim()) {
    parts.push('--wallet-dir', shellQuote(options.walletDir.trim()));
  }
  parts.push('send');
  parts.push('--fed-id', options.fedId?.trim() ? shellQuote(options.fedId.trim()) : '<FED_ID>');
  parts.push('--amount', amount.toString());
  if (options.memo?.trim()) {
    parts.push('--memo', shellQuote(options.memo.trim()));
  }
  return parts.join(' ');
}

/**
 * Build a copy-pasteable `scruple-cash` CLI command for a merchant to immediately
 * redeem (STARK swap-on-receipt) an incoming `scashA...` bearer token into their wallet.
 */
export function buildScrupleCashReceiveCommand(options: {
  token: string;
  network?: ScrupleNetwork;
  walletDir?: string;
}): string {
  const cleanToken = extractScashToken(options.token) ?? options.token.trim();
  if (!cleanToken) {
    throw new Error('token must be non-empty.');
  }
  const network = options.network ?? 'mainnet';
  const parts: string[] = ['scruple-cash', '--network', network];
  if (options.walletDir?.trim()) {
    parts.push('--wallet-dir', shellQuote(options.walletDir.trim()));
  }
  parts.push('receive', shellQuote(cleanToken));
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// SIP-0002 Federation Identity & Multi-Guardian Matching
// ---------------------------------------------------------------------------

/** Canonical normalization for SIP-0002 mint gateway URLs (lowercase origin, no trailing slash). */
export function normalizeMintUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${path}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

export interface FederationGuardianDescriptorInput {
  guardianId: number;
  mldsa65Pk: string | Uint8Array;
  coldMasterPk: string | Uint8Array;
  hotMasterPk: string | Uint8Array;
}

export interface ComputeFederationIdInput {
  threshold: number;
  guardiansTotal: number;
  suiteId: number;
  guardians: readonly FederationGuardianDescriptorInput[];
}

function toBytes(value: string | Uint8Array, label: string): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') {
    const decoded = hexToBytes(value.trim());
    if (decoded) return decoded;
  }
  throw new Error(`${label} must be valid hex or Uint8Array.`);
}

function compareBytesLex(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * Compute the deterministic 32-byte SIP-0002 v1.1 §5.1 `federation_id`:
 *
 * ```text
 * guardian_desc_i = u32_le(mldsa65_pk_i.len()) || mldsa65_pk_i
 *                   || cold_master_pk_i (83 B) || hot_master_pk_i (83 B)
 * // sorted strictly ascending by raw mldsa65_pk_i bytes
 * federation_id = BLAKE3("scruple-ecash-fed-v1" || u8(M) || u8(N) || u8(suite_id) || sorted_descs)
 * ```
 *
 * Mutable guardian `url` and `name` fields are excluded so all guardians in the same
 * federation share one immutable cryptographic `federation_id`.
 */
export function computeFederationId(input: ComputeFederationIdInput): string {
  const { threshold, guardiansTotal, suiteId, guardians } = input;
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 255) {
    throw new Error(`Invalid federation threshold: ${threshold}.`);
  }
  if (!Number.isInteger(guardiansTotal) || guardiansTotal < 1 || guardiansTotal > 255) {
    throw new Error(`Invalid federation guardiansTotal: ${guardiansTotal}.`);
  }
  if (threshold > guardiansTotal || 3 * threshold <= 2 * guardiansTotal) {
    throw new Error(
      `Unsafe BFT quorum ${threshold}-of-${guardiansTotal} (SIP-0002 requires 3M > 2N).`,
    );
  }
  if (!Number.isInteger(suiteId) || suiteId < 1 || suiteId > 255) {
    throw new Error(`Invalid federation suiteId: ${suiteId}.`);
  }
  if (!Array.isArray(guardians) || guardians.length !== guardiansTotal) {
    throw new Error(
      `Guardian count ${Array.isArray(guardians) ? guardians.length : 0} does not match guardiansTotal ${guardiansTotal}.`,
    );
  }

  const seenIds = new Set<number>();
  const seenMldsaHex = new Set<string>();
  const decoded: Array<{
    guardianId: number;
    mldsa65Pk: Uint8Array;
    coldMasterPk: Uint8Array;
    hotMasterPk: Uint8Array;
  }> = [];

  for (const g of guardians) {
    if (!Number.isInteger(g.guardianId) || g.guardianId < 0 || g.guardianId > 255) {
      throw new Error(`Invalid guardianId: ${String(g.guardianId)}.`);
    }
    if (seenIds.has(g.guardianId)) {
      throw new Error(`Duplicate guardianId ${g.guardianId}.`);
    }
    seenIds.add(g.guardianId);

    const mldsa65Pk = toBytes(g.mldsa65Pk, `guardian ${g.guardianId} mldsa65Pk`);
    if (mldsa65Pk.length === 0) {
      throw new Error(`Guardian ${g.guardianId} mldsa65Pk cannot be empty.`);
    }
    const mldsaKey = bytesToHex(mldsa65Pk);
    if (seenMldsaHex.has(mldsaKey)) {
      throw new Error('Duplicate guardian mldsa65Pk.');
    }
    seenMldsaHex.add(mldsaKey);

    const coldMasterPk = toBytes(g.coldMasterPk, `guardian ${g.guardianId} coldMasterPk`);
    if (coldMasterPk.length !== SCASH_SQISIGN_PK_LEN) {
      throw new Error(
        `Guardian ${g.guardianId} coldMasterPk must be ${SCASH_SQISIGN_PK_LEN} bytes (got ${coldMasterPk.length}).`,
      );
    }

    const hotMasterPk = toBytes(g.hotMasterPk, `guardian ${g.guardianId} hotMasterPk`);
    if (hotMasterPk.length !== SCASH_SQISIGN_PK_LEN) {
      throw new Error(
        `Guardian ${g.guardianId} hotMasterPk must be ${SCASH_SQISIGN_PK_LEN} bytes (got ${hotMasterPk.length}).`,
      );
    }

    decoded.push({ guardianId: g.guardianId, mldsa65Pk, coldMasterPk, hotMasterPk });
  }

  decoded.sort((a, b) => compareBytesLex(a.mldsa65Pk, b.mldsa65Pk));

  const chunks: Uint8Array[] = [
    DOMAIN_FEDERATION,
    new Uint8Array([threshold, guardiansTotal, suiteId]),
  ];
  for (const g of decoded) {
    chunks.push(u32LeBytes(g.mldsa65Pk.length), g.mldsa65Pk, g.coldMasterPk, g.hotMasterPk);
  }

  return bytesToHex(blake3(concatBytes(...chunks)));
}

export type ParseMintInfoPayloadResult =
  | { ok: true; info: MintInfoResponse }
  | { ok: false; error: string };

/**
 * Parse and cryptographically verify a SIP-0002 `GET /v1/info` JSON payload.
 * Recomputes `federation_id` from the guardian ML-DSA-65 and SQIsign master keys and rejects
 * payloads whose `federation_id` does not match the cryptographic derivation.
 */
export function parseMintInfoPayload(raw: unknown, queriedUrl: string): ParseMintInfoPayloadResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Mint /v1/info payload must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.federation_id !== 'string' || !isHex64(obj.federation_id.trim())) {
    return { ok: false, error: 'Mint /v1/info missing valid 64-hex federation_id.' };
  }
  const reportedFedId = obj.federation_id.trim().toLowerCase();

  const suiteId = typeof obj.suite_id === 'number' ? obj.suite_id : NaN;
  if (!Number.isInteger(suiteId) || suiteId < 1 || suiteId > 255) {
    return { ok: false, error: 'Mint /v1/info missing valid suite_id.' };
  }

  const custody = obj.custody;
  if (!custody || typeof custody !== 'object' || Array.isArray(custody)) {
    return { ok: false, error: 'Mint /v1/info missing custody configuration.' };
  }
  const c = custody as Record<string, unknown>;
  const threshold = typeof c.threshold === 'number' ? c.threshold : NaN;
  const guardiansTotal = typeof c.guardians_total === 'number' ? c.guardians_total : NaN;
  const rawGuardians = Array.isArray(c.guardians) ? c.guardians : null;
  if (!rawGuardians) {
    return { ok: false, error: 'Mint /v1/info missing custody.guardians array.' };
  }

  const descriptorInputs: FederationGuardianDescriptorInput[] = [];
  const guardians: MintGuardianInfoDTO[] = [];
  const guardianUrlSet = new Set<string>();
  const guardianUrls: string[] = [];

  for (const item of rawGuardians) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'Malformed guardian entry in mint /v1/info.' };
    }
    const g = item as Record<string, unknown>;
    if (typeof g.guardian_id !== 'number' || !Number.isInteger(g.guardian_id)) {
      return { ok: false, error: 'Guardian entry missing integer guardian_id.' };
    }
    if (
      typeof g.mldsa65_pk !== 'string' ||
      typeof g.cold_master_pk !== 'string' ||
      typeof g.hot_master_pk !== 'string'
    ) {
      return { ok: false, error: `Guardian ${g.guardian_id} missing required public keys.` };
    }

    descriptorInputs.push({
      guardianId: g.guardian_id,
      mldsa65Pk: g.mldsa65_pk,
      coldMasterPk: g.cold_master_pk,
      hotMasterPk: g.hot_master_pk,
    });

    const rawUrl = typeof g.url === 'string' ? g.url.trim() : '';
    const normUrl = rawUrl && isValidMintUrl(rawUrl) ? normalizeMintUrl(rawUrl) : '';
    const name =
      typeof g.name === 'string' && g.name.trim()
        ? g.name.trim().slice(0, 64)
        : `guardian-${g.guardian_id}`;

    guardians.push({
      guardianId: g.guardian_id,
      name,
      url: normUrl,
    });

    if (normUrl && !guardianUrlSet.has(normUrl)) {
      guardianUrlSet.add(normUrl);
      guardianUrls.push(normUrl);
    }
  }

  let computedFedId: string;
  try {
    computedFedId = computeFederationId({
      threshold,
      guardiansTotal,
      suiteId,
      guardians: descriptorInputs,
    });
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `Invalid SIP-0002 federation descriptors: ${err.message}`
          : 'Invalid SIP-0002 federation descriptors.',
    };
  }

  if (computedFedId !== reportedFedId) {
    return {
      ok: false,
      error: `Mint /v1/info federation_id mismatch (reported ${reportedFedId.slice(0, 12)}…, computed ${computedFedId.slice(0, 12)}…).`,
    };
  }

  guardians.sort((a, b) => a.guardianId - b.guardianId);

  const statusRaw = typeof obj.status === 'string' ? obj.status.trim().toUpperCase() : '';
  const status: 'ACTIVE' | 'MIGRATING' | null =
    statusRaw === 'ACTIVE' || statusRaw === 'MIGRATING' ? statusRaw : null;

  const migrationTargetFedId =
    typeof obj.migration_target_fed_id === 'string' && isHex64(obj.migration_target_fed_id.trim())
      ? obj.migration_target_fed_id.trim().toLowerCase()
      : null;

  return {
    ok: true,
    info: {
      url: normalizeMintUrl(queriedUrl),
      reachable: true,
      federationId: computedFedId,
      federationIdVerified: true,
      network: normalizeNetwork(obj.network),
      suiteId,
      status,
      migrationTargetFedId,
      custodyMode: typeof c.mode === 'string' && c.mode.trim() ? c.mode.trim() : null,
      threshold,
      guardiansTotal,
      guardians,
      guardianUrls,
    },
  };
}

export type TokenMintMatchStatus = 'accepted' | 'checking' | 'mismatch' | 'unverified';

export type TokenMintMatchKind =
  | 'no_restriction'
  | 'exact'
  | 'federation_guardian'
  | 'federation_id'
  | 'url_fallback';

export interface TokenMintMatchResult {
  status: TokenMintMatchStatus;
  /** Populated when `status === 'accepted'`. */
  matchKind: TokenMintMatchKind | null;
  /** Resolved federation matching `token.fedId`, when available. */
  matchedFederation: MintInfoResponse | null;
  /** Matched guardian metadata when `token.gatewayUrl` corresponds to a guardian of `matchedFederation`. */
  matchedGuardian: MintGuardianInfoDTO | null;
  /** Distinct verified federations resolved from the seller's accepted mint list. */
  expectedFederations: MintInfoResponse[];
  /** Accepted mint URLs that could not be reached to fetch `/v1/info`. */
  unreachableMintUrls: string[];
}

/**
 * Evaluate whether a SIP-0002 `scashA...` token belongs to one of a seller's accepted eCash mints.
 *
 * Matches authoritatively by cryptographically verified `federation_id` so tokens sent via ANY
 * guardian gateway of the same federation (e.g. `scruple.satoshirouter.com` when the seller
 * listed `scruple.grownostr.org`) are accepted, while tokens from a different federation are
 * flagged even if their `gatewayUrl` field spoofs a seller URL.
 */
export function evaluateTokenMintMatch(
  token: { fedId: string; gatewayUrl: string },
  acceptedMintUrls: readonly string[],
  resolvedMints: ReadonlyMap<string, MintInfoResponse>,
): TokenMintMatchResult {
  const acceptedNormUrls: string[] = [];
  const acceptedUrlSet = new Set<string>();
  for (const raw of acceptedMintUrls) {
    const norm = normalizeMintUrl(raw);
    if (norm && !acceptedUrlSet.has(norm)) {
      acceptedUrlSet.add(norm);
      acceptedNormUrls.push(norm);
    }
  }

  if (acceptedNormUrls.length === 0) {
    return {
      status: 'accepted',
      matchKind: 'no_restriction',
      matchedFederation: null,
      matchedGuardian: null,
      expectedFederations: [],
      unreachableMintUrls: [],
    };
  }

  const fedById = new Map<string, MintInfoResponse>();
  const resolvedUrlToFedId = new Map<string, string>();
  const unreachableMintUrls: string[] = [];
  let pendingCount = 0;

  for (const url of acceptedNormUrls) {
    const info = resolvedMints.get(url);
    if (!info) {
      pendingCount += 1;
      continue;
    }
    if (info.reachable && info.federationId && info.federationIdVerified) {
      const fid = info.federationId.toLowerCase();
      if (!fedById.has(fid)) {
        fedById.set(fid, info);
      }
      resolvedUrlToFedId.set(url, fid);
    } else {
      unreachableMintUrls.push(url);
    }
  }

  const expectedFederations = Array.from(fedById.values());
  const tokenFedId = token.fedId.trim().toLowerCase();
  const tokenGatewayNorm = normalizeMintUrl(token.gatewayUrl);

  // 1. Cryptographic federation_id match (authoritative per SIP-0002).
  const matchedFed = isHex64(tokenFedId) ? (fedById.get(tokenFedId) ?? null) : null;
  if (matchedFed) {
    const matchedGuardian =
      tokenGatewayNorm.length > 0
        ? (matchedFed.guardians.find((g) => normalizeMintUrl(g.url) === tokenGatewayNorm) ?? null)
        : null;
    const isDirectAcceptedUrl =
      tokenGatewayNorm.length > 0 && acceptedUrlSet.has(tokenGatewayNorm);
    const isKnownGuardianUrl =
      matchedGuardian !== null ||
      (tokenGatewayNorm.length > 0 &&
        matchedFed.guardianUrls.some((u) => normalizeMintUrl(u) === tokenGatewayNorm));
    const matchKind: TokenMintMatchKind = isDirectAcceptedUrl
      ? 'exact'
      : isKnownGuardianUrl
        ? 'federation_guardian'
        : 'federation_id';

    return {
      status: 'accepted',
      matchKind,
      matchedFederation: matchedFed,
      matchedGuardian,
      expectedFederations,
      unreachableMintUrls,
    };
  }

  // 2. Wait for remaining accepted mint lookups before raising any warning.
  if (pendingCount > 0) {
    return {
      status: 'checking',
      matchKind: null,
      matchedFederation: null,
      matchedGuardian: null,
      expectedFederations,
      unreachableMintUrls,
    };
  }

  // 3. Offline/unreachable mint fallback: if token URL directly matches an unreachable accepted
  //    mint URL, allow it cleanly without falsely claiming it's unrecognized.
  if (tokenGatewayNorm.length > 0 && unreachableMintUrls.includes(tokenGatewayNorm)) {
    return {
      status: 'accepted',
      matchKind: 'url_fallback',
      matchedFederation: null,
      matchedGuardian: null,
      expectedFederations,
      unreachableMintUrls,
    };
  }

  // 4. Hard mismatch when every accepted mint resolved (none matched token.fedId) OR when the
  //    token's gatewayUrl claims a resolved mint URL whose verified federation_id disagrees.
  if (
    unreachableMintUrls.length === 0 ||
    (tokenGatewayNorm.length > 0 && resolvedUrlToFedId.has(tokenGatewayNorm))
  ) {
    return {
      status: 'mismatch',
      matchKind: null,
      matchedFederation: null,
      matchedGuardian: null,
      expectedFederations,
      unreachableMintUrls,
    };
  }

  // 5. At least one accepted mint could not be reached and token URL is different — cannot prove
  //    whether they share a federation.
  return {
    status: 'unverified',
    matchKind: null,
    matchedFederation: null,
    matchedGuardian: null,
    expectedFederations,
    unreachableMintUrls,
  };
}
