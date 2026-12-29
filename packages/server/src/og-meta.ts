import type { DatabaseSync } from '@scruple-marketplace/shared/db';
import {
  NOSTR_KINDS,
  computeListingReputation,
  computeMerchantReputation,
  getCategoryBySlug,
  listingAddressTag,
  normalizePubkey,
  parseListingEvent,
  parseReviewEvent,
  parseStallEvent,
  truncateNpub,
  type MarketplaceListing,
  type MarketplaceReview,
  type MerchantStall,
  type NostrEvent,
  type ScrupleRail,
} from '@scruple-marketplace/shared';

export const DEFAULT_PUBLIC_ORIGIN = 'https://marketplace.scruple.money';
export const SITE_NAME = 'Scruple Marketplace';
export const SEO_JSONLD_SCRIPT_ID = 'scruple-seo-jsonld';

export interface OgMetadata {
  title: string;
  description: string;
  url: string;
  canonical: string;
  image: string;
  type: 'website' | 'product' | 'profile';
  siteName: string;
  robots: 'index, follow' | 'noindex, nofollow';
  jsonLd?: Record<string, unknown> | Record<string, unknown>[];
}

interface RawEventRow {
  raw_json: string;
}

const HOME_TITLE = 'Scruple Marketplace — Buy & Sell Goods and Services with Scruple';
const HOME_DESCRIPTION =
  'Buy and sell physical goods, digital products, and fixed-price services directly with Scruple eCash or on-chain XSL. Private encrypted checkout, direct payments, and verified reviews.';

const SELL_TITLE = 'Sell on Scruple Marketplace — List Products & Services';
const SELL_DESCRIPTION =
  'Create your storefront and list physical goods, digital downloads, or fixed-price services paid directly in Scruple eCash or on-chain XSL.';

function normalizeOrigin(publicOrigin: string): string {
  const trimmed = publicOrigin.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_PUBLIC_ORIGIN;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function serializeJsonLd(data: Record<string, unknown> | Record<string, unknown>[]): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function collapseWhitespace(raw: string, maxLen = 190): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLen * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${trimmed.trimEnd()}…`;
}

function encodePathSegments(pathname: string): string {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return '/';
  return clean
    .split('/')
    .map((segment, idx) => (idx === 0 ? '' : encodeURIComponent(segment)))
    .join('/');
}

function tryDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function resolveAbsoluteImageUrl(
  rawImage: string | null | undefined,
  publicOrigin: string,
): string {
  const fallback = `${publicOrigin}/og-image.png`;
  if (!rawImage || !rawImage.trim()) return fallback;
  const trimmed = rawImage.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return `${publicOrigin}${trimmed}`;
  return fallback;
}

function formatConsumerRails(rails: readonly ScrupleRail[]): string {
  const hasEcash = rails.includes('xsl-ecash');
  const hasOnChain = rails.includes('xsl-l1');
  if (hasEcash && hasOnChain) return 'Scruple eCash or on-chain XSL';
  if (hasOnChain) return 'on-chain Scruple (XSL)';
  return 'Scruple eCash';
}

function parseRawEvent(row: RawEventRow | undefined): NostrEvent | null {
  if (!row || typeof row.raw_json !== 'string') return null;
  try {
    return JSON.parse(row.raw_json) as NostrEvent;
  } catch {
    return null;
  }
}

function isPubkeyBlocked(db: DatabaseSync, pubkey: string): boolean {
  try {
    const row = db
      .prepare('SELECT 1 AS blocked FROM blocked_pubkeys WHERE pubkey = ? LIMIT 1')
      .get(pubkey) as { blocked: number } | undefined;
    return row !== undefined;
  } catch {
    return false;
  }
}

function queryProfileMeta(
  db: DatabaseSync,
  pubkey: string,
): { name?: string; about?: string; picture?: string } | null {
  try {
    const row = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ? AND pubkey = ? AND moderation_status = 'approved'
         ORDER BY created_at DESC, id ASC
         LIMIT 1`,
      )
      .get(NOSTR_KINDS.METADATA, pubkey) as RawEventRow | undefined;
    const ev = parseRawEvent(row);
    if (!ev) return null;
    const meta = JSON.parse(ev.content) as Record<string, unknown>;
    return {
      name:
        (typeof meta.display_name === 'string' && meta.display_name.trim()) ||
        (typeof meta.name === 'string' && meta.name.trim()) ||
        undefined,
      about: typeof meta.about === 'string' && meta.about.trim() ? meta.about.trim() : undefined,
      picture:
        typeof meta.picture === 'string' && meta.picture.trim() ? meta.picture.trim() : undefined,
    };
  } catch {
    return null;
  }
}

function queryApprovedStall(db: DatabaseSync, pubkey: string): MerchantStall | null {
  try {
    const row = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ? AND pubkey = ? AND moderation_status = 'approved'
         ORDER BY created_at DESC, id ASC
         LIMIT 1`,
      )
      .get(NOSTR_KINDS.MERCHANT_STALL, pubkey) as RawEventRow | undefined;
    const ev = parseRawEvent(row);
    return ev ? parseStallEvent(ev) : null;
  } catch {
    return null;
  }
}

function queryActiveApprovedListingsForMerchant(
  db: DatabaseSync,
  pubkey: string,
): MarketplaceListing[] {
  try {
    const rows = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ? AND pubkey = ? AND moderation_status = 'approved'
         ORDER BY created_at DESC, id ASC`,
      )
      .all(NOSTR_KINDS.LISTING, pubkey) as unknown as RawEventRow[];

    const seenSlugs = new Set<string>();
    const active: MarketplaceListing[] = [];
    for (const row of rows) {
      const ev = parseRawEvent(row);
      if (!ev) continue;
      const parsed = parseListingEvent(ev);
      if (!parsed || seenSlugs.has(parsed.slug)) continue;
      seenSlugs.add(parsed.slug);
      if (parsed.status === 'active') {
        active.push(parsed);
      }
    }
    return active;
  } catch {
    return [];
  }
}

function queryApprovedReviewsForListing(
  db: DatabaseSync,
  listingCoord: string,
): MarketplaceReview[] {
  try {
    const rows = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ?
           AND moderation_status = 'approved'
           AND pubkey NOT IN (SELECT pubkey FROM blocked_pubkeys)
           AND tags_json LIKE ?
         ORDER BY created_at DESC, id ASC`,
      )
      .all(NOSTR_KINDS.REVIEW, `%"${listingCoord}"%`) as unknown as RawEventRow[];

    const reviews: MarketplaceReview[] = [];
    for (const row of rows) {
      const ev = parseRawEvent(row);
      if (!ev) continue;
      const parsed = parseReviewEvent(ev);
      if (parsed && parsed.listingAddress === listingCoord) {
        reviews.push(parsed);
      }
    }
    return reviews;
  } catch {
    return [];
  }
}

function queryApprovedReviewsForMerchant(
  db: DatabaseSync,
  merchantPubkey: string,
): MarketplaceReview[] {
  try {
    const rows = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ?
           AND moderation_status = 'approved'
           AND pubkey NOT IN (SELECT pubkey FROM blocked_pubkeys)
           AND tags_json LIKE ?
         ORDER BY created_at DESC, id ASC`,
      )
      .all(NOSTR_KINDS.REVIEW, `%"${merchantPubkey}"%`) as unknown as RawEventRow[];

    const reviews: MarketplaceReview[] = [];
    for (const row of rows) {
      const ev = parseRawEvent(row);
      if (!ev) continue;
      const parsed = parseReviewEvent(ev);
      if (parsed && parsed.merchantPubkey === merchantPubkey) {
        reviews.push(parsed);
      }
    }
    return reviews;
  } catch {
    return [];
  }
}

function buildNotFoundListingMeta(cleanPath: string, origin: string): OgMetadata {
  const url = `${origin}${encodePathSegments(cleanPath)}`;
  return {
    title: `Listing Not Found — ${SITE_NAME}`,
    description: `This listing is unavailable or no longer active on ${SITE_NAME}.`,
    url,
    canonical: url,
    image: `${origin}/og-image.png`,
    type: 'website',
    siteName: SITE_NAME,
    robots: 'noindex, nofollow',
  };
}

function buildNotFoundMerchantMeta(cleanPath: string, origin: string): OgMetadata {
  const url = `${origin}${encodePathSegments(cleanPath)}`;
  return {
    title: `Storefront Not Found — ${SITE_NAME}`,
    description: `This merchant storefront could not be found on ${SITE_NAME}.`,
    url,
    canonical: url,
    image: `${origin}/og-image.png`,
    type: 'website',
    siteName: SITE_NAME,
    robots: 'noindex, nofollow',
  };
}

function lookupListingMeta(
  db: DatabaseSync | undefined,
  rawPubkey: string,
  rawSlug: string,
  cleanPath: string,
  origin: string,
): OgMetadata {
  if (!db) return buildNotFoundListingMeta(cleanPath, origin);

  const pubkey = normalizePubkey(tryDecodeUriComponent(rawPubkey));
  const slug = tryDecodeUriComponent(rawSlug).trim().toLowerCase();
  if (!pubkey || !slug || isPubkeyBlocked(db, pubkey)) {
    return buildNotFoundListingMeta(cleanPath, origin);
  }

  try {
    const row = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ? AND pubkey = ? AND d_tag = ? AND moderation_status = 'approved'
         ORDER BY created_at DESC, id ASC
         LIMIT 1`,
      )
      .get(NOSTR_KINDS.LISTING, pubkey, slug) as RawEventRow | undefined;
    const ev = parseRawEvent(row);
    if (!ev) return buildNotFoundListingMeta(cleanPath, origin);

    const listing = parseListingEvent(ev);
    if (!listing) return buildNotFoundListingMeta(cleanPath, origin);

    const stall = queryApprovedStall(db, listing.pubkey);
    const profile = queryProfileMeta(db, listing.pubkey);
    const merchantName = stall?.name || profile?.name || truncateNpub(listing.pubkey);
    const merchantUrl = `${origin}/merchant/${listing.pubkey}`;
    const canonicalUrl = `${origin}/listing/${listing.pubkey}/${encodeURIComponent(listing.slug)}`;

    const priceLabel = `${listing.priceXsl} XSL`;
    const railsLabel = formatConsumerRails(listing.acceptedRails);
    const rawExcerpt = listing.summary
      ? collapseWhitespace(listing.summary, 165)
      : collapseWhitespace(listing.description, 165);
    const description = rawExcerpt
      ? collapseWhitespace(`${priceLabel} · ${rawExcerpt}`, 195)
      : collapseWhitespace(
          `${listing.title} for ${priceLabel}. Pay directly with ${railsLabel} on ${SITE_NAME}.`,
          195,
        );

    const imageUrls =
      listing.images.length > 0
        ? listing.images.map((img) => resolveAbsoluteImageUrl(img, origin))
        : [`${origin}/og-image.png`];
    const primaryImage = imageUrls[0]!;

    const categoryName = getCategoryBySlug(listing.category)?.name ?? listing.category;
    const inStock =
      listing.status === 'active' && (listing.stock === null || listing.stock > 0);

    const listingCoord = listingAddressTag(listing.pubkey, listing.slug);
    const approvedReviews = queryApprovedReviewsForListing(db, listingCoord);
    const reputation = computeListingReputation(listingCoord, approvedReviews, new Map());

    const schemaDescription =
      collapseWhitespace(listing.summary || listing.description, 320) || description;

    const jsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': listing.listingType === 'service' ? 'Service' : 'Product',
      name: listing.title,
      description: schemaDescription,
      url: canonicalUrl,
      image: imageUrls,
      category: categoryName,
      offers: {
        '@type': 'Offer',
        price: listing.priceXsl,
        priceCurrency: 'XSL',
        availability: inStock
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
        url: canonicalUrl,
        seller: {
          '@type': 'Organization',
          name: merchantName,
          url: merchantUrl,
        },
      },
    };

    if (reputation.totalReviews > 0) {
      jsonLd.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: reputation.averageRating,
        reviewCount: reputation.totalReviews,
        bestRating: 5,
        worstRating: 1,
      };
    }

    return {
      title: `${listing.title} — ${SITE_NAME}`,
      description,
      url: canonicalUrl,
      canonical: canonicalUrl,
      image: primaryImage,
      type: 'product',
      siteName: SITE_NAME,
      robots: 'index, follow',
      jsonLd,
    };
  } catch {
    return buildNotFoundListingMeta(cleanPath, origin);
  }
}

function lookupMerchantMeta(
  db: DatabaseSync | undefined,
  rawPubkey: string,
  cleanPath: string,
  origin: string,
): OgMetadata {
  if (!db) return buildNotFoundMerchantMeta(cleanPath, origin);

  const pubkey = normalizePubkey(tryDecodeUriComponent(rawPubkey));
  if (!pubkey || isPubkeyBlocked(db, pubkey)) {
    return buildNotFoundMerchantMeta(cleanPath, origin);
  }

  try {
    const stall = queryApprovedStall(db, pubkey);
    const profile = queryProfileMeta(db, pubkey);
    const activeListings = queryActiveApprovedListingsForMerchant(db, pubkey);
    const listingCount = activeListings.length;

    if (!stall && !profile && listingCount === 0) {
      return buildNotFoundMerchantMeta(cleanPath, origin);
    }

    const displayName = stall?.name || profile?.name || truncateNpub(pubkey);
    const canonicalUrl = `${origin}/merchant/${pubkey}`;
    const countSuffix =
      listingCount > 0
        ? ` · ${listingCount} ${listingCount === 1 ? 'listing' : 'listings'}`
        : '';
    const baseDesc =
      (stall?.tagline ? collapseWhitespace(stall.tagline, 155) : '') ||
      (stall?.description ? collapseWhitespace(stall.description, 155) : '') ||
      (profile?.about ? collapseWhitespace(profile.about, 155) : '') ||
      `Shop goods and services from ${displayName} on ${SITE_NAME} with Scruple.`;

    const description = collapseWhitespace(`${baseDesc}${countSuffix}`, 195);
    const image = resolveAbsoluteImageUrl(
      stall?.bannerUrl ?? stall?.avatarUrl ?? profile?.picture,
      origin,
    );

    const approvedReviews = queryApprovedReviewsForMerchant(db, pubkey);
    const reputation = computeMerchantReputation(pubkey, approvedReviews, new Map());

    const jsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Store',
      name: displayName,
      description,
      url: canonicalUrl,
      image,
    };

    if (reputation.totalReviews > 0) {
      jsonLd.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: reputation.averageRating,
        reviewCount: reputation.totalReviews,
        bestRating: 5,
        worstRating: 1,
      };
    }

    return {
      title: `${displayName} — ${SITE_NAME}`,
      description,
      url: canonicalUrl,
      canonical: canonicalUrl,
      image,
      type: 'profile',
      siteName: SITE_NAME,
      robots: 'index, follow',
      jsonLd,
    };
  } catch {
    return buildNotFoundMerchantMeta(cleanPath, origin);
  }
}

/**
 * Resolve full SEO, Open Graph, Twitter Card, robots, canonical, and Schema.org JSON-LD
 * metadata for EVERY route on Scruple Marketplace.
 */
export function resolveDynamicOgMetadata(
  pathname: string,
  publicOrigin: string,
  db?: DatabaseSync,
): OgMetadata {
  const origin = normalizeOrigin(publicOrigin);
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const defaultImage = `${origin}/og-image.png`;

  // 1. Homepage / Catalog (`/`)
  if (cleanPath === '/') {
    const canonical = `${origin}/`;
    return {
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      url: canonical,
      canonical,
      image: defaultImage,
      type: 'website',
      siteName: SITE_NAME,
      robots: 'index, follow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebSite',
            name: SITE_NAME,
            url: canonical,
            description: HOME_DESCRIPTION,
            potentialAction: {
              '@type': 'SearchAction',
              target: {
                '@type': 'EntryPoint',
                urlTemplate: `${origin}/?q={search_term_string}`,
              },
              'query-input': 'required name=search_term_string',
            },
          },
          {
            '@type': 'Organization',
            name: SITE_NAME,
            url: canonical,
            logo: defaultImage,
          },
        ],
      },
    };
  }

  // 2. Listing Detail (`/listing/:pubkey/:slug`)
  const listingMatch = cleanPath.match(/^\/listing\/([^/]+)\/([^/]+)$/);
  if (listingMatch) {
    return lookupListingMeta(db, listingMatch[1], listingMatch[2], cleanPath, origin);
  }

  // 3. Merchant Storefront (`/merchant/:pubkey`)
  const merchantMatch = cleanPath.match(/^\/merchant\/([^/]+)$/);
  if (merchantMatch) {
    return lookupMerchantMeta(db, merchantMatch[1], cleanPath, origin);
  }

  // 4. Seller Onboarding / Dashboard (`/sell`)
  if (cleanPath === '/sell') {
    const canonical = `${origin}/sell`;
    return {
      title: SELL_TITLE,
      description: SELL_DESCRIPTION,
      url: canonical,
      canonical,
      image: defaultImage,
      type: 'website',
      siteName: SITE_NAME,
      robots: 'index, follow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: SELL_TITLE,
        description: SELL_DESCRIPTION,
        url: canonical,
        isPartOf: {
          '@type': 'WebSite',
          name: SITE_NAME,
          url: `${origin}/`,
        },
      },
    };
  }

  // 5. Private Orders (`/orders` and `/orders/:id`)
  if (cleanPath === '/orders' || /^\/orders\/[^/]+$/.test(cleanPath)) {
    const url = `${origin}${encodePathSegments(cleanPath)}`;
    return {
      title: `Your Orders — ${SITE_NAME}`,
      description: `Track your purchases, sales, and private order updates on ${SITE_NAME}.`,
      url,
      canonical: url,
      image: defaultImage,
      type: 'website',
      siteName: SITE_NAME,
      robots: 'noindex, nofollow',
    };
  }

  // 6. Private Messages (`/messages` and `/messages/:peer`)
  if (cleanPath === '/messages' || /^\/messages\/[^/]+$/.test(cleanPath)) {
    const url = `${origin}${encodePathSegments(cleanPath)}`;
    return {
      title: `Messages — ${SITE_NAME}`,
      description: `Private end-to-end encrypted messages with buyers and sellers on ${SITE_NAME}.`,
      url,
      canonical: url,
      image: defaultImage,
      type: 'website',
      siteName: SITE_NAME,
      robots: 'noindex, nofollow',
    };
  }

  // 7. Marketplace Admin (`/admin` and any nested admin path)
  if (cleanPath === '/admin' || cleanPath.startsWith('/admin/')) {
    const url = `${origin}/admin`;
    return {
      title: `Marketplace Admin — ${SITE_NAME}`,
      description: `Moderation console and marketplace management for ${SITE_NAME}.`,
      url,
      canonical: url,
      image: defaultImage,
      type: 'website',
      siteName: SITE_NAME,
      robots: 'noindex, nofollow',
    };
  }

  // 8. Any other unknown path (404)
  const fallbackUrl = `${origin}${encodePathSegments(cleanPath)}`;
  return {
    title: `Page Not Found — ${SITE_NAME}`,
    description: `The page you requested could not be found on ${SITE_NAME}.`,
    url: fallbackUrl,
    canonical: fallbackUrl,
    image: defaultImage,
    type: 'website',
    siteName: SITE_NAME,
    robots: 'noindex, nofollow',
  };
}

/**
 * Rewrite `index.html` with resolved `publicOrigin`, route-specific SEO `<title>`,
 * `<meta>` tags (description, robots, Open Graph, Twitter Card), `<link rel="canonical">`,
 * and XSS-safe Schema.org JSON-LD `<script id="scruple-seo-jsonld">`.
 */
export function injectDynamicOgMeta(
  rawHtml: string,
  pathname: string,
  publicOrigin: string,
  db?: DatabaseSync,
): string {
  const origin = normalizeOrigin(publicOrigin);
  let html = rawHtml
    .replaceAll('__PUBLIC_URL__', origin)
    .replaceAll(DEFAULT_PUBLIC_ORIGIN, origin)
    .replaceAll('content="/og-image.png"', `content="${origin}/og-image.png"`);

  const meta = resolveDynamicOgMetadata(pathname, origin, db);

  // Strip existing static SEO/OG/Twitter/canonical/JSON-LD tags before injecting route-specific ones
  html = html
    .replace(/<meta\s+[^>]*name=["']description["'][^>]*>\s*/gi, '')
    .replace(/<meta\s+[^>]*name=["']robots["'][^>]*>\s*/gi, '')
    .replace(
      /<meta\s+[^>]*property=["']og:(?:type|site_name|title|description|image(?::(?:width|height|alt))?|url)["'][^>]*>\s*/gi,
      '',
    )
    .replace(
      /<meta\s+[^>]*name=["']twitter:(?:card|title|description|image(?::alt)?)["'][^>]*>\s*/gi,
      '',
    )
    .replace(/<link\s+[^>]*rel=["']canonical["'][^>]*>\s*/gi, '')
    .replace(
      new RegExp(
        `<script\\s+[^>]*id=["']${SEO_JSONLD_SCRIPT_ID}["'][^>]*>[\\s\\S]*?<\\/script>\\s*`,
        'gi',
      ),
      '',
    );

  const hasTitleTag = /<title>[\s\S]*?<\/title>/i.test(html);
  if (hasTitleTag) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(meta.title)}</title>`);
  }

  const injectedLines: string[] = [];
  if (!hasTitleTag) {
    injectedLines.push(`    <title>${escapeHtmlText(meta.title)}</title>`);
  }
  const isDefaultOgImage = meta.image === `${origin}/og-image.png`;
  injectedLines.push(
    `    <meta name="description" content="${escapeHtmlAttr(meta.description)}" />`,
    `    <meta name="robots" content="${escapeHtmlAttr(meta.robots)}" />`,
    `    <link rel="canonical" href="${escapeHtmlAttr(meta.canonical)}" />`,
    `    <meta property="og:type" content="${escapeHtmlAttr(meta.type)}" />`,
    `    <meta property="og:site_name" content="${escapeHtmlAttr(meta.siteName)}" />`,
    `    <meta property="og:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `    <meta property="og:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `    <meta property="og:url" content="${escapeHtmlAttr(meta.url)}" />`,
    `    <meta property="og:image" content="${escapeHtmlAttr(meta.image)}" />`,
    ...(isDefaultOgImage
      ? [
          `    <meta property="og:image:width" content="1200" />`,
          `    <meta property="og:image:height" content="630" />`,
        ]
      : []),
    `    <meta property="og:image:alt" content="${escapeHtmlAttr(meta.title)}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${escapeHtmlAttr(meta.title)}" />`,
    `    <meta name="twitter:description" content="${escapeHtmlAttr(meta.description)}" />`,
    `    <meta name="twitter:image" content="${escapeHtmlAttr(meta.image)}" />`,
    `    <meta name="twitter:image:alt" content="${escapeHtmlAttr(meta.title)}" />`,
  );

  if (meta.jsonLd) {
    injectedLines.push(
      `    <script id="${SEO_JSONLD_SCRIPT_ID}" type="application/ld+json">${serializeJsonLd(meta.jsonLd)}</script>`,
    );
  }

  const injectedBlock = injectedLines.join('\n');
  if (/<\/head>/i.test(html)) {
    html = html.replace(/<\/head>/i, `${injectedBlock}\n  </head>`);
  } else {
    html = `${injectedBlock}\n${html}`;
  }

  return html;
}
