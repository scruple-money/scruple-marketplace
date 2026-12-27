import {
  NOSTR_KINDS,
  type NostrEvent,
} from './nostr.js';
import {
  parseListingEvent,
  parseReviewEvent,
  parseReviewReplyEvent,
  parseStallEvent,
  type MarketplaceListing,
  type MarketplaceReview,
  type MerchantStall,
  type ReviewReply,
} from './marketplace.js';

export const MODERATION_STATUSES = ['pending', 'approved', 'rejected', 'removed'] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

export const API_KEY_SCOPES = [
  'moderation:read',
  'moderation:write',
  'merchants:manage',
  'settings:manage',
  'mcp:access',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const MODERATION_ACTIONS = [
  'approve',
  'reject',
  'remove',
  'restore',
  'ban_pubkey',
  'unban_pubkey',
  'delete_blob',
  'update_settings',
  'create_api_key',
  'revoke_api_key',
] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** Machine-readable NIP-01 OK prefix returned when a submission enters the pre-moderation queue. */
export const PENDING_REVIEW_OK_PREFIX = 'pending-review:';
export const PENDING_REVIEW_OK_MESSAGE =
  'pending-review: submitted and awaiting admin approval';

export interface ModerationPolicy {
  listingsRequireApproval: boolean;
  stallsRequireApproval: boolean;
  reviewsRequireApproval: boolean;
}

export const DEFAULT_MODERATION_POLICY: Readonly<ModerationPolicy> = {
  listingsRequireApproval: true,
  stallsRequireApproval: false,
  reviewsRequireApproval: false,
};

export interface ModerationStatusCounts {
  pending: number;
  approved: number;
  rejected: number;
  removed: number;
}

export interface ModerationQueueItemDTO {
  eventId: string;
  kind: number;
  pubkey: string;
  dTag: string | null;
  createdAt: number;
  moderationStatus: ModerationStatus;
  moderatedBy: string | null;
  moderatedAt: number | null;
  moderationReason: string;
  event: NostrEvent;
  parsedListing?: MarketplaceListing | null;
  parsedStall?: MerchantStall | null;
  parsedReview?: MarketplaceReview | null;
  parsedReply?: ReviewReply | null;
}

export interface MerchantSubmissionDTO {
  eventId: string;
  kind: number;
  dTag: string | null;
  createdAt: number;
  moderationStatus: ModerationStatus;
  moderatedAt: number | null;
  moderationReason: string;
  event: NostrEvent;
  parsedListing?: MarketplaceListing | null;
  parsedStall?: MerchantStall | null;
}

export interface ModerationAuditEntryDTO {
  id: string;
  targetType: string;
  targetId: string;
  action: ModerationAction | (string & {});
  actorType: string;
  actorId: string;
  reason: string;
  previousStatus: ModerationStatus | null;
  newStatus: ModerationStatus | null;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export interface BlockedPubkeyDTO {
  pubkey: string;
  npub?: string;
  reason: string;
  blockedBy: string;
  createdAt: number;
  staticConfig?: boolean;
}

export interface ApiKeyRecordDTO {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  createdBy: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface CreatedApiKeyDTO extends ApiKeyRecordDTO {
  /** Plaintext API key returned once upon creation. */
  token: string;
}

export interface AdminStatsDTO {
  policy: ModerationPolicy;
  counts: ModerationStatusCounts;
  listingsByStatus: ModerationStatusCounts;
  stallsByStatus: ModerationStatusCounts;
  reviewsByStatus: ModerationStatusCounts;
  totalPublicEvents: number;
  activeApprovedListings: number;
  merchantCount: number;
  blockedPubkeysCount: number;
  activeApiKeysCount: number;
  blossomBlobCount: number;
  connectedClients: number;
}

export interface AdminSessionDTO {
  authenticated: boolean;
  actorType: 'admin' | 'api_key' | 'mcp' | 'none' | (string & {});
  actorId: string | null;
  pubkey: string | null;
  scopes: ApiKeyScope[];
  adminConfigured: boolean;
  policy: ModerationPolicy;
  mcpEndpoint: string;
}

export interface BlossomBlobAdminDTO {
  sha256: string;
  url: string;
  pubkey: string;
  mimeType: string;
  size: number;
  extension: string;
  createdAt: number;
  uploadedAt: number;
}

export interface AdminMerchantSummaryDTO {
  pubkey: string;
  npub: string;
  stallName: string | null;
  stallStatus: ModerationStatus | null;
  stallEventId: string | null;
  profileName: string | null;
  blocked: boolean;
  blockedReason: string | null;
  listingsCount: ModerationStatusCounts;
  totalListings: number;
  totalReviews: number;
  blobCount: number;
  lastActiveAt: number | null;
}

export function isModerationStatus(value: unknown): value is ModerationStatus {
  return (
    value === 'pending' ||
    value === 'approved' ||
    value === 'rejected' ||
    value === 'removed'
  );
}

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return (
    value === 'moderation:read' ||
    value === 'moderation:write' ||
    value === 'merchants:manage' ||
    value === 'settings:manage' ||
    value === 'mcp:access'
  );
}

export function isModerationAction(value: unknown): value is ModerationAction {
  return (MODERATION_ACTIONS as readonly string[]).includes(String(value));
}

export function normalizeModerationPolicy(
  input?: Partial<ModerationPolicy> | null,
  defaults?: Partial<ModerationPolicy>,
): ModerationPolicy {
  const base: ModerationPolicy = {
    listingsRequireApproval:
      typeof defaults?.listingsRequireApproval === 'boolean'
        ? defaults.listingsRequireApproval
        : DEFAULT_MODERATION_POLICY.listingsRequireApproval,
    stallsRequireApproval:
      typeof defaults?.stallsRequireApproval === 'boolean'
        ? defaults.stallsRequireApproval
        : DEFAULT_MODERATION_POLICY.stallsRequireApproval,
    reviewsRequireApproval:
      typeof defaults?.reviewsRequireApproval === 'boolean'
        ? defaults.reviewsRequireApproval
        : DEFAULT_MODERATION_POLICY.reviewsRequireApproval,
  };
  if (!input) return base;
  return {
    listingsRequireApproval:
      typeof input.listingsRequireApproval === 'boolean'
        ? input.listingsRequireApproval
        : base.listingsRequireApproval,
    stallsRequireApproval:
      typeof input.stallsRequireApproval === 'boolean'
        ? input.stallsRequireApproval
        : base.stallsRequireApproval,
    reviewsRequireApproval:
      typeof input.reviewsRequireApproval === 'boolean'
        ? input.reviewsRequireApproval
        : base.reviewsRequireApproval,
  };
}

export function createEmptyModerationCounts(): ModerationStatusCounts {
  return {
    pending: 0,
    approved: 0,
    rejected: 0,
    removed: 0,
  };
}

/** Parse typed marketplace payload fields for moderation queue & submission DTOs. */
export function parseModerationEventPayload(event: NostrEvent): {
  parsedListing?: MarketplaceListing | null;
  parsedStall?: MerchantStall | null;
  parsedReview?: MarketplaceReview | null;
  parsedReply?: ReviewReply | null;
} {
  switch (event.kind) {
    case NOSTR_KINDS.LISTING:
      return { parsedListing: parseListingEvent(event) };
    case NOSTR_KINDS.MERCHANT_STALL:
      return { parsedStall: parseStallEvent(event) };
    case NOSTR_KINDS.REVIEW:
      return { parsedReview: parseReviewEvent(event) };
    case NOSTR_KINDS.REVIEW_REPLY:
      return { parsedReply: parseReviewReplyEvent(event) };
    default:
      return {};
  }
}
