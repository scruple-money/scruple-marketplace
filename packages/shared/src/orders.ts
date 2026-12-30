import {
  extractScashToken,
  summarizeScashToken,
  validateBearerScashToken,
  type DecodedScashSummary,
} from './ecash.js';
import {
  isListingType,
  isScrupleRail,
  isValidMediaUrl,
  isValidMintUrl,
  listingAddressTag,
  parseListingAddressTag,
  type ListingType,
  type ScrupleRail,
  type ValidationResult,
} from './marketplace.js';
import {
  NOSTR_KINDS,
  normalizePubkey,
  type UnsignedEventTemplate,
} from './nostr.js';
import { formatPriceXsl, isHex64, parseScrupleAddress } from './scruple-address.js';

export const ORDER_STEP_TYPES = [
  'order_created',
  'order_accepted',
  'order_declined',
  'payment_sent',
  'payment_confirmed',
  'order_fulfilled',
  'order_completed',
  'order_cancelled',
  'order_note',
] as const;
export type OrderStepType = (typeof ORDER_STEP_TYPES)[number];

export const ORDER_STATUSES = [
  'requested',
  'accepted',
  'payment_sent',
  'payment_confirmed',
  'fulfilled',
  'completed',
  'declined',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type OrderAction =
  | 'accept'
  | 'decline'
  | 'send_payment'
  | 'confirm_payment'
  | 'fulfill'
  | 'complete'
  | 'cancel'
  | 'note'
  | 'publish_receipt'
  | 'leave_review';

export interface ShippingAddress {
  recipientName: string;
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
  country: string;
  phone?: string;
  instructions?: string;
}

export interface OrderStepCreated {
  type: 'order_created';
  orderId: string;
  listingAddress: string;
  listingSlug: string;
  listingTitle: string;
  listingType: ListingType;
  merchantPubkey: string;
  quantity: number;
  unitPriceGrains: number;
  shippingGrains: number;
  totalGrains: number;
  rail: ScrupleRail;
  shippingZoneId?: string;
  shippingZoneName?: string;
  shippingAddress?: ShippingAddress;
  projectBrief?: string;
  buyerNote?: string;
}

export interface OrderStepAccepted {
  type: 'order_accepted';
  orderId: string;
  rail?: ScrupleRail;
  paymentAddress?: string;
  ecashMintUrl?: string;
  ecashMints?: string[];
  estimatedFulfillment?: string;
  merchantNote?: string;
}

export interface OrderStepDeclined {
  type: 'order_declined';
  orderId: string;
  reason?: string;
}

export interface OrderStepPaymentSent {
  type: 'payment_sent';
  orderId: string;
  rail: ScrupleRail;
  amountGrains?: number;
  txid?: string;
  ecashToken?: string;
  note?: string;
}

export interface OrderStepPaymentConfirmed {
  type: 'payment_confirmed';
  orderId: string;
  rail?: ScrupleRail;
  txid?: string;
  confirmations?: number;
  note?: string;
}

export interface OrderStepFulfilled {
  type: 'order_fulfilled';
  orderId: string;
  carrier?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  deliveryUrl?: string;
  deliveryNotes?: string;
}

export interface OrderStepCompleted {
  type: 'order_completed';
  orderId: string;
  note?: string;
}

export interface OrderStepCancelled {
  type: 'order_cancelled';
  orderId: string;
  reason?: string;
}

export interface OrderStepNote {
  type: 'order_note';
  orderId: string;
  text: string;
}

export type OrderStepPayload =
  | OrderStepCreated
  | OrderStepAccepted
  | OrderStepDeclined
  | OrderStepPaymentSent
  | OrderStepPaymentConfirmed
  | OrderStepFulfilled
  | OrderStepCompleted
  | OrderStepCancelled
  | OrderStepNote;

export interface OrderStepEnvelope {
  /** Unique event / rumor identifier used for deterministic deduplication & ordering. */
  id: string;
  /** Verified sender pubkey from the decrypted NIP-59 inner rumor. */
  senderPubkey: string;
  /** Optional recipient pubkey from the rumor `p` tag. */
  recipientPubkey?: string;
  /** Unix timestamp in seconds. */
  createdAt: number;
  payload: OrderStepPayload;
}

export interface OrderTimelineEntry {
  id: string;
  senderPubkey: string;
  senderRole: 'buyer' | 'merchant';
  createdAt: number;
  payload: OrderStepPayload;
}

export interface OrderFulfillmentDetails {
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  deliveryUrl: string | null;
  deliveryNotes: string | null;
  fulfilledAt: number;
}

export interface DerivedOrder {
  orderId: string;
  status: OrderStatus;
  listingAddress: string;
  listingSlug: string;
  listingTitle: string;
  listingType: ListingType;
  buyerPubkey: string;
  merchantPubkey: string;
  viewerRole: 'buyer' | 'merchant' | 'observer';
  counterpartyPubkey: string | null;
  quantity: number;
  unitPriceGrains: number;
  shippingGrains: number;
  totalGrains: number;
  rail: ScrupleRail;
  shippingZoneId: string | null;
  shippingZoneName: string | null;
  shippingAddress: ShippingAddress | null;
  projectBrief: string | null;
  buyerNote: string | null;
  merchantPaymentAddress: string | null;
  merchantEcashMintUrl: string | null;
  merchantEcashMints: string[];
  estimatedFulfillment: string | null;
  paymentTxid: string | null;
  paymentEcashToken: string | null;
  paymentEcashSummary: DecodedScashSummary | null;
  paymentSentAt: number | null;
  paymentConfirmedAt: number | null;
  paymentConfirmations: number | null;
  fulfillment: OrderFulfillmentDetails | null;
  declineReason: string | null;
  cancelReason: string | null;
  cancelledBy: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  timeline: OrderTimelineEntry[];
  allowedActions: OrderAction[];
}

// ---------------------------------------------------------------------------
// Validators & Serialization
// ---------------------------------------------------------------------------

const ORDER_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

function isPositiveSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function isNonNegativeSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isHttpUrl(v: unknown): boolean {
  if (typeof v !== 'string' || !v.trim() || v.length > 2048) return false;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function validateShippingAddress(addr: unknown): ValidationResult {
  if (!addr || typeof addr !== 'object' || Array.isArray(addr)) {
    return { ok: false, error: 'shippingAddress must be an object.' };
  }
  const a = addr as Record<string, unknown>;
  for (const field of ['recipientName', 'line1', 'city', 'postalCode', 'country'] as const) {
    if (typeof a[field] !== 'string' || !a[field].trim()) {
      return { ok: false, error: `shippingAddress.${field} is required.` };
    }
  }
  for (const opt of ['line2', 'region', 'phone', 'instructions'] as const) {
    if (a[opt] !== undefined && typeof a[opt] !== 'string') {
      return { ok: false, error: `shippingAddress.${opt} must be a string.` };
    }
  }
  return { ok: true };
}

function sanitizeShippingAddress(addr: ShippingAddress): ShippingAddress {
  const out: ShippingAddress = {
    recipientName: addr.recipientName.trim(),
    line1: addr.line1.trim(),
    city: addr.city.trim(),
    postalCode: addr.postalCode.trim(),
    country: addr.country.trim(),
  };
  if (addr.line2?.trim()) out.line2 = addr.line2.trim();
  if (addr.region?.trim()) out.region = addr.region.trim();
  if (addr.phone?.trim()) out.phone = addr.phone.trim();
  if (addr.instructions?.trim()) out.instructions = addr.instructions.trim();
  return out;
}

export function isValidOrderId(value: unknown): value is string {
  return typeof value === 'string' && ORDER_ID_RE.test(value.trim());
}

export function validateOrderStepPayload(payload: unknown): ValidationResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Order step payload must be an object.' };
  }
  const p = payload as Record<string, unknown>;
  if (!isValidOrderId(p.orderId)) {
    return { ok: false, error: 'orderId must be 1–128 URL-safe characters.' };
  }

  switch (p.type) {
    case 'order_created': {
      const parsedCoord = parseListingAddressTag(p.listingAddress);
      if (!parsedCoord) {
        return {
          ok: false,
          error: 'order_created requires a valid listingAddress (30402:<pubkey>:<slug>).',
        };
      }
      const merchantPk = normalizePubkey(p.merchantPubkey);
      if (!merchantPk) {
        return { ok: false, error: 'order_created requires a valid merchantPubkey.' };
      }
      if (parsedCoord.pubkey !== merchantPk) {
        return {
          ok: false,
          error: 'order_created merchantPubkey must match listingAddress pubkey.',
        };
      }
      if (typeof p.listingSlug !== 'string' || !p.listingSlug.trim()) {
        return { ok: false, error: 'order_created requires listingSlug.' };
      }
      if (p.listingSlug.trim().toLowerCase() !== parsedCoord.slug) {
        return { ok: false, error: 'order_created listingSlug must match listingAddress slug.' };
      }
      if (typeof p.listingTitle !== 'string' || !p.listingTitle.trim()) {
        return { ok: false, error: 'order_created requires a non-empty listingTitle.' };
      }
      if (!isListingType(p.listingType)) {
        return { ok: false, error: 'order_created requires a valid listingType.' };
      }
      if (!isPositiveSafeInt(p.quantity)) {
        return { ok: false, error: 'order_created requires positive integer quantity.' };
      }
      if (!isPositiveSafeInt(p.unitPriceGrains)) {
        return { ok: false, error: 'order_created requires positive integer unitPriceGrains.' };
      }
      if (!isNonNegativeSafeInt(p.shippingGrains)) {
        return { ok: false, error: 'order_created requires non-negative integer shippingGrains.' };
      }
      if (!isPositiveSafeInt(p.totalGrains)) {
        return { ok: false, error: 'order_created requires positive integer totalGrains.' };
      }
      const expectedTotal =
        BigInt(p.unitPriceGrains) * BigInt(p.quantity) + BigInt(p.shippingGrains);
      if (expectedTotal !== BigInt(p.totalGrains)) {
        return {
          ok: false,
          error: `order_created totalGrains (${p.totalGrains}) does not match unitPriceGrains * quantity + shippingGrains (${expectedTotal}).`,
        };
      }
      if (!isScrupleRail(p.rail)) {
        return {
          ok: false,
          error: 'order_created requires rail ("xsl-ecash" or "xsl-l1").',
        };
      }
      if (p.shippingAddress !== undefined) {
        const addrRes = validateShippingAddress(p.shippingAddress);
        if (!addrRes.ok) return addrRes;
      }
      if (p.shippingZoneId !== undefined && typeof p.shippingZoneId !== 'string') {
        return { ok: false, error: 'shippingZoneId must be a string.' };
      }
      if (p.shippingZoneName !== undefined && typeof p.shippingZoneName !== 'string') {
        return { ok: false, error: 'shippingZoneName must be a string.' };
      }
      if (p.projectBrief !== undefined && typeof p.projectBrief !== 'string') {
        return { ok: false, error: 'projectBrief must be a string.' };
      }
      if (p.buyerNote !== undefined && typeof p.buyerNote !== 'string') {
        return { ok: false, error: 'buyerNote must be a string.' };
      }
      return { ok: true };
    }

    case 'order_accepted': {
      if (p.rail !== undefined && !isScrupleRail(p.rail)) {
        return { ok: false, error: 'order_accepted rail must be "xsl-ecash" or "xsl-l1".' };
      }
      if (p.paymentAddress !== undefined && p.paymentAddress !== '') {
        if (typeof p.paymentAddress !== 'string' || !parseScrupleAddress(p.paymentAddress).ok) {
          return { ok: false, error: 'order_accepted paymentAddress must be a valid Scruple address.' };
        }
      }
      if (p.rail === 'xsl-l1') {
        if (typeof p.paymentAddress !== 'string' || !parseScrupleAddress(p.paymentAddress).ok) {
          return {
            ok: false,
            error: 'order_accepted for on-chain (xsl-l1) requires a valid Scruple paymentAddress.',
          };
        }
      }
      if (p.ecashMintUrl !== undefined && p.ecashMintUrl !== '') {
        if (!isValidMintUrl(p.ecashMintUrl)) {
          return { ok: false, error: 'order_accepted ecashMintUrl must be a valid mint URL.' };
        }
      }
      if (p.ecashMints !== undefined) {
        if (!Array.isArray(p.ecashMints)) {
          return { ok: false, error: 'order_accepted ecashMints must be an array of mint URLs.' };
        }
        for (const mint of p.ecashMints) {
          if (!isValidMintUrl(mint)) {
            return {
              ok: false,
              error: `order_accepted ecashMints contains invalid mint URL: ${String(mint)}.`,
            };
          }
        }
      }
      if (p.estimatedFulfillment !== undefined && typeof p.estimatedFulfillment !== 'string') {
        return { ok: false, error: 'estimatedFulfillment must be a string.' };
      }
      if (p.merchantNote !== undefined && typeof p.merchantNote !== 'string') {
        return { ok: false, error: 'merchantNote must be a string.' };
      }
      return { ok: true };
    }

    case 'order_declined': {
      if (p.reason !== undefined && typeof p.reason !== 'string') {
        return { ok: false, error: 'reason must be a string.' };
      }
      return { ok: true };
    }

    case 'payment_sent': {
      if (!isScrupleRail(p.rail)) {
        return { ok: false, error: 'payment_sent requires rail ("xsl-ecash" or "xsl-l1").' };
      }
      if (p.amountGrains !== undefined && !isPositiveSafeInt(p.amountGrains)) {
        return { ok: false, error: 'payment_sent amountGrains must be a positive safe integer.' };
      }
      if (p.rail === 'xsl-l1') {
        if (typeof p.txid !== 'string' || !isHex64(p.txid.trim())) {
          return { ok: false, error: 'xsl-l1 payment_sent requires a 64-character hex txid.' };
        }
        if (p.ecashToken !== undefined) {
          if (typeof p.ecashToken !== 'string') {
            return { ok: false, error: 'ecashToken must be a string.' };
          }
          const extracted = extractScashToken(p.ecashToken);
          if (!extracted || !validateBearerScashToken(extracted).ok) {
            return { ok: false, error: 'ecashToken must be a valid bearer scashA... token.' };
          }
        }
      } else {
        if (typeof p.ecashToken !== 'string') {
          return { ok: false, error: 'xsl-ecash payment_sent requires a valid scashA... ecashToken.' };
        }
        const extracted = extractScashToken(p.ecashToken);
        if (!extracted) {
          return {
            ok: false,
            error: 'xsl-ecash payment_sent requires a valid scashA... ecashToken.',
          };
        }
        const bearerCheck = validateBearerScashToken(extracted);
        if (!bearerCheck.ok) {
          return {
            ok: false,
            error: `xsl-ecash payment_sent ecashToken is invalid: ${bearerCheck.error}`,
          };
        }
        if (p.txid !== undefined && (typeof p.txid !== 'string' || !isHex64(p.txid.trim()))) {
          return { ok: false, error: 'txid must be a 64-character hex string.' };
        }
      }
      if (p.note !== undefined && typeof p.note !== 'string') {
        return { ok: false, error: 'note must be a string.' };
      }
      return { ok: true };
    }

    case 'payment_confirmed': {
      if (p.rail !== undefined && !isScrupleRail(p.rail)) {
        return { ok: false, error: 'payment_confirmed rail must be "xsl-ecash" or "xsl-l1".' };
      }
      if (p.txid !== undefined && (typeof p.txid !== 'string' || !isHex64(p.txid.trim()))) {
        return { ok: false, error: 'payment_confirmed txid must be a 64-character hex string.' };
      }
      if (p.confirmations !== undefined && !isNonNegativeSafeInt(p.confirmations)) {
        return { ok: false, error: 'confirmations must be a non-negative integer.' };
      }
      if (p.note !== undefined && typeof p.note !== 'string') {
        return { ok: false, error: 'note must be a string.' };
      }
      return { ok: true };
    }

    case 'order_fulfilled': {
      if (p.carrier !== undefined && typeof p.carrier !== 'string') {
        return { ok: false, error: 'carrier must be a string.' };
      }
      if (p.trackingNumber !== undefined && typeof p.trackingNumber !== 'string') {
        return { ok: false, error: 'trackingNumber must be a string.' };
      }
      if (p.trackingUrl !== undefined && p.trackingUrl !== '' && !isHttpUrl(p.trackingUrl)) {
        return { ok: false, error: 'trackingUrl must be a valid http(s) URL.' };
      }
      if (p.deliveryUrl !== undefined && p.deliveryUrl !== '' && !isValidMediaUrl(p.deliveryUrl)) {
        return { ok: false, error: 'deliveryUrl must be a valid http(s) or /media/ URL.' };
      }
      if (p.deliveryNotes !== undefined && typeof p.deliveryNotes !== 'string') {
        return { ok: false, error: 'deliveryNotes must be a string.' };
      }
      return { ok: true };
    }

    case 'order_completed': {
      if (p.note !== undefined && typeof p.note !== 'string') {
        return { ok: false, error: 'note must be a string.' };
      }
      return { ok: true };
    }

    case 'order_cancelled': {
      if (p.reason !== undefined && typeof p.reason !== 'string') {
        return { ok: false, error: 'reason must be a string.' };
      }
      return { ok: true };
    }

    case 'order_note': {
      if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 4_000) {
        return { ok: false, error: 'order_note requires non-empty text (up to 4,000 chars).' };
      }
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown order step type: ${String(p.type)}.` };
  }
}

/** Parse and normalize an `OrderStepPayload` from JSON string or raw object. */
export function parseOrderStepJson(raw: string | unknown): OrderStepPayload | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const valid = validateOrderStepPayload(obj);
  if (!valid.ok) return null;

  const p = obj as Record<string, unknown>;
  const orderId = (p.orderId as string).trim();

  switch (p.type as OrderStepType) {
    case 'order_created': {
      const parsedCoord = parseListingAddressTag(p.listingAddress)!;
      const out: OrderStepCreated = {
        type: 'order_created',
        orderId,
        listingAddress: listingAddressTag(parsedCoord.pubkey, parsedCoord.slug),
        listingSlug: parsedCoord.slug,
        listingTitle: (p.listingTitle as string).trim(),
        listingType: p.listingType as ListingType,
        merchantPubkey: parsedCoord.pubkey,
        quantity: p.quantity as number,
        unitPriceGrains: p.unitPriceGrains as number,
        shippingGrains: p.shippingGrains as number,
        totalGrains: p.totalGrains as number,
        rail: p.rail as ScrupleRail,
      };
      if (typeof p.shippingZoneId === 'string' && p.shippingZoneId.trim()) {
        out.shippingZoneId = p.shippingZoneId.trim().toLowerCase();
      }
      if (typeof p.shippingZoneName === 'string' && p.shippingZoneName.trim()) {
        out.shippingZoneName = p.shippingZoneName.trim();
      }
      if (p.shippingAddress) {
        out.shippingAddress = sanitizeShippingAddress(p.shippingAddress as ShippingAddress);
      }
      if (typeof p.projectBrief === 'string' && p.projectBrief.trim()) {
        out.projectBrief = p.projectBrief.trim();
      }
      if (typeof p.buyerNote === 'string' && p.buyerNote.trim()) {
        out.buyerNote = p.buyerNote.trim();
      }
      return out;
    }

    case 'order_accepted': {
      const out: OrderStepAccepted = { type: 'order_accepted', orderId };
      if (isScrupleRail(p.rail)) out.rail = p.rail;
      if (typeof p.paymentAddress === 'string' && p.paymentAddress.trim()) {
        const parsed = parseScrupleAddress(p.paymentAddress);
        if (parsed.ok) out.paymentAddress = parsed.address;
      }
      if (typeof p.ecashMintUrl === 'string' && p.ecashMintUrl.trim()) {
        out.ecashMintUrl = p.ecashMintUrl.trim().replace(/\/+$/, '');
      }
      if (Array.isArray(p.ecashMints)) {
        const cleanMints = Array.from(
          new Set(
            p.ecashMints
              .filter((m): m is string => typeof m === 'string' && isValidMintUrl(m))
              .map((m) => m.trim().replace(/\/+$/, '')),
          ),
        );
        if (cleanMints.length > 0) {
          out.ecashMints = cleanMints;
        }
      }
      if (typeof p.estimatedFulfillment === 'string' && p.estimatedFulfillment.trim()) {
        out.estimatedFulfillment = p.estimatedFulfillment.trim();
      }
      if (typeof p.merchantNote === 'string' && p.merchantNote.trim()) {
        out.merchantNote = p.merchantNote.trim();
      }
      return out;
    }

    case 'order_declined': {
      const out: OrderStepDeclined = { type: 'order_declined', orderId };
      if (typeof p.reason === 'string' && p.reason.trim()) {
        out.reason = p.reason.trim();
      }
      return out;
    }

    case 'payment_sent': {
      const out: OrderStepPaymentSent = {
        type: 'payment_sent',
        orderId,
        rail: p.rail as ScrupleRail,
      };
      if (isPositiveSafeInt(p.amountGrains)) out.amountGrains = p.amountGrains;
      if (typeof p.txid === 'string' && p.txid.trim()) {
        out.txid = p.txid.trim().toLowerCase();
      }
      if (typeof p.ecashToken === 'string') {
        const extracted = extractScashToken(p.ecashToken);
        if (extracted) out.ecashToken = extracted;
      }
      if (typeof p.note === 'string' && p.note.trim()) {
        out.note = p.note.trim();
      }
      return out;
    }

    case 'payment_confirmed': {
      const out: OrderStepPaymentConfirmed = { type: 'payment_confirmed', orderId };
      if (isScrupleRail(p.rail)) out.rail = p.rail;
      if (typeof p.txid === 'string' && p.txid.trim()) {
        out.txid = p.txid.trim().toLowerCase();
      }
      if (isNonNegativeSafeInt(p.confirmations)) out.confirmations = p.confirmations;
      if (typeof p.note === 'string' && p.note.trim()) {
        out.note = p.note.trim();
      }
      return out;
    }

    case 'order_fulfilled': {
      const out: OrderStepFulfilled = { type: 'order_fulfilled', orderId };
      if (typeof p.carrier === 'string' && p.carrier.trim()) out.carrier = p.carrier.trim();
      if (typeof p.trackingNumber === 'string' && p.trackingNumber.trim()) {
        out.trackingNumber = p.trackingNumber.trim();
      }
      if (typeof p.trackingUrl === 'string' && p.trackingUrl.trim()) {
        out.trackingUrl = p.trackingUrl.trim();
      }
      if (typeof p.deliveryUrl === 'string' && p.deliveryUrl.trim()) {
        out.deliveryUrl = p.deliveryUrl.trim();
      }
      if (typeof p.deliveryNotes === 'string' && p.deliveryNotes.trim()) {
        out.deliveryNotes = p.deliveryNotes.trim();
      }
      return out;
    }

    case 'order_completed': {
      const out: OrderStepCompleted = { type: 'order_completed', orderId };
      if (typeof p.note === 'string' && p.note.trim()) out.note = p.note.trim();
      return out;
    }

    case 'order_cancelled': {
      const out: OrderStepCancelled = { type: 'order_cancelled', orderId };
      if (typeof p.reason === 'string' && p.reason.trim()) out.reason = p.reason.trim();
      return out;
    }

    case 'order_note': {
      return {
        type: 'order_note',
        orderId,
        text: (p.text as string).trim(),
      };
    }
  }
}

export function serializeOrderStepPayload(payload: OrderStepPayload): string {
  const valid = validateOrderStepPayload(payload);
  if (!valid.ok) throw new Error(valid.error);
  const normalized = parseOrderStepJson(payload);
  if (!normalized) throw new Error('Failed to normalize order step payload.');
  return JSON.stringify(normalized);
}

/**
 * Build an unsigned private `kind: 1420` order step rumor template for NIP-59 gift-wrapping
 * (`kind: 13` seal -> `kind: 1059` gift wrap).
 */
export function buildOrderStepRumorTemplate(input: {
  recipientPubkey: string;
  payload: OrderStepPayload;
  createdAt?: number;
}): UnsignedEventTemplate {
  const recipient = normalizePubkey(input.recipientPubkey);
  if (!recipient) {
    throw new Error('recipientPubkey must be a valid Nostr pubkey.');
  }
  const content = serializeOrderStepPayload(input.payload);
  return {
    kind: NOSTR_KINDS.ORDER_STEP,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: [
      ['p', recipient],
      ['d', input.payload.orderId.trim()],
    ],
    content,
  };
}

// ---------------------------------------------------------------------------
// Deterministic Order State Machine Reducer
// ---------------------------------------------------------------------------

function computeAllowedActions(
  status: OrderStatus,
  viewerRole: 'buyer' | 'merchant' | 'observer',
): OrderAction[] {
  if (viewerRole === 'observer') return [];

  if (viewerRole === 'merchant') {
    switch (status) {
      case 'requested':
        return ['accept', 'decline', 'note'];
      case 'accepted':
        return ['confirm_payment', 'cancel', 'note'];
      case 'payment_sent':
        return ['confirm_payment', 'fulfill', 'note'];
      case 'payment_confirmed':
        return ['fulfill', 'note'];
      case 'fulfilled':
        return ['note'];
      case 'completed':
        return ['publish_receipt', 'note'];
      case 'declined':
      case 'cancelled':
        return ['note'];
    }
  }

  // viewerRole === 'buyer'
  switch (status) {
    case 'requested':
      return ['cancel', 'note'];
    case 'accepted':
      return ['send_payment', 'cancel', 'note'];
    case 'payment_sent':
      return ['note'];
    case 'payment_confirmed':
      return ['note'];
    case 'fulfilled':
      return ['complete', 'note'];
    case 'completed':
      return ['publish_receipt', 'leave_review', 'note'];
    case 'declined':
    case 'cancelled':
      return ['note'];
  }
}

const ORDER_STEP_TIEBREAK_RANK: Record<OrderStepType, number> = {
  order_created: 0,
  order_accepted: 1,
  order_declined: 2,
  payment_sent: 3,
  payment_confirmed: 4,
  order_fulfilled: 5,
  order_completed: 6,
  order_cancelled: 7,
  order_note: 8,
};

/**
 * Deterministically fold a list of decrypted NIP-59 `kind: 1420` order steps for a single
 * `orderId` into a `DerivedOrder` snapshot, strictly enforcing participant roles and valid
 * state transitions. Returns `null` if no valid `order_created` step exists.
 */
export function reduceOrderTimeline(
  steps: readonly OrderStepEnvelope[],
  viewerPubkey?: string | null,
): DerivedOrder | null {
  if (!Array.isArray(steps) || steps.length === 0) return null;

  // Deduplicate by step id and sort deterministically (createdAt ASC, causal step rank ASC, id ASC)
  const dedupedMap = new Map<string, OrderStepEnvelope>();
  for (const raw of steps) {
    if (!raw || typeof raw.id !== 'string' || !raw.id) continue;
    const sender = normalizePubkey(raw.senderPubkey);
    if (!sender) continue;
    const normalizedPayload = parseOrderStepJson(raw.payload);
    if (!normalizedPayload) continue;
    if (!dedupedMap.has(raw.id)) {
      dedupedMap.set(raw.id, {
        ...raw,
        senderPubkey: sender,
        payload: normalizedPayload,
      });
    }
  }

  const ordered = Array.from(dedupedMap.values()).sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    const rankDiff =
      ORDER_STEP_TIEBREAK_RANK[a.payload.type] - ORDER_STEP_TIEBREAK_RANK[b.payload.type];
    if (rankDiff !== 0) return rankDiff;
    return a.id.localeCompare(b.id);
  });

  const createdEnv = ordered.find((e) => e.payload.type === 'order_created');
  if (!createdEnv || createdEnv.payload.type !== 'order_created') {
    return null;
  }

  const init = createdEnv.payload;
  const buyerPubkey = createdEnv.senderPubkey;
  const merchantPubkey = init.merchantPubkey;
  if (buyerPubkey === merchantPubkey) {
    return null;
  }

  const normViewer = viewerPubkey ? normalizePubkey(viewerPubkey) : null;
  const viewerRole: 'buyer' | 'merchant' | 'observer' =
    normViewer === buyerPubkey
      ? 'buyer'
      : normViewer === merchantPubkey
        ? 'merchant'
        : 'observer';
  const counterpartyPubkey =
    viewerRole === 'buyer'
      ? merchantPubkey
      : viewerRole === 'merchant'
        ? buyerPubkey
        : null;

  let status: OrderStatus = 'requested';
  let rail: ScrupleRail = init.rail;
  let merchantPaymentAddress: string | null = null;
  let merchantEcashMintUrl: string | null = null;
  let merchantEcashMints: string[] = [];
  let estimatedFulfillment: string | null = null;
  let paymentTxid: string | null = null;
  let paymentEcashToken: string | null = null;
  let paymentEcashSummary: DecodedScashSummary | null = null;
  let paymentSentAt: number | null = null;
  let paymentConfirmedAt: number | null = null;
  let paymentConfirmations: number | null = null;
  let fulfillment: OrderFulfillmentDetails | null = null;
  let declineReason: string | null = null;
  let cancelReason: string | null = null;
  let cancelledBy: string | null = null;
  let updatedAt = createdEnv.createdAt;
  let completedAt: number | null = null;

  const timeline: OrderTimelineEntry[] = [];

  for (const env of ordered) {
    if (env.payload.orderId !== init.orderId) continue;

    const isBuyer = env.senderPubkey === buyerPubkey;
    const isMerchant = env.senderPubkey === merchantPubkey;
    if (!isBuyer && !isMerchant) continue;

    const senderRole: 'buyer' | 'merchant' = isBuyer ? 'buyer' : 'merchant';
    const payload = env.payload;

    if (payload.type === 'order_created') {
      if (env.id !== createdEnv.id) continue;
      timeline.push({
        id: env.id,
        senderPubkey: env.senderPubkey,
        senderRole,
        createdAt: env.createdAt,
        payload,
      });
      continue;
    }

    if (payload.type === 'order_note') {
      timeline.push({
        id: env.id,
        senderPubkey: env.senderPubkey,
        senderRole,
        createdAt: env.createdAt,
        payload,
      });
      updatedAt = Math.max(updatedAt, env.createdAt);
      continue;
    }

    let accepted = false;

    switch (payload.type) {
      case 'order_accepted': {
        if (isMerchant && status === 'requested') {
          const effectiveRail: ScrupleRail = payload.rail ?? rail;
          // Privacy & settlement invariant: on-chain orders require the seller to supply
          // a fresh per-order receiving address at acceptance rather than reusing a static address.
          if (effectiveRail === 'xsl-l1' && !payload.paymentAddress) {
            break;
          }
          status = 'accepted';
          rail = effectiveRail;
          if (payload.paymentAddress) merchantPaymentAddress = payload.paymentAddress;
          const acceptedMints: string[] = [];
          if (payload.ecashMintUrl) acceptedMints.push(payload.ecashMintUrl);
          if (payload.ecashMints) {
            for (const m of payload.ecashMints) {
              if (!acceptedMints.includes(m)) acceptedMints.push(m);
            }
          }
          if (acceptedMints.length > 0) {
            merchantEcashMintUrl = acceptedMints[0]!;
            merchantEcashMints = acceptedMints;
          }
          if (payload.estimatedFulfillment) estimatedFulfillment = payload.estimatedFulfillment;
          accepted = true;
        }
        break;
      }

      case 'order_declined': {
        if (isMerchant && status === 'requested') {
          status = 'declined';
          declineReason = payload.reason ?? null;
          accepted = true;
        }
        break;
      }

      case 'payment_sent': {
        if (isBuyer && status === 'accepted' && payload.rail === rail) {
          status = 'payment_sent';
          rail = payload.rail;
          paymentTxid = payload.txid ?? paymentTxid;
          if (payload.ecashToken) {
            paymentEcashToken = payload.ecashToken;
            paymentEcashSummary = summarizeScashToken(payload.ecashToken);
          }
          paymentSentAt = env.createdAt;
          accepted = true;
        }
        break;
      }

      case 'payment_confirmed': {
        if (isMerchant && (status === 'payment_sent' || status === 'accepted')) {
          status = 'payment_confirmed';
          if (payload.rail) rail = payload.rail;
          if (payload.txid) paymentTxid = payload.txid;
          if (payload.confirmations !== undefined) paymentConfirmations = payload.confirmations;
          paymentConfirmedAt = env.createdAt;
          accepted = true;
        }
        break;
      }

      case 'order_fulfilled': {
        if (isMerchant && (status === 'payment_confirmed' || status === 'payment_sent')) {
          status = 'fulfilled';
          if (paymentConfirmedAt === null) {
            paymentConfirmedAt = env.createdAt;
          }
          fulfillment = {
            carrier: payload.carrier ?? null,
            trackingNumber: payload.trackingNumber ?? null,
            trackingUrl: payload.trackingUrl ?? null,
            deliveryUrl: payload.deliveryUrl ?? null,
            deliveryNotes: payload.deliveryNotes ?? null,
            fulfilledAt: env.createdAt,
          };
          accepted = true;
        }
        break;
      }

      case 'order_completed': {
        if (isBuyer && status === 'fulfilled') {
          status = 'completed';
          completedAt = env.createdAt;
          accepted = true;
        }
        break;
      }

      case 'order_cancelled': {
        const canCancel =
          (isBuyer && (status === 'requested' || status === 'accepted')) ||
          (isMerchant && status === 'accepted');
        if (canCancel) {
          status = 'cancelled';
          cancelReason = payload.reason ?? null;
          cancelledBy = env.senderPubkey;
          accepted = true;
        }
        break;
      }
    }

    if (accepted) {
      timeline.push({
        id: env.id,
        senderPubkey: env.senderPubkey,
        senderRole,
        createdAt: env.createdAt,
        payload,
      });
      updatedAt = Math.max(updatedAt, env.createdAt);
    }
  }

  return {
    orderId: init.orderId,
    status,
    listingAddress: init.listingAddress,
    listingSlug: init.listingSlug,
    listingTitle: init.listingTitle,
    listingType: init.listingType,
    buyerPubkey,
    merchantPubkey,
    viewerRole,
    counterpartyPubkey,
    quantity: init.quantity,
    unitPriceGrains: init.unitPriceGrains,
    shippingGrains: init.shippingGrains,
    totalGrains: init.totalGrains,
    rail,
    shippingZoneId: init.shippingZoneId ?? null,
    shippingZoneName: init.shippingZoneName ?? null,
    shippingAddress: init.shippingAddress ?? null,
    projectBrief: init.projectBrief ?? null,
    buyerNote: init.buyerNote ?? null,
    merchantPaymentAddress,
    merchantEcashMintUrl,
    merchantEcashMints,
    estimatedFulfillment,
    paymentTxid,
    paymentEcashToken,
    paymentEcashSummary,
    paymentSentAt,
    paymentConfirmedAt,
    paymentConfirmations,
    fulfillment,
    declineReason,
    cancelReason,
    cancelledBy,
    createdAt: createdEnv.createdAt,
    updatedAt,
    completedAt,
    timeline,
    allowedActions: computeAllowedActions(status, viewerRole),
  };
}

/** Group raw order step envelopes by their `payload.orderId`. */
export function groupOrderStepsByOrderId(
  steps: readonly OrderStepEnvelope[],
): Map<string, OrderStepEnvelope[]> {
  const groups = new Map<string, OrderStepEnvelope[]>();
  for (const step of steps) {
    if (!step?.payload?.orderId) continue;
    const id = step.payload.orderId.trim();
    const list = groups.get(id);
    if (list) list.push(step);
    else groups.set(id, [step]);
  }
  return groups;
}

/** Derive all valid orders from a flat stream of decrypted steps, sorted newest-updated first. */
export function deriveAllOrders(
  steps: readonly OrderStepEnvelope[],
  viewerPubkey?: string | null,
): DerivedOrder[] {
  const groups = groupOrderStepsByOrderId(steps);
  const derived: DerivedOrder[] = [];
  for (const group of groups.values()) {
    const order = reduceOrderTimeline(group, viewerPubkey);
    if (order) derived.push(order);
  }
  return derived.sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return b.createdAt - a.createdAt;
  });
}

// ---------------------------------------------------------------------------
// Order Status NIP-17 DM Notification Helpers
// ---------------------------------------------------------------------------

export type OrderStatusUpdateStepType = Exclude<OrderStepType, 'order_note'>;

export interface OrderStatusNotification {
  orderId: string;
  stepType: OrderStatusUpdateStepType;
  status: OrderStatus;
  recipientPubkey: string;
  recipientRole: 'buyer' | 'merchant';
  content: string;
}

export interface BuildOrderStatusNotificationInput {
  payload: OrderStepPayload;
  senderPubkey: string;
  fallbackCounterpartyPubkey?: string | null;
  order?: DerivedOrder | null;
  publicOrigin?: string | null;
}

/**
 * Returns `true` when an order step changes the status of an order
 * (every step except `order_note`).
 */
export function isOrderStatusUpdateStep(
  payload: Pick<OrderStepPayload, 'type'>,
): payload is Exclude<OrderStepPayload, OrderStepNote> {
  return payload.type !== 'order_note';
}

function formatNotificationRail(rail: ScrupleRail): string {
  return rail === 'xsl-l1' ? 'On-Chain XSL' : 'Scruple eCash';
}

function sanitizeNotificationSnippet(text: string | undefined, maxLen = 240): string | null {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function buildOrderDeepLink(publicOrigin: string | null | undefined, orderId: string): string | null {
  if (typeof publicOrigin !== 'string') return null;
  const trimmed = publicOrigin.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const basePath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${basePath}/orders/${encodeURIComponent(orderId)}`;
  } catch {
    return null;
  }
}

/**
 * Build a concise, privacy-safe NIP-17 DM notification for an order status change,
 * targeting the appropriate counterparty (buyer or seller).
 *
 * Strict privacy invariants:
 * - Returns `null` for non-status steps (`order_note`) or self-addressed updates.
 * - Never embeds bearer `scashA...` eCash tokens, buyer street shipping addresses,
 *   phone numbers, fresh per-order on-chain receive addresses, or raw L1 txids.
 */
export function buildOrderStatusNotification(
  input: BuildOrderStatusNotificationInput,
): OrderStatusNotification | null {
  const { payload, order } = input;
  if (!isOrderStatusUpdateStep(payload)) {
    return null;
  }

  const normSender = normalizePubkey(input.senderPubkey);
  if (!normSender) return null;

  const fallbackPeer = normalizePubkey(input.fallbackCounterpartyPubkey ?? null);
  const orderBuyer = order ? normalizePubkey(order.buyerPubkey) : null;
  const orderMerchant = order ? normalizePubkey(order.merchantPubkey) : null;

  let recipientPubkey: string | null = null;
  let recipientRole: 'buyer' | 'merchant';
  let status: OrderStatus;

  switch (payload.type) {
    case 'order_created':
      recipientPubkey = normalizePubkey(payload.merchantPubkey);
      recipientRole = 'merchant';
      status = 'requested';
      break;
    case 'order_accepted':
      recipientPubkey = orderBuyer ?? fallbackPeer;
      recipientRole = 'buyer';
      status = 'accepted';
      break;
    case 'order_declined':
      recipientPubkey = orderBuyer ?? fallbackPeer;
      recipientRole = 'buyer';
      status = 'declined';
      break;
    case 'payment_sent':
      recipientPubkey = orderMerchant ?? fallbackPeer;
      recipientRole = 'merchant';
      status = 'payment_sent';
      break;
    case 'payment_confirmed':
      recipientPubkey = orderBuyer ?? fallbackPeer;
      recipientRole = 'buyer';
      status = 'payment_confirmed';
      break;
    case 'order_fulfilled':
      recipientPubkey = orderBuyer ?? fallbackPeer;
      recipientRole = 'buyer';
      status = 'fulfilled';
      break;
    case 'order_completed':
      recipientPubkey = orderMerchant ?? fallbackPeer;
      recipientRole = 'merchant';
      status = 'completed';
      break;
    case 'order_cancelled':
      if (orderBuyer && orderMerchant) {
        if (normSender === orderBuyer) {
          recipientPubkey = orderMerchant;
          recipientRole = 'merchant';
        } else if (normSender === orderMerchant) {
          recipientPubkey = orderBuyer;
          recipientRole = 'buyer';
        } else {
          recipientPubkey = fallbackPeer;
          recipientRole = 'merchant';
        }
      } else {
        recipientPubkey = fallbackPeer;
        recipientRole = 'merchant';
      }
      status = 'cancelled';
      break;
  }

  if (!recipientPubkey || recipientPubkey === normSender) {
    return null;
  }

  const orderId = payload.orderId.trim();
  const title =
    payload.type === 'order_created'
      ? payload.listingTitle.trim()
      : (order?.listingTitle?.trim() || null);
  const effectiveRail: ScrupleRail | null =
    payload.type === 'order_created'
      ? payload.rail
      : payload.type === 'order_accepted' || payload.type === 'payment_confirmed'
        ? (payload.rail ?? order?.rail ?? null)
        : payload.type === 'payment_sent'
          ? payload.rail
          : (order?.rail ?? null);

  const lines: string[] = [];

  switch (payload.type) {
    case 'order_created': {
      lines.push('Scruple Marketplace — New Order Requested');
      lines.push(`Item: ${payload.listingTitle.trim()} (Qty ${payload.quantity})`);
      lines.push(
        `Total: ${formatPriceXsl(payload.totalGrains, true)} via ${formatNotificationRail(payload.rail)}`,
      );
      lines.push(`Order ID: ${orderId}`);
      lines.push('Next step: Open the order to review details and accept or decline.');
      break;
    }

    case 'order_accepted': {
      lines.push('Scruple Marketplace — Order Accepted');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      if (effectiveRail) {
        lines.push(`Payment method: ${formatNotificationRail(effectiveRail)}`);
      }
      const eta = sanitizeNotificationSnippet(payload.estimatedFulfillment, 140);
      if (eta) lines.push(`Estimated fulfillment: ${eta}`);
      const note = sanitizeNotificationSnippet(payload.merchantNote);
      if (note) lines.push(`Seller note: ${note}`);
      lines.push(
        effectiveRail === 'xsl-l1'
          ? 'Next step: Open the order to view the receive address and send payment.'
          : 'Next step: Open the order to send your Scruple eCash payment.',
      );
      break;
    }

    case 'order_declined': {
      lines.push('Scruple Marketplace — Order Declined');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      const reason = sanitizeNotificationSnippet(payload.reason);
      if (reason) lines.push(`Reason: ${reason}`);
      break;
    }

    case 'payment_sent': {
      lines.push('Scruple Marketplace — Payment Sent');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      lines.push(`Payment method: ${formatNotificationRail(payload.rail)}`);
      const amountGrains = payload.amountGrains ?? order?.totalGrains;
      if (typeof amountGrains === 'number' && Number.isSafeInteger(amountGrains) && amountGrains > 0) {
        lines.push(`Amount: ${formatPriceXsl(amountGrains, true)}`);
      }
      lines.push(
        payload.rail === 'xsl-ecash'
          ? 'Next step: Open the order to claim your Scruple eCash payment and confirm.'
          : 'Next step: Open the order to verify the on-chain payment and confirm.',
      );
      break;
    }

    case 'payment_confirmed': {
      lines.push('Scruple Marketplace — Payment Confirmed');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      if (effectiveRail) {
        lines.push(`Payment method: ${formatNotificationRail(effectiveRail)}`);
      }
      const note = sanitizeNotificationSnippet(payload.note);
      if (note) lines.push(`Seller note: ${note}`);
      lines.push('Next step: The seller has confirmed your payment and is preparing your order.');
      break;
    }

    case 'order_fulfilled': {
      lines.push('Scruple Marketplace — Order Fulfilled');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      const carrier = sanitizeNotificationSnippet(payload.carrier, 120);
      if (carrier) lines.push(`Carrier: ${carrier}`);
      const tracking = sanitizeNotificationSnippet(payload.trackingNumber, 120);
      if (tracking) lines.push(`Tracking: ${tracking}`);
      lines.push(
        'Next step: Open the order for full delivery details and confirm receipt once delivered.',
      );
      break;
    }

    case 'order_completed': {
      lines.push('Scruple Marketplace — Order Completed');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      const note = sanitizeNotificationSnippet(payload.note);
      if (note) lines.push(`Buyer note: ${note}`);
      lines.push(
        'Next step: The buyer confirmed receipt. Open the order to publish a verified order receipt.',
      );
      break;
    }

    case 'order_cancelled': {
      lines.push('Scruple Marketplace — Order Cancelled');
      if (title) lines.push(`Item: ${title}`);
      lines.push(`Order ID: ${orderId}`);
      if (orderBuyer && orderMerchant) {
        if (normSender === orderBuyer) {
          lines.push('Cancelled by: Buyer');
        } else if (normSender === orderMerchant) {
          lines.push('Cancelled by: Seller');
        }
      }
      const reason = sanitizeNotificationSnippet(payload.reason);
      if (reason) lines.push(`Reason: ${reason}`);
      break;
    }
  }

  const orderUrl = buildOrderDeepLink(input.publicOrigin, orderId);
  if (orderUrl) {
    lines.push(`View order: ${orderUrl}`);
  }

  return {
    orderId,
    stepType: payload.type,
    status,
    recipientPubkey,
    recipientRole,
    content: lines.join('\n'),
  };
}
