import { finalizeEvent, generateSecretKey, getEventHash, verifyEvent } from 'nostr-tools';
import * as nip44 from 'nostr-tools/nip44';
import {
  NOSTR_KINDS,
  normalizePubkey,
  parseOrderStepJson,
  serializeOrderStepPayload,
  type NostrEvent,
  type OrderStepEnvelope,
  type OrderStepPayload,
} from '@scruple-marketplace/shared';
import type { NostrSigner } from './signer';

export const NIP59_MAX_PAST_DRIFT_SECONDS = 2 * 24 * 60 * 60; // 2 days

export class UnsupportedRumorKindError extends Error {
  readonly rumorKind: unknown;

  constructor(rumorKind: unknown) {
    super(`Unsupported NIP-59 inner rumor kind: ${String(rumorKind)}.`);
    this.name = 'UnsupportedRumorKindError';
    this.rumorKind = rumorKind;
  }
}

export interface DirectMessage {
  id: string;
  wrapId: string;
  senderPubkey: string;
  recipientPubkey: string;
  peerPubkey: string;
  content: string;
  createdAt: number;
  outgoing: boolean;
}

export interface OrderStepEvent extends OrderStepEnvelope {
  wrapId: string;
  peerPubkey: string;
  outgoing: boolean;
}

export type UnwrappedGiftWrap =
  | { kind: 'dm'; message: DirectMessage }
  | { kind: 'order_step'; step: OrderStepEvent };

export interface DmWrapBundle {
  message: DirectMessage;
  recipientWrap: NostrEvent;
  selfWrap: NostrEvent | null;
  wraps: NostrEvent[];
}

export interface OrderStepWrapBundle {
  step: OrderStepEvent;
  counterpartyWrap: NostrEvent;
  selfWrap: NostrEvent | null;
  wraps: NostrEvent[];
}

export interface WrapOptions {
  /** Attach NIP-70 `["-"]` tag to outer gift wrap when true (default false). */
  protect?: boolean;
  /** Also create a self-addressed copy wrap for the sender (default true). */
  includeSelfCopy?: boolean;
}

interface UnsignedRumor {
  id: string;
  kind: number;
  pubkey: string;
  created_at: number;
  tags: string[][];
  content: string;
}

/**
 * NIP-59 timestamp fuzzing: returns a randomized Unix timestamp strictly in the
 * past within `[nowSec - 2 days, nowSec]` so relay future-drift checks pass.
 */
export function randomNip59Timestamp(nowSec = Math.floor(Date.now() / 1000)): number {
  const offset = Math.floor(Math.random() * (NIP59_MAX_PAST_DRIFT_SECONDS + 1));
  return Math.max(1577836800, nowSec - offset);
}

function isStringTagMatrix(tags: unknown): tags is string[][] {
  if (!Array.isArray(tags)) return false;
  return tags.every(
    (tag) => Array.isArray(tag) && tag.every((entry) => typeof entry === 'string'),
  );
}

function verifyNostrEventStrict(event: NostrEvent): boolean {
  try {
    const clean: NostrEvent = {
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags.map((t) => [...t]),
      content: event.content,
      sig: event.sig,
    };
    return getEventHash(clean) === clean.id && verifyEvent(clean) === true;
  } catch {
    return false;
  }
}

function isSealCandidate(value: unknown): value is NostrEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ev = value as Record<string, unknown>;
  return (
    ev.kind === NOSTR_KINDS.SEAL &&
    typeof ev.id === 'string' &&
    typeof ev.pubkey === 'string' &&
    typeof ev.sig === 'string' &&
    typeof ev.content === 'string' &&
    typeof ev.created_at === 'number' &&
    Number.isSafeInteger(ev.created_at) &&
    isStringTagMatrix(ev.tags)
  );
}

function wrapSealInGiftWrap(
  seal: NostrEvent,
  targetPubkey: string,
  options?: WrapOptions,
): NostrEvent {
  const ephemeralSk = generateSecretKey();
  const conversationKey = nip44.v2.utils.getConversationKey(ephemeralSk, targetPubkey);
  const encryptedSeal = nip44.v2.encrypt(JSON.stringify(seal), conversationKey);

  const tags: string[][] = [];
  if (options?.protect) {
    tags.push(['-']);
  }
  tags.push(['p', targetPubkey]);

  return finalizeEvent(
    {
      kind: NOSTR_KINDS.GIFT_WRAP,
      created_at: randomNip59Timestamp(),
      tags,
      content: encryptedSeal,
    },
    ephemeralSk,
  ) as NostrEvent;
}

async function sealAndWrapRumorForPair(
  signer: NostrSigner,
  normSender: string,
  normRecipient: string,
  rumor: UnsignedRumor,
  options?: WrapOptions,
): Promise<{ recipientWrap: NostrEvent; selfWrap: NostrEvent | null; wraps: NostrEvent[] }> {
  const serializedRumor = JSON.stringify(rumor);

  // 1. Seal & gift-wrap for the counterparty/recipient
  const encryptedForRecipient = await signer.nip44Encrypt(normRecipient, serializedRumor);
  const recipientSeal = await signer.signEvent({
    kind: NOSTR_KINDS.SEAL,
    created_at: randomNip59Timestamp(),
    tags: [],
    content: encryptedForRecipient,
  });
  const recipientWrap = wrapSealInGiftWrap(recipientSeal, normRecipient, options);

  // 2. Self-copy seal & gift-wrap (skip duplicate if addressing self or explicitly disabled)
  let selfWrap: NostrEvent | null = null;
  if (options?.includeSelfCopy !== false && normRecipient !== normSender) {
    const encryptedForSelf = await signer.nip44Encrypt(normSender, serializedRumor);
    const selfSeal = await signer.signEvent({
      kind: NOSTR_KINDS.SEAL,
      created_at: randomNip59Timestamp(),
      tags: [],
      content: encryptedForSelf,
    });
    selfWrap = wrapSealInGiftWrap(selfSeal, normSender, options);
  }

  return {
    recipientWrap,
    selfWrap,
    wraps: selfWrap ? [recipientWrap, selfWrap] : [recipientWrap],
  };
}

/**
 * Create NIP-17 / NIP-59 gift wraps (`kind: 1059` -> `kind: 13` -> `kind: 14`)
 * for a private direct message to `recipientPubkey` plus a self-copy to `myPubkey`.
 */
export async function createDmWraps(
  signer: NostrSigner,
  myPubkey: string,
  recipientPubkey: string,
  content: string,
  createdAt?: number,
  options?: WrapOptions,
): Promise<DmWrapBundle> {
  if (!signer.supportsNip44) {
    throw new Error(
      'Active Nostr signer does not support NIP-44 encryption (required for private messages).',
    );
  }

  const normSender = normalizePubkey(myPubkey);
  if (!normSender) throw new Error('Invalid sender public key.');
  const normRecipient = normalizePubkey(recipientPubkey);
  if (!normRecipient) throw new Error('Invalid recipient public key.');
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Message content cannot be empty.');
  }

  const rumorCreatedAt = createdAt ?? Math.floor(Date.now() / 1000);
  const rumorBase = {
    kind: NOSTR_KINDS.PRIVATE_DM,
    pubkey: normSender,
    created_at: rumorCreatedAt,
    tags: [['p', normRecipient]],
    content,
  };
  const rumorId = getEventHash(rumorBase);
  const rumor: UnsignedRumor = { ...rumorBase, id: rumorId };

  const { recipientWrap, selfWrap, wraps } = await sealAndWrapRumorForPair(
    signer,
    normSender,
    normRecipient,
    rumor,
    options,
  );

  const message: DirectMessage = {
    id: rumorId,
    wrapId: selfWrap ? selfWrap.id : recipientWrap.id,
    senderPubkey: normSender,
    recipientPubkey: normRecipient,
    peerPubkey: normRecipient,
    content,
    createdAt: rumorCreatedAt,
    outgoing: true,
  };

  return {
    message,
    recipientWrap,
    selfWrap,
    wraps,
  };
}

/**
 * Create NIP-59 gift wraps (`kind: 1059` -> `kind: 13` -> `kind: 1420`) for a
 * private structured order step sent to `counterpartyPubkey` plus a self-copy to `myPubkey`.
 */
export async function createOrderStepWraps(
  signer: NostrSigner,
  myPubkey: string,
  counterpartyPubkey: string,
  stepPayload: OrderStepPayload,
  createdAt?: number,
  options?: WrapOptions,
): Promise<OrderStepWrapBundle> {
  if (!signer.supportsNip44) {
    throw new Error(
      'Active Nostr signer does not support NIP-44 encryption (required for private orders).',
    );
  }

  const normSender = normalizePubkey(myPubkey);
  if (!normSender) throw new Error('Invalid sender public key.');
  const normCounterparty = normalizePubkey(counterpartyPubkey);
  if (!normCounterparty) throw new Error('Invalid counterparty public key.');

  // Strictly validate & canonicalize order step payload before encrypting
  const serializedContent = serializeOrderStepPayload(stepPayload);
  const canonicalPayload = parseOrderStepJson(serializedContent);
  if (!canonicalPayload) {
    throw new Error('Order step payload failed validation.');
  }

  const rumorCreatedAt = createdAt ?? Math.floor(Date.now() / 1000);
  const rumorBase = {
    kind: NOSTR_KINDS.ORDER_STEP,
    pubkey: normSender,
    created_at: rumorCreatedAt,
    tags: [
      ['p', normCounterparty],
      ['d', canonicalPayload.orderId],
    ],
    content: serializedContent,
  };
  const rumorId = getEventHash(rumorBase);
  const rumor: UnsignedRumor = { ...rumorBase, id: rumorId };

  const { recipientWrap, selfWrap, wraps } = await sealAndWrapRumorForPair(
    signer,
    normSender,
    normCounterparty,
    rumor,
    options,
  );

  const step: OrderStepEvent = {
    id: rumorId,
    wrapId: selfWrap ? selfWrap.id : recipientWrap.id,
    senderPubkey: normSender,
    recipientPubkey: normCounterparty,
    peerPubkey: normCounterparty,
    createdAt: rumorCreatedAt,
    payload: canonicalPayload,
    outgoing: true,
  };

  return {
    step,
    counterpartyWrap: recipientWrap,
    selfWrap,
    wraps,
  };
}

/**
 * Cryptographically verify and unwrap a NIP-59 `kind: 1059` gift wrap into either
 * a `DirectMessage` (`kind: 14`) or an `OrderStepEvent` (`kind: 1420`).
 *
 * Enforces:
 * 1. Outer `kind: 1059` Schnorr signature + canonical hash.
 * 2. Inner `kind: 13` seal kind + Schnorr signature + canonical hash.
 * 3. Inner rumor anti-impersonation (`rumor.pubkey === seal.pubkey`).
 * 4. Canonical rumor hash (`rumor.id === getEventHash(...)` when present).
 * 5. Local user participation (`rumor.pubkey === myPubkey` or `#p` includes `myPubkey`).
 */
export async function unwrapGiftWrap(
  signer: NostrSigner,
  wrap: NostrEvent,
  myPubkey: string,
): Promise<UnwrappedGiftWrap> {
  if (!signer.supportsNip44) {
    throw new Error(
      'Active Nostr signer does not support NIP-44 decryption (required for private orders and messages).',
    );
  }

  const normMyPubkey = normalizePubkey(myPubkey);
  if (!normMyPubkey) throw new Error('Invalid local public key.');

  if (!wrap || wrap.kind !== NOSTR_KINDS.GIFT_WRAP) {
    throw new Error(
      `Unexpected gift wrap kind ${String(wrap?.kind)}; expected ${NOSTR_KINDS.GIFT_WRAP}.`,
    );
  }
  if (!verifyNostrEventStrict(wrap)) {
    throw new Error('Gift wrap event failed Schnorr signature or hash verification.');
  }

  // Layer 1: Decrypt outer gift wrap -> inner kind: 13 seal
  const sealJson = await signer.nip44Decrypt(wrap.pubkey, wrap.content);
  let parsedSeal: unknown;
  try {
    parsedSeal = JSON.parse(sealJson);
  } catch {
    throw new Error('Failed to parse decrypted NIP-59 seal JSON.');
  }
  if (!isSealCandidate(parsedSeal)) {
    throw new Error('Decrypted NIP-59 seal has an invalid event shape or kind.');
  }
  if (!verifyNostrEventStrict(parsedSeal)) {
    throw new Error('Decrypted NIP-59 seal failed Schnorr signature or hash verification.');
  }

  const sealPubkey = normalizePubkey(parsedSeal.pubkey);
  if (!sealPubkey) {
    throw new Error('Decrypted NIP-59 seal has an invalid pubkey.');
  }

  // Layer 2: Decrypt inner seal -> unsigned inner rumor (kind 14 or 1420)
  const rumorJson = await signer.nip44Decrypt(sealPubkey, parsedSeal.content);
  let parsedRumor: unknown;
  try {
    parsedRumor = JSON.parse(rumorJson);
  } catch {
    throw new Error('Failed to parse decrypted NIP-59 rumor JSON.');
  }
  if (!parsedRumor || typeof parsedRumor !== 'object' || Array.isArray(parsedRumor)) {
    throw new Error('Decrypted NIP-59 rumor is not a JSON object.');
  }

  const rawRumor = parsedRumor as Record<string, unknown>;
  const rumorKind = rawRumor.kind;
  if (rumorKind !== NOSTR_KINDS.PRIVATE_DM && rumorKind !== NOSTR_KINDS.ORDER_STEP) {
    throw new UnsupportedRumorKindError(rumorKind);
  }

  if (
    typeof rawRumor.content !== 'string' ||
    typeof rawRumor.created_at !== 'number' ||
    !Number.isSafeInteger(rawRumor.created_at) ||
    !isStringTagMatrix(rawRumor.tags)
  ) {
    throw new Error('Decrypted NIP-59 rumor has an invalid structure.');
  }

  // Anti-impersonation check: rumor.pubkey MUST equal seal.pubkey
  const rumorPubkey = normalizePubkey(rawRumor.pubkey);
  if (!rumorPubkey || rumorPubkey !== sealPubkey) {
    throw new Error('NIP-59 rumor pubkey does not match seal author pubkey.');
  }

  // Canonical event hash verification
  const computedId = getEventHash({
    kind: rumorKind,
    pubkey: rumorPubkey,
    created_at: rawRumor.created_at,
    tags: rawRumor.tags,
    content: rawRumor.content,
  });
  if (typeof rawRumor.id === 'string' && rawRumor.id.length > 0 && rawRumor.id !== computedId) {
    throw new Error('NIP-59 rumor id does not match canonical event hash.');
  }

  // Participant check
  const pTagPubkeys: string[] = [];
  for (const tag of rawRumor.tags) {
    if (tag.length >= 2 && tag[0] === 'p') {
      const pk = normalizePubkey(tag[1]);
      if (pk) pTagPubkeys.push(pk);
    }
  }
  const isParticipant = rumorPubkey === normMyPubkey || pTagPubkeys.includes(normMyPubkey);
  if (!isParticipant) {
    throw new Error('Decrypted NIP-59 rumor does not involve the local user.');
  }

  const outgoing = rumorPubkey === normMyPubkey;
  const recipientPubkey = outgoing
    ? (pTagPubkeys.find((pk) => pk !== normMyPubkey) ?? normMyPubkey)
    : normMyPubkey;
  const peerPubkey = outgoing ? recipientPubkey : rumorPubkey;

  if (rumorKind === NOSTR_KINDS.PRIVATE_DM) {
    return {
      kind: 'dm',
      message: {
        id: computedId,
        wrapId: wrap.id,
        senderPubkey: rumorPubkey,
        recipientPubkey,
        peerPubkey,
        content: rawRumor.content,
        createdAt: rawRumor.created_at,
        outgoing,
      },
    };
  }

  const payload = parseOrderStepJson(rawRumor.content);
  if (!payload) {
    throw new Error('Decrypted kind: 1420 order step failed schema validation.');
  }

  return {
    kind: 'order_step',
    step: {
      id: computedId,
      wrapId: wrap.id,
      senderPubkey: rumorPubkey,
      recipientPubkey,
      peerPubkey,
      createdAt: rawRumor.created_at,
      payload,
      outgoing,
    },
  };
}
