import {
  NOSTR_KINDS,
  getAllTagValues,
  getTagValue,
  normalizePubkey,
  type NostrEvent,
  type UnsignedEventTemplate,
} from './nostr.js';
import {
  formatGrainsAsXsl,
  parseScrupleAddress,
  parseXslToSafeGrains,
  type ScrupleNetwork,
} from './scruple-address.js';

export const SCRUPLE_RAILS = ['xsl-ecash'] as const;
export type ScrupleRail = (typeof SCRUPLE_RAILS)[number];

export const LISTING_TYPES = ['physical', 'digital', 'service'] as const;
export type ListingType = (typeof LISTING_TYPES)[number];

export const LISTING_STATUSES = ['active', 'paused', 'sold'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

export const PHYSICAL_CONDITIONS = ['new', 'like-new', 'used', 'handmade'] as const;
export type PhysicalCondition = (typeof PHYSICAL_CONDITIONS)[number];

export const CATEGORY_GROUPS = ['physical', 'digital-service'] as const;
export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];

export interface MarketplaceCategory {
  slug: string;
  name: string;
  group: CategoryGroup;
  description: string;
  order: number;
}

export const MARKETPLACE_CATEGORIES: readonly MarketplaceCategory[] = [
  // Physical Goods
  {
    slug: 'hardware-electronics',
    name: 'Electronics & Hardware',
    group: 'physical',
    description: 'Computers, components, miners, nodes, gadgets, and tech accessories.',
    order: 1,
  },
  {
    slug: 'apparel-merch',
    name: 'Clothing & Accessories',
    group: 'physical',
    description: 'Apparel, streetwear, caps, footwear, bags, and wearable goods.',
    order: 2,
  },
  {
    slug: 'art-collectibles',
    name: 'Art & Collectibles',
    group: 'physical',
    description: 'Original artwork, prints, coins, numismatics, sculptures, and rare items.',
    order: 3,
  },
  {
    slug: 'books-print',
    name: 'Books, Zines & Print',
    group: 'physical',
    description: 'Physical books, independent press, magazines, posters, and stationery.',
    order: 4,
  },
  {
    slug: 'home-goods',
    name: 'Home, Kitchen & Living',
    group: 'physical',
    description: 'Furniture, decor, cookware, lighting, desk gear, and everyday home essentials.',
    order: 5,
  },
  {
    slug: 'food-coffee-tea',
    name: 'Food, Coffee & Specialty Goods',
    group: 'physical',
    description: 'Small-batch coffee, tea, honey, spices, snacks, and artisanal pantry goods.',
    order: 6,
  },
  {
    slug: 'health-wellness',
    name: 'Health, Fitness & Personal Care',
    group: 'physical',
    description: 'Fitness gear, natural soaps, skincare, supplements, and wellness goods.',
    order: 7,
  },
  {
    slug: 'outdoors-sports',
    name: 'Outdoors, Sports & Gear',
    group: 'physical',
    description: 'Camping, hiking, cycling, EDC gear, and sporting equipment.',
    order: 8,
  },
  {
    slug: 'tools-diy',
    name: 'Tools, Workshop & DIY',
    group: 'physical',
    description: 'Hand tools, power tools, 3D-printed parts, maker kits, and workshop gear.',
    order: 9,
  },
  {
    slug: 'music-audio',
    name: 'Music, Vinyl & Audio Gear',
    group: 'physical',
    description: 'Instruments, vinyl records, synthesizers, headphones, and studio gear.',
    order: 10,
  },
  {
    slug: 'games-toys',
    name: 'Games, Toys & Hobbies',
    group: 'physical',
    description: 'Board games, retro consoles, trading cards, models, and hobby kits.',
    order: 11,
  },
  {
    slug: 'jewelry-watches',
    name: 'Jewelry & Watches',
    group: 'physical',
    description: 'Handmade jewelry, precious metals, mechanical watches, and fine accessories.',
    order: 12,
  },
  {
    slug: 'crafts-handmade',
    name: 'Handmade & Crafts',
    group: 'physical',
    description: 'Leatherwork, woodworking, ceramics, textiles, and bespoke artisan goods.',
    order: 13,
  },
  {
    slug: 'automotive-parts',
    name: 'Automotive & Mobility',
    group: 'physical',
    description: 'Car parts, e-bikes, motorcycle gear, and maintenance accessories.',
    order: 14,
  },
  {
    slug: 'physical-other',
    name: 'Other Physical Goods',
    group: 'physical',
    description: 'Unique shipped items that do not fit another category.',
    order: 15,
  },
  // Digital Products & Services
  {
    slug: 'code-review-audit',
    name: 'Code Reviews & Security Audits',
    group: 'digital-service',
    description: 'Architecture reviews, pull request audits, security checks, and bug hunts.',
    order: 16,
  },
  {
    slug: 'web-app-builds',
    name: 'Websites & App Development',
    group: 'digital-service',
    description: 'Custom websites, mobile apps, backends, bots, and full-stack builds.',
    order: 17,
  },
  {
    slug: 'ai-automation',
    name: 'AI, Agents & Automation',
    group: 'digital-service',
    description: 'Custom AI workflows, agent integrations, scripts, and process automation.',
    order: 18,
  },
  {
    slug: 'design-media',
    name: 'Design, Branding & Video',
    group: 'digital-service',
    description: 'Logos, UI/UX design, illustration, video editing, and photography.',
    order: 19,
  },
  {
    slug: 'writing-editing',
    name: 'Writing, Copy & Translation',
    group: 'digital-service',
    description: 'Technical docs, copywriting, editing, ghostwriting, and translation.',
    order: 20,
  },
  {
    slug: 'marketing-growth',
    name: 'Marketing, SEO & Social',
    group: 'digital-service',
    description: 'SEO audits, content strategy, growth campaigns, and community management.',
    order: 21,
  },
  {
    slug: 'consulting-ops',
    name: 'Consulting & Technical Ops',
    group: 'digital-service',
    description: 'Advisory calls, Linux/DevOps, server hosting, and infrastructure setup.',
    order: 22,
  },
  {
    slug: 'tutoring-coaching',
    name: 'Tutoring, Courses & Coaching',
    group: 'digital-service',
    description: '1-on-1 lessons, coding mentorship, language tutoring, and skill coaching.',
    order: 23,
  },
  {
    slug: 'audio-music-production',
    name: 'Audio, Voiceover & Music',
    group: 'digital-service',
    description: 'Mixing, mastering, podcast editing, jingles, sound design, and voiceovers.',
    order: 24,
  },
  {
    slug: 'data-research',
    name: 'Data, Research & Analysis',
    group: 'digital-service',
    description: 'Data pipelines, dashboards, market research, and quantitative analysis.',
    order: 25,
  },
  {
    slug: 'business-finance',
    name: 'Business, Operations & Strategy',
    group: 'digital-service',
    description: 'Business plans, spreadsheets, financial modeling, and operational templates.',
    order: 26,
  },
  {
    slug: 'gaming-digital',
    name: 'Gaming & Virtual Services',
    group: 'digital-service',
    description: 'Game servers, coaching, custom mods, and digital gaming services.',
    order: 27,
  },
  {
    slug: 'software-templates',
    name: 'Software, Scripts & Templates',
    group: 'digital-service',
    description: 'CLI tools, plugins, SaaS starter kits, UI kits, and developer templates.',
    order: 28,
  },
  {
    slug: 'digital-downloads',
    name: 'Ebooks, Guides & Downloads',
    group: 'digital-service',
    description: 'Ebooks, PDF guides, datasets, icon packs, wallpapers, and instant downloads.',
    order: 29,
  },
  {
    slug: 'service-other',
    name: 'Other Digital & Services',
    group: 'digital-service',
    description: 'Custom fixed-price services and digital goods outside other categories.',
    order: 30,
  },
] as const;

const CATEGORY_MAP = new Map<string, MarketplaceCategory>(
  MARKETPLACE_CATEGORIES.map((c) => [c.slug, c]),
);

export function getCategoryBySlug(slug: string): MarketplaceCategory | null {
  return CATEGORY_MAP.get(slug.trim().toLowerCase()) ?? null;
}

export function getCategoriesByGroup(group: CategoryGroup): MarketplaceCategory[] {
  return MARKETPLACE_CATEGORIES.filter((c) => c.group === group);
}

export function isValidCategorySlug(slug: unknown): slug is string {
  return typeof slug === 'string' && CATEGORY_MAP.has(slug.trim().toLowerCase());
}

export const PHYSICAL_REVIEW_TAGS = [
  'fast-shipping',
  'well-packaged',
  'as-described',
  'great-quality',
  'responsive',
  'smooth-ecash',
  'delayed',
  'not-as-described',
] as const;

export const DIGITAL_SERVICE_REVIEW_TAGS = [
  'fast-delivery',
  'clean-code',
  'great-communication',
  'above-and-beyond',
  'responsive',
  'smooth-ecash',
  'delayed',
  'issue-resolved',
] as const;

export const REVIEW_TAGS = [
  'fast-shipping',
  'well-packaged',
  'as-described',
  'great-quality',
  'fast-delivery',
  'clean-code',
  'great-communication',
  'above-and-beyond',
  'responsive',
  'smooth-ecash',
  'issue-resolved',
  'delayed',
  'not-as-described',
  'unresponsive',
] as const;
export type ReviewTag = (typeof REVIEW_TAGS)[number];

export const REVIEW_KIND_TYPES = ['review', 'dispute'] as const;
export type ReviewKindType = (typeof REVIEW_KIND_TYPES)[number];

export const REVIEW_SENTIMENTS = ['positive', 'neutral', 'negative'] as const;
export type ReviewSentiment = (typeof REVIEW_SENTIMENTS)[number];

export type ReviewStarRating = 1 | 2 | 3 | 4 | 5;

export type ValidationResult = { ok: true } | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Type Guards & Shared Validators
// ---------------------------------------------------------------------------

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/i;
const ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export function isScrupleRail(value: unknown): value is ScrupleRail {
  return value === 'xsl-ecash';
}

export function isListingType(value: unknown): value is ListingType {
  return value === 'physical' || value === 'digital' || value === 'service';
}

export function isListingStatus(value: unknown): value is ListingStatus {
  return value === 'active' || value === 'paused' || value === 'sold';
}

export function isPhysicalCondition(value: unknown): value is PhysicalCondition {
  return value === 'new' || value === 'like-new' || value === 'used' || value === 'handmade';
}

export function isReviewKindType(value: unknown): value is ReviewKindType {
  return value === 'review' || value === 'dispute';
}

export function isReviewSentiment(value: unknown): value is ReviewSentiment {
  return value === 'positive' || value === 'neutral' || value === 'negative';
}

export function isReviewStarRating(value: unknown): value is ReviewStarRating {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5;
}

export function sentimentFromRating(rating: ReviewStarRating): ReviewSentiment {
  if (rating >= 4) return 'positive';
  if (rating === 3) return 'neutral';
  return 'negative';
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseNonNegativeSafeIntString(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parsePositiveSafeIntString(value: string | null): number | null {
  const n = parseNonNegativeSafeIntString(value);
  return n !== null && n > 0 ? n : null;
}

export function isValidMediaUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/media/')) {
    return /^\/media\/[a-zA-Z0-9._/-]+$/.test(trimmed);
  }
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isValidMintUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Build a canonical NIP-01 addressable listing coordinate (`30402:<pubkey>:<slug>`). */
export function listingAddressTag(pubkey: string, slug: string): string {
  const norm = normalizePubkey(pubkey) ?? pubkey.trim().toLowerCase();
  return `${NOSTR_KINDS.LISTING}:${norm}:${slug.trim().toLowerCase()}`;
}

/** Parse a NIP-01 addressable listing coordinate (`30402:<64-hex-pubkey>:<slug>`). */
export function parseListingAddressTag(
  coord: unknown,
): { kind: number; pubkey: string; slug: string } | null {
  if (typeof coord !== 'string') return null;
  const trimmed = coord.trim();
  const parts = trimmed.split(':');
  if (parts.length !== 3) return null;
  const kind = Number(parts[0]);
  if (kind !== NOSTR_KINDS.LISTING) return null;
  const pubkey = normalizePubkey(parts[1]);
  if (!pubkey) return null;
  const slug = parts[2].trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return null;
  return { kind, pubkey, slug };
}

/** Build a canonical NIP-01 addressable stall coordinate (`30017:<pubkey>:<stallId>`). */
export function stallAddressTag(pubkey: string, stallId = 'default'): string {
  const norm = normalizePubkey(pubkey) ?? pubkey.trim().toLowerCase();
  return `${NOSTR_KINDS.MERCHANT_STALL}:${norm}:${stallId.trim().toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// 1. Merchant Stall (kind: 30017)
// ---------------------------------------------------------------------------

export interface MerchantStall {
  id: string;
  pubkey: string;
  stallId: string;
  addressTag: string;
  createdAt: number;
  name: string;
  tagline: string;
  description: string;
  bannerUrl: string | null;
  avatarUrl: string | null;
  location: string | null;
  shippingOrigin: string | null;
  shippingPolicy: string | null;
  returnPolicy: string | null;
  responseTime: string | null;
  acceptedRails: ScrupleRail[];
  xslAddress: string | null;
  ecashMints: string[];
  website: string | null;
  event: NostrEvent;
}

export interface MerchantStallInput {
  stallId?: string;
  name: string;
  tagline?: string;
  description?: string;
  bannerUrl?: string | null;
  avatarUrl?: string | null;
  location?: string | null;
  shippingOrigin?: string | null;
  shippingPolicy?: string | null;
  returnPolicy?: string | null;
  responseTime?: string | null;
  acceptedRails?: readonly ScrupleRail[];
  xslAddress?: string | null;
  ecashMints?: readonly string[];
  website?: string | null;
  protect?: boolean;
  createdAt?: number;
}

export function validateStallInput(
  input: MerchantStallInput,
  expectedNetwork?: ScrupleNetwork,
): ValidationResult {
  const stallId = (input.stallId ?? 'default').trim();
  if (!SLUG_RE.test(stallId)) {
    return { ok: false, error: 'stallId must be 1–96 URL-safe alphanumeric/hyphen characters.' };
  }
  if (typeof input.name !== 'string' || input.name.trim().length < 2 || input.name.trim().length > 100) {
    return { ok: false, error: 'Stall name must be between 2 and 100 characters.' };
  }
  if (input.tagline !== undefined && input.tagline.trim().length > 240) {
    return { ok: false, error: 'Stall tagline must be 240 characters or fewer.' };
  }
  if (input.description !== undefined && input.description.length > 16_000) {
    return { ok: false, error: 'Stall description must be 16,000 characters or fewer.' };
  }
  if (input.bannerUrl && !isValidMediaUrl(input.bannerUrl)) {
    return { ok: false, error: 'bannerUrl must be a valid http(s) or /media/ URL.' };
  }
  if (input.avatarUrl && !isValidMediaUrl(input.avatarUrl)) {
    return { ok: false, error: 'avatarUrl must be a valid http(s) or /media/ URL.' };
  }
  if (input.website) {
    try {
      const u = new URL(input.website.trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        return { ok: false, error: 'website must be an http(s) URL.' };
      }
    } catch {
      return { ok: false, error: 'website must be a valid URL.' };
    }
  }
  if (input.acceptedRails !== undefined) {
    if (!Array.isArray(input.acceptedRails) || input.acceptedRails.length === 0) {
      return { ok: false, error: 'Scruple Marketplace accepts eCash payments only.' };
    }
    for (const r of input.acceptedRails) {
      if (!isScrupleRail(r)) {
        return { ok: false, error: 'Scruple Marketplace accepts eCash payments only.' };
      }
    }
  }
  if (input.xslAddress && input.xslAddress.trim()) {
    const parsed = parseScrupleAddress(input.xslAddress);
    if (!parsed.ok) {
      return { ok: false, error: `Invalid Scruple address: ${parsed.error}` };
    }
    if (expectedNetwork && parsed.network !== null && parsed.network !== expectedNetwork) {
      return {
        ok: false,
        error: `Scruple address network (${parsed.network}) does not match expected network (${expectedNetwork}).`,
      };
    }
  }
  if (input.ecashMints) {
    for (const url of input.ecashMints) {
      if (!isValidMintUrl(url)) {
        return { ok: false, error: `Invalid eCash mint URL: ${String(url)}.` };
      }
    }
  }
  return { ok: true };
}

export function buildStallTemplate(
  input: MerchantStallInput,
  expectedNetwork?: ScrupleNetwork,
): UnsignedEventTemplate {
  const valid = validateStallInput(input, expectedNetwork);
  if (!valid.ok) throw new Error(valid.error);

  const stallId = (input.stallId ?? 'default').trim().toLowerCase();
  const rails: ScrupleRail[] = Array.from(
    new Set(
      input.acceptedRails && input.acceptedRails.length > 0
        ? input.acceptedRails
        : (['xsl-ecash'] as const),
    ),
  );

  const tags: string[][] = [];
  if (input.protect) tags.push(['-']);
  tags.push(['d', stallId], ['name', input.name.trim()]);

  if (input.tagline?.trim()) tags.push(['summary', input.tagline.trim()]);
  if (input.bannerUrl?.trim()) tags.push(['banner', input.bannerUrl.trim()]);
  if (input.avatarUrl?.trim()) tags.push(['avatar', input.avatarUrl.trim()]);
  if (input.location?.trim()) tags.push(['location', input.location.trim()]);
  if (input.shippingOrigin?.trim()) tags.push(['shipping_origin', input.shippingOrigin.trim()]);
  if (input.shippingPolicy?.trim()) tags.push(['shipping_policy', input.shippingPolicy.trim()]);
  if (input.returnPolicy?.trim()) tags.push(['return_policy', input.returnPolicy.trim()]);
  if (input.responseTime?.trim()) tags.push(['response_time', input.responseTime.trim()]);
  for (const rail of rails) {
    tags.push(['rail', rail]);
  }
  if (input.xslAddress?.trim()) {
    const parsed = parseScrupleAddress(input.xslAddress);
    tags.push(['xsl_address', parsed.ok ? parsed.address : input.xslAddress.trim()]);
  }
  for (const mint of Array.from(new Set((input.ecashMints ?? []).map((m) => m.trim().replace(/\/+$/, ''))))) {
    if (mint) tags.push(['ecash_mint', mint]);
  }
  if (input.website?.trim()) tags.push(['website', input.website.trim()]);
  tags.push(['client', 'scruple-marketplace']);

  return {
    kind: NOSTR_KINDS.MERCHANT_STALL,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: (input.description ?? '').trim(),
  };
}

export function parseStallEvent(event: NostrEvent): MerchantStall | null {
  if (!event || event.kind !== NOSTR_KINDS.MERCHANT_STALL) return null;
  const stallId = (getTagValue(event.tags, 'd') ?? 'default').trim().toLowerCase();
  if (!SLUG_RE.test(stallId)) return null;

  let name = getTagValue(event.tags, 'name')?.trim() ?? '';
  let description = typeof event.content === 'string' ? event.content : '';

  // Interop fallback: NIP-15 stalls store JSON { id, name, description } in content
  if (!name && description.trim().startsWith('{')) {
    try {
      const parsedJson = JSON.parse(description) as Record<string, unknown>;
      if (typeof parsedJson.name === 'string' && parsedJson.name.trim()) {
        name = parsedJson.name.trim();
        description =
          typeof parsedJson.description === 'string' ? parsedJson.description.trim() : '';
      }
    } catch {
      // Ignore malformed JSON
    }
  }
  if (!name) return null;

  const rawRailTags = getAllTagValues(event.tags, 'rail')
    .map((r) => r.trim())
    .filter(Boolean);
  if (rawRailTags.length > 0 && !rawRailTags.includes('xsl-ecash')) {
    return null;
  }
  const acceptedRails: ScrupleRail[] = ['xsl-ecash'];
  const rawXslAddr = getTagValue(event.tags, 'xsl_address');
  const parsedAddr = rawXslAddr ? parseScrupleAddress(rawXslAddr) : null;
  const xslAddress = parsedAddr && parsedAddr.ok ? parsedAddr.address : null;

  const ecashMints = Array.from(
    new Set(getAllTagValues(event.tags, 'ecash_mint').filter(isValidMintUrl)),
  );

  const bannerRaw = getTagValue(event.tags, 'banner');
  const avatarRaw = getTagValue(event.tags, 'avatar');

  return {
    id: event.id,
    pubkey: event.pubkey,
    stallId,
    addressTag: stallAddressTag(event.pubkey, stallId),
    createdAt: event.created_at,
    name,
    tagline: getTagValue(event.tags, 'summary')?.trim() ?? '',
    description,
    bannerUrl: bannerRaw && isValidMediaUrl(bannerRaw) ? bannerRaw : null,
    avatarUrl: avatarRaw && isValidMediaUrl(avatarRaw) ? avatarRaw : null,
    location: getTagValue(event.tags, 'location')?.trim() ?? null,
    shippingOrigin: getTagValue(event.tags, 'shipping_origin')?.trim() ?? null,
    shippingPolicy: getTagValue(event.tags, 'shipping_policy')?.trim() ?? null,
    returnPolicy: getTagValue(event.tags, 'return_policy')?.trim() ?? null,
    responseTime: getTagValue(event.tags, 'response_time')?.trim() ?? null,
    acceptedRails,
    xslAddress,
    ecashMints,
    website: getTagValue(event.tags, 'website')?.trim() ?? null,
    event,
  };
}

// ---------------------------------------------------------------------------
// 2. Marketplace Listing (kind: 30402, NIP-99 compatible)
// ---------------------------------------------------------------------------

export interface ShippingZone {
  id: string;
  name: string;
  priceGrains: number;
  regions: string[];
  eta: string;
}

export interface ListingSpec {
  label: string;
  value: string;
}

export interface MarketplaceListing {
  id: string;
  pubkey: string;
  slug: string;
  addressTag: string;
  createdAt: number;
  publishedAt: number;
  title: string;
  summary: string;
  description: string;
  listingType: ListingType;
  category: string;
  priceGrains: number;
  priceXsl: string;
  acceptedRails: ScrupleRail[];
  status: ListingStatus;
  stock: number | null;
  condition: PhysicalCondition | null;
  location: string | null;
  turnaround: string | null;
  images: string[];
  shippingZones: ShippingZone[];
  deliverables: string[];
  requirements: string | null;
  specs: ListingSpec[];
  xslAddress: string | null;
  ecashMints: string[];
  tags: string[];
  stallId: string | null;
  event: NostrEvent;
}

export interface MarketplaceListingInput {
  slug: string;
  title: string;
  summary?: string;
  description: string;
  listingType: ListingType;
  category: string;
  priceGrains: number;
  acceptedRails?: readonly ScrupleRail[];
  status?: ListingStatus;
  stock?: number | null;
  condition?: PhysicalCondition | null;
  location?: string | null;
  turnaround?: string | null;
  images?: readonly string[];
  shippingZones?: readonly ShippingZone[];
  deliverables?: readonly string[];
  requirements?: string | null;
  specs?: readonly ListingSpec[];
  xslAddress?: string | null;
  ecashMints?: readonly string[];
  tags?: readonly string[];
  stallId?: string | null;
  publishedAt?: number;
  protect?: boolean;
  createdAt?: number;
}

export function validateListingInput(
  input: MarketplaceListingInput,
  expectedNetwork?: ScrupleNetwork,
): ValidationResult {
  if (typeof input.slug !== 'string' || !SLUG_RE.test(input.slug.trim())) {
    return { ok: false, error: 'slug must be 1–96 URL-safe alphanumeric/hyphen characters.' };
  }
  if (
    typeof input.title !== 'string' ||
    input.title.trim().length < 3 ||
    input.title.trim().length > 140
  ) {
    return { ok: false, error: 'Listing title must be between 3 and 140 characters.' };
  }
  if (input.summary !== undefined && input.summary.trim().length > 280) {
    return { ok: false, error: 'Listing summary must be 280 characters or fewer.' };
  }
  if (typeof input.description !== 'string' || input.description.length > 32_000) {
    return { ok: false, error: 'Listing description must be a string up to 32,000 characters.' };
  }
  if (!isListingType(input.listingType)) {
    return { ok: false, error: 'listingType must be "physical", "digital", or "service".' };
  }
  if (!isValidCategorySlug(input.category)) {
    return { ok: false, error: `Unknown marketplace category: ${String(input.category)}.` };
  }
  if (!isPositiveSafeInt(input.priceGrains)) {
    return { ok: false, error: 'priceGrains must be a positive safe integer.' };
  }
  if (input.acceptedRails !== undefined) {
    if (!Array.isArray(input.acceptedRails) || input.acceptedRails.length === 0) {
      return { ok: false, error: 'Scruple Marketplace accepts eCash payments only.' };
    }
    for (const r of input.acceptedRails) {
      if (!isScrupleRail(r)) {
        return { ok: false, error: 'Scruple Marketplace accepts eCash payments only.' };
      }
    }
  }
  const status = input.status ?? 'active';
  if (!isListingStatus(status)) {
    return { ok: false, error: 'status must be "active", "paused", or "sold".' };
  }
  if (input.stock !== undefined && input.stock !== null && !isNonNegativeSafeInt(input.stock)) {
    return { ok: false, error: 'stock must be a non-negative integer or null.' };
  }
  if (input.condition !== undefined && input.condition !== null && !isPhysicalCondition(input.condition)) {
    return { ok: false, error: `Invalid physical condition: ${String(input.condition)}.` };
  }
  if (input.images) {
    if (input.images.length > 12) {
      return { ok: false, error: 'Listings support at most 12 images.' };
    }
    for (const img of input.images) {
      if (!isValidMediaUrl(img)) {
        return { ok: false, error: `Invalid listing image URL: ${String(img)}.` };
      }
    }
  }
  if (input.shippingZones) {
    if (input.shippingZones.length > 16) {
      return { ok: false, error: 'Listings support at most 16 shipping zones.' };
    }
    const seenIds = new Set<string>();
    for (const z of input.shippingZones) {
      if (!z || typeof z.id !== 'string' || !SLUG_RE.test(z.id.trim())) {
        return { ok: false, error: 'Each shipping zone requires a valid slug id.' };
      }
      const normId = z.id.trim().toLowerCase();
      if (seenIds.has(normId)) {
        return { ok: false, error: `Duplicate shipping zone id: ${normId}.` };
      }
      seenIds.add(normId);
      if (typeof z.name !== 'string' || !z.name.trim() || z.name.trim().length > 80) {
        return { ok: false, error: 'Each shipping zone requires a name (1–80 chars).' };
      }
      if (!isNonNegativeSafeInt(z.priceGrains)) {
        return { ok: false, error: 'Shipping zone priceGrains must be a non-negative safe integer.' };
      }
      if (!Array.isArray(z.regions)) {
        return { ok: false, error: 'Shipping zone regions must be a string array.' };
      }
      if (typeof z.eta !== 'string' || z.eta.trim().length > 80) {
        return { ok: false, error: 'Shipping zone eta must be a string up to 80 chars.' };
      }
    }
  }
  if (input.specs) {
    if (input.specs.length > 24) {
      return { ok: false, error: 'Listings support at most 24 specs.' };
    }
    for (const s of input.specs) {
      if (!s || typeof s.label !== 'string' || !s.label.trim() || typeof s.value !== 'string' || !s.value.trim()) {
        return { ok: false, error: 'Each spec must have a non-empty label and value.' };
      }
    }
  }
  if (input.xslAddress && input.xslAddress.trim()) {
    const parsed = parseScrupleAddress(input.xslAddress);
    if (!parsed.ok) {
      return { ok: false, error: `Invalid Scruple address: ${parsed.error}` };
    }
    if (expectedNetwork && parsed.network !== null && parsed.network !== expectedNetwork) {
      return {
        ok: false,
        error: `Scruple address network (${parsed.network}) does not match expected network (${expectedNetwork}).`,
      };
    }
  }
  if (input.ecashMints) {
    for (const m of input.ecashMints) {
      if (!isValidMintUrl(m)) {
        return { ok: false, error: `Invalid eCash mint URL: ${String(m)}.` };
      }
    }
  }
  if (input.tags) {
    if (input.tags.length > 20) {
      return { ok: false, error: 'Listings support at most 20 search tags.' };
    }
    for (const t of input.tags) {
      if (typeof t !== 'string' || !TAG_RE.test(t.trim().toLowerCase())) {
        return { ok: false, error: `Invalid search tag: ${String(t)}.` };
      }
    }
  }
  if (input.stallId && !SLUG_RE.test(input.stallId.trim())) {
    return { ok: false, error: 'stallId must be a valid slug.' };
  }
  return { ok: true };
}

export function buildListingTemplate(
  input: MarketplaceListingInput,
  expectedNetwork?: ScrupleNetwork,
): UnsignedEventTemplate {
  const valid = validateListingInput(input, expectedNetwork);
  if (!valid.ok) throw new Error(valid.error);

  const now = input.createdAt ?? Math.floor(Date.now() / 1000);
  const publishedAt = input.publishedAt ?? now;
  const slug = input.slug.trim().toLowerCase();
  const category = input.category.trim().toLowerCase();
  const status: ListingStatus = input.status ?? 'active';
  const rails: ScrupleRail[] = Array.from(
    new Set(
      input.acceptedRails && input.acceptedRails.length > 0
        ? input.acceptedRails
        : (['xsl-ecash'] as const),
    ),
  );

  const tags: string[][] = [];
  if (input.protect) tags.push(['-']);

  tags.push(
    ['d', slug],
    ['title', input.title.trim()],
  );
  if (input.summary?.trim()) {
    tags.push(['summary', input.summary.trim()]);
  }
  tags.push(
    ['published_at', String(publishedAt)],
    ['type', input.listingType],
    ['category', category],
    ['price', formatGrainsAsXsl(input.priceGrains), 'XSL'],
    ['price_grains', String(input.priceGrains)],
  );
  for (const rail of rails) {
    tags.push(['rail', rail]);
  }
  tags.push(['status', status]);

  if (input.stock !== undefined && input.stock !== null) {
    tags.push(['stock', String(input.stock)]);
  }
  if (input.condition) {
    tags.push(['condition', input.condition]);
  }
  if (input.location?.trim()) {
    tags.push(['location', input.location.trim()]);
  }
  if (input.turnaround?.trim()) {
    tags.push(['turnaround', input.turnaround.trim()]);
  }
  for (const img of input.images ?? []) {
    const clean = img.trim();
    if (clean) tags.push(['image', clean]);
  }
  for (const zone of input.shippingZones ?? []) {
    const regions = zone.regions.map((r) => r.trim()).filter(Boolean).join(',');
    tags.push([
      'shipping',
      zone.id.trim().toLowerCase(),
      zone.name.trim(),
      String(zone.priceGrains),
      regions,
      zone.eta.trim(),
    ]);
  }
  for (const deliv of input.deliverables ?? []) {
    const clean = deliv.trim();
    if (clean) tags.push(['deliverable', clean]);
  }
  if (input.requirements?.trim()) {
    tags.push(['requirements', input.requirements.trim()]);
  }
  for (const spec of input.specs ?? []) {
    tags.push(['spec', spec.label.trim(), spec.value.trim()]);
  }
  if (input.xslAddress?.trim()) {
    const parsed = parseScrupleAddress(input.xslAddress);
    tags.push(['xsl_address', parsed.ok ? parsed.address : input.xslAddress.trim()]);
  }
  for (const mint of Array.from(
    new Set((input.ecashMints ?? []).map((m) => m.trim().replace(/\/+$/, ''))),
  )) {
    if (mint) tags.push(['ecash_mint', mint]);
  }
  if (input.stallId?.trim()) {
    tags.push(['stall', input.stallId.trim().toLowerCase()]);
  }
  const uniqueTags = Array.from(
    new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
  );
  for (const t of uniqueTags) {
    tags.push(['t', t]);
  }
  tags.push(['client', 'scruple-marketplace']);

  return {
    kind: NOSTR_KINDS.LISTING,
    created_at: now,
    tags,
    content: input.description.trim(),
  };
}

export function parseListingEvent(event: NostrEvent): MarketplaceListing | null {
  if (!event || event.kind !== NOSTR_KINDS.LISTING) return null;

  const slug = getTagValue(event.tags, 'd')?.trim().toLowerCase() ?? null;
  if (!slug || !SLUG_RE.test(slug)) return null;

  const title = getTagValue(event.tags, 'title')?.trim() ?? null;
  if (!title) return null;

  const rawType = getTagValue(event.tags, 'type');
  const listingType: ListingType = isListingType(rawType) ? rawType : 'physical';

  const rawCategory = getTagValue(event.tags, 'category')?.trim().toLowerCase() ?? '';
  const category = isValidCategorySlug(rawCategory)
    ? rawCategory
    : listingType === 'physical'
      ? 'physical-other'
      : 'service-other';

  // Exact integer price_grains takes precedence; fallback to NIP-99 ["price", "<xsl>", "XSL"]
  let priceGrains = parsePositiveSafeIntString(getTagValue(event.tags, 'price_grains'));
  if (priceGrains === null) {
    const priceTag = event.tags.find(
      (t) => Array.isArray(t) && t[0] === 'price' && typeof t[1] === 'string',
    );
    if (priceTag) {
      const currency = (priceTag[2] ?? 'XSL').trim().toUpperCase();
      if (currency === 'XSL' || currency === '℈') {
        const parsed = parseXslToSafeGrains(priceTag[1]);
        if (parsed !== null && parsed > 0) priceGrains = parsed;
      } else if (currency === 'GRAINS') {
        priceGrains = parsePositiveSafeIntString(priceTag[1]);
      }
    }
  }
  if (priceGrains === null) return null;

  const rawRailTags = getAllTagValues(event.tags, 'rail')
    .map((r) => r.trim())
    .filter(Boolean);
  if (rawRailTags.length > 0 && !rawRailTags.includes('xsl-ecash')) {
    return null;
  }
  const acceptedRails: ScrupleRail[] = ['xsl-ecash'];

  const rawStatus = getTagValue(event.tags, 'status');
  const status: ListingStatus = isListingStatus(rawStatus) ? rawStatus : 'active';

  const stockRaw = getTagValue(event.tags, 'stock');
  const stock = stockRaw !== null ? parseNonNegativeSafeIntString(stockRaw) : null;

  const condRaw = getTagValue(event.tags, 'condition');
  const condition = isPhysicalCondition(condRaw) ? condRaw : null;

  const publishedAtRaw = parsePositiveSafeIntString(getTagValue(event.tags, 'published_at'));
  const publishedAt = publishedAtRaw ?? event.created_at;

  const images = getAllTagValues(event.tags, 'image').filter(isValidMediaUrl);

  const shippingZones: ShippingZone[] = [];
  for (const t of event.tags) {
    if (!Array.isArray(t) || t[0] !== 'shipping') continue;
    const id = typeof t[1] === 'string' ? t[1].trim().toLowerCase() : '';
    const name = typeof t[2] === 'string' ? t[2].trim() : '';
    const zPrice = typeof t[3] === 'string' ? parseNonNegativeSafeIntString(t[3]) : null;
    if (!id || !SLUG_RE.test(id) || !name || zPrice === null) continue;
    const regions =
      typeof t[4] === 'string' && t[4].trim().length > 0
        ? t[4].split(',').map((r) => r.trim()).filter(Boolean)
        : [];
    const eta = typeof t[5] === 'string' ? t[5].trim() : '';
    shippingZones.push({ id, name, priceGrains: zPrice, regions, eta });
  }

  const deliverables = getAllTagValues(event.tags, 'deliverable')
    .map((d) => d.trim())
    .filter(Boolean);

  const specs: ListingSpec[] = [];
  for (const t of event.tags) {
    if (
      Array.isArray(t) &&
      t[0] === 'spec' &&
      typeof t[1] === 'string' &&
      t[1].trim() &&
      typeof t[2] === 'string' &&
      t[2].trim()
    ) {
      specs.push({ label: t[1].trim(), value: t[2].trim() });
    }
  }

  const rawAddr = getTagValue(event.tags, 'xsl_address');
  const parsedAddr = rawAddr ? parseScrupleAddress(rawAddr) : null;
  const xslAddress = parsedAddr && parsedAddr.ok ? parsedAddr.address : null;

  const ecashMints = Array.from(
    new Set(getAllTagValues(event.tags, 'ecash_mint').filter(isValidMintUrl)),
  );

  const tags = Array.from(
    new Set(
      getAllTagValues(event.tags, 't')
        .map((t) => t.trim().toLowerCase())
        .filter((t) => TAG_RE.test(t)),
    ),
  );

  const stallIdRaw = getTagValue(event.tags, 'stall')?.trim().toLowerCase() ?? null;
  const stallId = stallIdRaw && SLUG_RE.test(stallIdRaw) ? stallIdRaw : null;

  return {
    id: event.id,
    pubkey: event.pubkey,
    slug,
    addressTag: listingAddressTag(event.pubkey, slug),
    createdAt: event.created_at,
    publishedAt,
    title,
    summary: getTagValue(event.tags, 'summary')?.trim() ?? '',
    description: typeof event.content === 'string' ? event.content : '',
    listingType,
    category,
    priceGrains,
    priceXsl: formatGrainsAsXsl(priceGrains),
    acceptedRails,
    status,
    stock,
    condition,
    location: getTagValue(event.tags, 'location')?.trim() ?? null,
    turnaround: getTagValue(event.tags, 'turnaround')?.trim() ?? null,
    images,
    shippingZones,
    deliverables,
    requirements: getTagValue(event.tags, 'requirements')?.trim() ?? null,
    specs,
    xslAddress,
    ecashMints,
    tags,
    stallId,
    event,
  };
}

// ---------------------------------------------------------------------------
// 3. Order Receipt (kind: 30403) — PRIVACY-PRESERVING COMPLETION RECEIPT
// ---------------------------------------------------------------------------

export type OrderReceiptRole = 'buyer' | 'seller';

/**
 * Privacy-preserving public order completion receipt (`kind: 30403`).
 * PRIVACY INVARIANT: Strictly omits grain amounts, prices, shipping details,
 * Scruple addresses, L1 txids, and eCash tokens.
 */
export interface OrderReceipt {
  id: string;
  orderId: string;
  pubkey: string;
  counterpartyPubkey: string;
  listingAddress: string;
  role: OrderReceiptRole;
  outcome: 'completed';
  createdAt: number;
  event: NostrEvent;
}

export interface OrderReceiptInput {
  orderId: string;
  counterpartyPubkey: string;
  listingAddress: string;
  role: OrderReceiptRole;
  outcome?: 'completed';
  protect?: boolean;
  createdAt?: number;
}

export function validateOrderReceiptInput(input: OrderReceiptInput): ValidationResult {
  if (typeof input.orderId !== 'string' || !ID_RE.test(input.orderId.trim())) {
    return { ok: false, error: 'orderId must be 1–128 URL-safe characters.' };
  }
  if (!normalizePubkey(input.counterpartyPubkey)) {
    return { ok: false, error: 'counterpartyPubkey must be a valid Nostr pubkey.' };
  }
  if (!parseListingAddressTag(input.listingAddress)) {
    return { ok: false, error: 'listingAddress must be a valid 30402:<pubkey>:<slug> coordinate.' };
  }
  if (input.role !== 'buyer' && input.role !== 'seller') {
    return { ok: false, error: 'role must be "buyer" or "seller".' };
  }
  if (input.outcome !== undefined && input.outcome !== 'completed') {
    return { ok: false, error: 'outcome must be "completed".' };
  }
  return { ok: true };
}

/**
 * Build a privacy-preserving `kind: 30403` completion receipt template.
 * Contains ZERO amounts, addresses, txids, or private order details.
 */
export function buildOrderReceiptTemplate(input: OrderReceiptInput): UnsignedEventTemplate {
  const valid = validateOrderReceiptInput(input);
  if (!valid.ok) throw new Error(valid.error);

  const counterparty = normalizePubkey(input.counterpartyPubkey)!;
  const parsedCoord = parseListingAddressTag(input.listingAddress)!;
  const canonicalCoord = listingAddressTag(parsedCoord.pubkey, parsedCoord.slug);

  const tags: string[][] = [];
  if (input.protect) tags.push(['-']);
  tags.push(
    ['d', input.orderId.trim()],
    ['p', counterparty],
    ['a', canonicalCoord],
    ['role', input.role],
    ['outcome', 'completed'],
    ['client', 'scruple-marketplace'],
  );

  return {
    kind: NOSTR_KINDS.ORDER_RECEIPT,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: '',
  };
}

export function parseOrderReceiptEvent(event: NostrEvent): OrderReceipt | null {
  if (!event || event.kind !== NOSTR_KINDS.ORDER_RECEIPT) return null;

  const orderId = getTagValue(event.tags, 'd')?.trim() ?? null;
  if (!orderId || !ID_RE.test(orderId)) return null;

  const counterpartyPubkey = normalizePubkey(getTagValue(event.tags, 'p'));
  if (!counterpartyPubkey) return null;

  const parsedCoord = parseListingAddressTag(getTagValue(event.tags, 'a'));
  if (!parsedCoord) return null;

  const role = getTagValue(event.tags, 'role');
  if (role !== 'buyer' && role !== 'seller') return null;

  const outcome = getTagValue(event.tags, 'outcome');
  if (outcome !== 'completed') return null;

  return {
    id: event.id,
    orderId,
    pubkey: event.pubkey,
    counterpartyPubkey,
    listingAddress: listingAddressTag(parsedCoord.pubkey, parsedCoord.slug),
    role,
    outcome: 'completed',
    createdAt: event.created_at,
    event,
  };
}

// ---------------------------------------------------------------------------
// 4. Marketplace Review / Dispute (kind: 30404)
// ---------------------------------------------------------------------------

export interface MarketplaceReview {
  id: string;
  reviewId: string;
  pubkey: string;
  merchantPubkey: string;
  listingAddress: string | null;
  orderId: string | null;
  rating: ReviewStarRating;
  sentiment: ReviewSentiment;
  kindType: ReviewKindType;
  tags: string[];
  content: string;
  createdAt: number;
  event: NostrEvent;
}

export interface MarketplaceReviewInput {
  reviewId?: string;
  merchantPubkey: string;
  listingAddress?: string | null;
  orderId?: string | null;
  rating: ReviewStarRating;
  kindType?: ReviewKindType;
  tags?: readonly string[];
  content: string;
  protect?: boolean;
  createdAt?: number;
}

export function validateReviewInput(input: MarketplaceReviewInput): ValidationResult {
  const merchantPk = normalizePubkey(input.merchantPubkey);
  if (!merchantPk) {
    return { ok: false, error: 'merchantPubkey must be a valid Nostr pubkey.' };
  }
  const effectiveReviewId = (
    input.reviewId ??
    input.orderId ??
    input.listingAddress ??
    ''
  ).trim();
  if (!effectiveReviewId || !ID_RE.test(effectiveReviewId)) {
    return { ok: false, error: 'reviewId (or orderId / listingAddress) must be 1–128 URL-safe chars.' };
  }
  if (input.listingAddress !== undefined && input.listingAddress !== null && input.listingAddress.trim()) {
    const parsedCoord = parseListingAddressTag(input.listingAddress);
    if (!parsedCoord) {
      return { ok: false, error: 'listingAddress must be a valid 30402:<pubkey>:<slug> coordinate.' };
    }
    if (parsedCoord.pubkey !== merchantPk) {
      return { ok: false, error: 'listingAddress merchant pubkey must match merchantPubkey.' };
    }
  }
  if (input.orderId !== undefined && input.orderId !== null && input.orderId.trim()) {
    if (!ID_RE.test(input.orderId.trim())) {
      return { ok: false, error: 'orderId must be 1–128 URL-safe characters.' };
    }
  }
  if (!isReviewStarRating(input.rating)) {
    return { ok: false, error: 'rating must be an integer between 1 and 5.' };
  }
  const kindType = input.kindType ?? 'review';
  if (!isReviewKindType(kindType)) {
    return { ok: false, error: 'kindType must be "review" or "dispute".' };
  }
  if (typeof input.content !== 'string' || input.content.trim().length > 4_000) {
    return { ok: false, error: 'Review content must be a string up to 4,000 characters.' };
  }
  if (input.tags) {
    if (input.tags.length > 10) {
      return { ok: false, error: 'Reviews support at most 10 tags.' };
    }
    for (const t of input.tags) {
      if (typeof t !== 'string' || !TAG_RE.test(t.trim().toLowerCase())) {
        return { ok: false, error: `Invalid review tag: ${String(t)}.` };
      }
    }
  }
  return { ok: true };
}

export function buildReviewTemplate(input: MarketplaceReviewInput): UnsignedEventTemplate {
  const valid = validateReviewInput(input);
  if (!valid.ok) throw new Error(valid.error);

  const merchantPk = normalizePubkey(input.merchantPubkey)!;
  const parsedCoord = input.listingAddress ? parseListingAddressTag(input.listingAddress) : null;
  const canonicalCoord = parsedCoord
    ? listingAddressTag(parsedCoord.pubkey, parsedCoord.slug)
    : null;
  const orderId = input.orderId?.trim() || null;
  const reviewId = (input.reviewId?.trim() || orderId || canonicalCoord)!;
  const kindType: ReviewKindType = input.kindType ?? 'review';
  const sentiment = sentimentFromRating(input.rating);

  const tags: string[][] = [];
  if (input.protect) tags.push(['-']);
  tags.push(
    ['d', reviewId],
    ['p', merchantPk],
  );
  if (canonicalCoord) {
    tags.push(['a', canonicalCoord]);
  }
  if (orderId) {
    tags.push(['order', orderId]);
  }
  tags.push(
    ['rating', String(input.rating)],
    ['sentiment', sentiment],
    ['kind_type', kindType],
  );
  const uniqueTags = Array.from(
    new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)),
  );
  for (const t of uniqueTags) {
    tags.push(['t', t]);
  }
  tags.push(['client', 'scruple-marketplace']);

  return {
    kind: NOSTR_KINDS.REVIEW,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: input.content.trim(),
  };
}

export function parseReviewEvent(event: NostrEvent): MarketplaceReview | null {
  if (!event || event.kind !== NOSTR_KINDS.REVIEW) return null;

  const reviewId = getTagValue(event.tags, 'd')?.trim() ?? null;
  if (!reviewId || !ID_RE.test(reviewId)) return null;

  const merchantPubkey = normalizePubkey(getTagValue(event.tags, 'p'));
  if (!merchantPubkey) return null;

  const ratingRaw = getTagValue(event.tags, 'rating');
  const ratingNum = ratingRaw ? Number(ratingRaw) : NaN;
  if (!isReviewStarRating(ratingNum)) return null;

  const sentimentRaw = getTagValue(event.tags, 'sentiment');
  const sentiment = isReviewSentiment(sentimentRaw)
    ? sentimentRaw
    : sentimentFromRating(ratingNum);

  const kindTypeRaw = getTagValue(event.tags, 'kind_type') ?? 'review';
  if (!isReviewKindType(kindTypeRaw)) return null;

  const coordRaw = getTagValue(event.tags, 'a');
  let listingAddress: string | null = null;
  if (coordRaw) {
    const parsedCoord = parseListingAddressTag(coordRaw);
    if (parsedCoord && parsedCoord.pubkey === merchantPubkey) {
      listingAddress = listingAddressTag(parsedCoord.pubkey, parsedCoord.slug);
    }
  }

  const orderRaw = getTagValue(event.tags, 'order')?.trim() ?? null;
  const orderId = orderRaw && ID_RE.test(orderRaw) ? orderRaw : null;

  const tags = Array.from(
    new Set(
      getAllTagValues(event.tags, 't')
        .map((t) => t.trim().toLowerCase())
        .filter((t) => TAG_RE.test(t)),
    ),
  );

  return {
    id: event.id,
    reviewId,
    pubkey: event.pubkey,
    merchantPubkey,
    listingAddress,
    orderId,
    rating: ratingNum,
    sentiment,
    kindType: kindTypeRaw,
    tags,
    content: typeof event.content === 'string' ? event.content : '',
    createdAt: event.created_at,
    event,
  };
}

// ---------------------------------------------------------------------------
// 5. Merchant Review Reply (kind: 30405)
// ---------------------------------------------------------------------------

export interface ReviewReply {
  id: string;
  pubkey: string;
  reviewEventId: string;
  reviewerPubkey: string;
  listingAddress: string | null;
  content: string;
  createdAt: number;
  event: NostrEvent;
}

export interface ReviewReplyInput {
  reviewEventId: string;
  reviewerPubkey: string;
  listingAddress?: string | null;
  content: string;
  protect?: boolean;
  createdAt?: number;
}

export function validateReviewReplyInput(input: ReviewReplyInput): ValidationResult {
  if (typeof input.reviewEventId !== 'string' || !HEX_64_RE.test(input.reviewEventId.trim())) {
    return { ok: false, error: 'reviewEventId must be a 64-character hex event ID.' };
  }
  if (!normalizePubkey(input.reviewerPubkey)) {
    return { ok: false, error: 'reviewerPubkey must be a valid Nostr pubkey.' };
  }
  if (input.listingAddress !== undefined && input.listingAddress !== null && input.listingAddress.trim()) {
    if (!parseListingAddressTag(input.listingAddress)) {
      return { ok: false, error: 'listingAddress must be a valid 30402:<pubkey>:<slug> coordinate.' };
    }
  }
  if (typeof input.content !== 'string' || !input.content.trim() || input.content.trim().length > 2_000) {
    return { ok: false, error: 'Reply content must be between 1 and 2,000 characters.' };
  }
  return { ok: true };
}

export function buildReviewReplyTemplate(input: ReviewReplyInput): UnsignedEventTemplate {
  const valid = validateReviewReplyInput(input);
  if (!valid.ok) throw new Error(valid.error);

  const reviewEventId = input.reviewEventId.trim().toLowerCase();
  const reviewerPubkey = normalizePubkey(input.reviewerPubkey)!;
  const parsedCoord = input.listingAddress ? parseListingAddressTag(input.listingAddress) : null;

  const tags: string[][] = [];
  if (input.protect) tags.push(['-']);
  tags.push(
    ['d', reviewEventId],
    ['e', reviewEventId],
    ['p', reviewerPubkey],
  );
  if (parsedCoord) {
    tags.push(['a', listingAddressTag(parsedCoord.pubkey, parsedCoord.slug)]);
  }
  tags.push(['client', 'scruple-marketplace']);

  return {
    kind: NOSTR_KINDS.REVIEW_REPLY,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: input.content.trim(),
  };
}

export function parseReviewReplyEvent(event: NostrEvent): ReviewReply | null {
  if (!event || event.kind !== NOSTR_KINDS.REVIEW_REPLY) return null;

  const reviewEventId = (
    getTagValue(event.tags, 'e') ??
    getTagValue(event.tags, 'd') ??
    ''
  )
    .trim()
    .toLowerCase();
  if (!HEX_64_RE.test(reviewEventId)) return null;

  const reviewerPubkey = normalizePubkey(getTagValue(event.tags, 'p'));
  if (!reviewerPubkey) return null;

  const content = typeof event.content === 'string' ? event.content.trim() : '';
  if (!content) return null;

  const coordRaw = getTagValue(event.tags, 'a');
  const parsedCoord = coordRaw ? parseListingAddressTag(coordRaw) : null;
  const listingAddress = parsedCoord
    ? listingAddressTag(parsedCoord.pubkey, parsedCoord.slug)
    : null;

  return {
    id: event.id,
    pubkey: event.pubkey,
    reviewEventId,
    reviewerPubkey,
    listingAddress,
    content,
    createdAt: event.created_at,
    event,
  };
}
