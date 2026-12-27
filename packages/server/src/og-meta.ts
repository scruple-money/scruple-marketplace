import type { DatabaseSync } from '@scruple-marketplace/shared/db';
import {
  NOSTR_KINDS,
  formatPriceXsl,
  normalizePubkey,
  parseListingEvent,
  parseStallEvent,
  truncateNpub,
  type NostrEvent,
} from '@scruple-marketplace/shared';

export const DEFAULT_PUBLIC_ORIGIN = 'https://marketplace.scruple.money';

export interface OgMetadata {
  title: string;
  description: string;
  url: string;
  image: string;
  type: 'website' | 'product' | 'profile';
}

interface RawEventRow {
  raw_json: string;
}

interface CountRow {
  cnt: number;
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

function collapseWhitespace(raw: string, maxLen = 220): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>\[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function resolveAbsoluteImageUrl(rawImage: string | null | undefined, publicOrigin: string): string {
  const fallback = `${publicOrigin}/og-image.png`;
  if (!rawImage || !rawImage.trim()) return fallback;
  const trimmed = rawImage.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return `${publicOrigin}${trimmed}`;
  return fallback;
}

function parseRawEvent(row: RawEventRow | undefined): NostrEvent | null {
  if (!row || typeof row.raw_json !== 'string') return null;
  try {
    return JSON.parse(row.raw_json) as NostrEvent;
  } catch {
    return null;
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

function lookupListingOg(
  db: DatabaseSync,
  rawPubkey: string,
  rawSlug: string,
  publicOrigin: string,
): OgMetadata | null {
  const pubkey = normalizePubkey(rawPubkey);
  const slug = rawSlug.trim().toLowerCase();
  if (!pubkey || !slug) return null;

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
    if (!ev) return null;

    const listing = parseListingEvent(ev);
    if (!listing) return null;

    const price = formatPriceXsl(listing.priceGrains);
    const railsLabel = listing.acceptedRails
      .map((r) => (r === 'xsl-ecash' ? 'SIP-0002 eCash' : 'Scruple L1'))
      .join(' & ');

    const baseDesc = listing.summary || collapseWhitespace(listing.description, 180);
    const description = baseDesc
      ? collapseWhitespace(`${price} (${railsLabel}) — ${baseDesc}`, 240)
      : `${listing.title} available for ${price} via ${railsLabel} on Scruple Marketplace.`;

    return {
      title: `${listing.title} · ${price} — Scruple Marketplace`,
      description,
      url: `${publicOrigin}/listing/${listing.pubkey}/${encodeURIComponent(listing.slug)}`,
      image: resolveAbsoluteImageUrl(listing.images[0], publicOrigin),
      type: 'product',
    };
  } catch {
    return null;
  }
}

function lookupMerchantOg(
  db: DatabaseSync,
  rawPubkey: string,
  publicOrigin: string,
): OgMetadata | null {
  const pubkey = normalizePubkey(rawPubkey);
  if (!pubkey) return null;

  try {
    const stallRow = db
      .prepare(
        `SELECT raw_json FROM events
         WHERE kind = ? AND pubkey = ? AND moderation_status = 'approved'
         ORDER BY created_at DESC, id ASC
         LIMIT 1`,
      )
      .get(NOSTR_KINDS.MERCHANT_STALL, pubkey) as RawEventRow | undefined;
    const stallEvent = parseRawEvent(stallRow);
    const stall = stallEvent ? parseStallEvent(stallEvent) : null;
    const profile = queryProfileMeta(db, pubkey);

    if (!stall && !profile) return null;

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM events
         WHERE kind = ? AND pubkey = ? AND moderation_status = 'approved'`,
      )
      .get(NOSTR_KINDS.LISTING, pubkey) as CountRow | undefined;
    const listingCount = Number(countRow?.cnt ?? 0);

    const displayName = stall?.name || profile?.name || truncateNpub(pubkey);
    const countSuffix =
      listingCount > 0 ? ` · ${listingCount} ${listingCount === 1 ? 'listing' : 'listings'}` : '';
    const baseDesc =
      stall?.tagline ||
      (stall?.description ? collapseWhitespace(stall.description, 190) : '') ||
      profile?.about ||
      'Non-custodial Scruple merchant storefront settled directly over L1 XSL & SIP-0002 eCash.';

    return {
      title: `${displayName} — Scruple Marketplace`,
      description: collapseWhitespace(`${baseDesc}${countSuffix}`, 240),
      url: `${publicOrigin}/merchant/${pubkey}`,
      image: resolveAbsoluteImageUrl(
        stall?.bannerUrl ?? stall?.avatarUrl ?? profile?.picture,
        publicOrigin,
      ),
      type: 'profile',
    };
  } catch {
    return null;
  }
}

/**
 * Resolve dynamic Open Graph metadata from SQLite for `/listing/:pubkey/:slug`
 * and `/merchant/:pubkey` routes. Returns `null` for non-matching or unknown routes.
 */
export function resolveDynamicOgMetadata(
  pathname: string,
  publicOrigin: string,
  db: DatabaseSync,
): OgMetadata | null {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';

  const listingMatch = cleanPath.match(/^\/listing\/([^/]+)\/([^/]+)$/);
  if (listingMatch) {
    return lookupListingOg(db, listingMatch[1], listingMatch[2], publicOrigin);
  }

  const merchantMatch = cleanPath.match(/^\/merchant\/([^/]+)$/);
  if (merchantMatch) {
    return lookupMerchantOg(db, merchantMatch[1], publicOrigin);
  }

  return null;
}

/**
 * Rewrite `index.html` with resolved `publicOrigin` and optional dynamic Open Graph /
 * Twitter Card `<meta>` tags for shared `/listing/<pubkey>/<slug>` or `/merchant/<pubkey>` links.
 */
export function injectDynamicOgMeta(
  rawHtml: string,
  pathname: string,
  publicOrigin: string,
  db?: DatabaseSync,
): string {
  let html = rawHtml
    .replaceAll('__PUBLIC_URL__', publicOrigin)
    .replaceAll(DEFAULT_PUBLIC_ORIGIN, publicOrigin)
    .replaceAll('content="/og-image.png"', `content="${publicOrigin}/og-image.png"`);

  if (!db) return html;

  const og = resolveDynamicOgMetadata(pathname, publicOrigin, db);
  if (!og) return html;

  // Strip existing static title / OG / Twitter / canonical tags before injecting route-specific ones
  html = html
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(og.title)}</title>`)
    .replace(/<meta\s+[^>]*name=["']description["'][^>]*>\s*/gi, '')
    .replace(/<meta\s+[^>]*property=["']og:(?:title|description|image|url|type)["'][^>]*>\s*/gi, '')
    .replace(/<meta\s+[^>]*name=["']twitter:(?:card|title|description|image)["'][^>]*>\s*/gi, '')
    .replace(/<link\s+[^>]*rel=["']canonical["'][^>]*>\s*/gi, '');

  const injectedTags = [
    `    <meta name="description" content="${escapeHtmlAttr(og.description)}" />`,
    `    <link rel="canonical" href="${escapeHtmlAttr(og.url)}" />`,
    `    <meta property="og:type" content="${escapeHtmlAttr(og.type)}" />`,
    `    <meta property="og:title" content="${escapeHtmlAttr(og.title)}" />`,
    `    <meta property="og:description" content="${escapeHtmlAttr(og.description)}" />`,
    `    <meta property="og:url" content="${escapeHtmlAttr(og.url)}" />`,
    `    <meta property="og:image" content="${escapeHtmlAttr(og.image)}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${escapeHtmlAttr(og.title)}" />`,
    `    <meta name="twitter:description" content="${escapeHtmlAttr(og.description)}" />`,
    `    <meta name="twitter:image" content="${escapeHtmlAttr(og.image)}" />`,
  ].join('\n');

  if (/<\/head>/i.test(html)) {
    html = html.replace(/<\/head>/i, `${injectedTags}\n  </head>`);
  } else {
    html = `${injectedTags}\n${html}`;
  }

  return html;
}
