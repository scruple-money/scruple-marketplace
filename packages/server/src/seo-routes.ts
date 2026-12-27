import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  NOSTR_KINDS,
  normalizePubkey,
  parseListingEvent,
  parseStallEvent,
  type HttpHandler,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import type { DatabaseSync } from '@scruple-marketplace/shared/db';
import { DEFAULT_PUBLIC_ORIGIN } from './og-meta.js';

interface RawEventRow {
  raw_json: string;
}

export interface SeoRouterOptions {
  db: DatabaseSync;
  resolvePublicOrigin: (req: IncomingMessage) => string;
}

function normalizeOrigin(publicOrigin: string): string {
  const trimmed = publicOrigin.trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_PUBLIC_ORIGIN;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function parseRawEvent(row: RawEventRow | undefined): NostrEvent | null {
  if (!row || typeof row.raw_json !== 'string') return null;
  try {
    return JSON.parse(row.raw_json) as NostrEvent;
  } catch {
    return null;
  }
}

function formatIsoLastMod(unixSeconds: number | null | undefined): string | null {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  try {
    return new Date(unixSeconds * 1000).toISOString();
  } catch {
    return null;
  }
}

interface SitemapUrlEntry {
  loc: string;
  lastmod?: string | null;
  changefreq?: 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';
  priority?: string;
}

function renderSitemapUrl(entry: SitemapUrlEntry): string {
  const lines = ['  <url>', `    <loc>${escapeXml(entry.loc)}</loc>`];
  if (entry.lastmod) {
    lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
  }
  if (entry.changefreq) {
    lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
  }
  if (entry.priority) {
    lines.push(`    <priority>${entry.priority}</priority>`);
  }
  lines.push('  </url>');
  return lines.join('\n');
}

/**
 * Generate a dynamic `robots.txt` pointing crawlers to the live sitemap while
 * disallowing private account routes, admin console, API, and MCP endpoints.
 */
export function buildRobotsTxt(publicOrigin: string): string {
  const origin = normalizeOrigin(publicOrigin);
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /orders',
    'Disallow: /messages',
    'Disallow: /api/',
    'Disallow: /mcp',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

/**
 * Dynamically generate a Sitemaps 0.9 XML document from SQLite containing:
 * - Homepage (`/`) and Seller onboarding (`/sell`)
 * - All approved, active listings (`kind: 30402`, excluding `paused`/`sold`)
 * - All approved merchant storefronts (`kind: 30017` or pubkeys with approved active listings)
 *
 * Strictly excludes `pending`, `rejected`, `removed`, blocked pubkeys, and private `kind: 1059` events.
 */
export function buildSitemapXml(db: DatabaseSync, publicOrigin: string): string {
  const origin = normalizeOrigin(publicOrigin);
  const merchantLastMod = new Map<string, number>();
  const listingEntries: SitemapUrlEntry[] = [];
  let latestCatalogTs = 0;

  // 1. Approved active listings (kind: 30402)
  const listingRows = db
    .prepare(
      `SELECT raw_json FROM events
       WHERE kind = ?
         AND moderation_status = 'approved'
         AND pubkey NOT IN (SELECT pubkey FROM blocked_pubkeys)
       ORDER BY created_at DESC, id ASC`,
    )
    .all(NOSTR_KINDS.LISTING) as unknown as RawEventRow[];

  const seenListings = new Set<string>();
  for (const row of listingRows) {
    const ev = parseRawEvent(row);
    if (!ev || ev.kind !== NOSTR_KINDS.LISTING) continue;
    const listing = parseListingEvent(ev);
    if (!listing) continue;

    const dedupeKey = `${listing.pubkey}:${listing.slug}`;
    if (seenListings.has(dedupeKey)) continue;
    seenListings.add(dedupeKey);

    if (listing.status !== 'active') continue;

    const ts = listing.createdAt;
    if (ts > latestCatalogTs) latestCatalogTs = ts;

    const prevMerchantTs = merchantLastMod.get(listing.pubkey) ?? 0;
    if (ts > prevMerchantTs) {
      merchantLastMod.set(listing.pubkey, ts);
    }

    listingEntries.push({
      loc: `${origin}/listing/${listing.pubkey}/${encodeURIComponent(listing.slug)}`,
      lastmod: formatIsoLastMod(ts),
      changefreq: 'weekly',
      priority: '0.8',
    });
  }

  // 2. Approved merchant stalls (kind: 30017)
  const stallRows = db
    .prepare(
      `SELECT raw_json FROM events
       WHERE kind = ?
         AND moderation_status = 'approved'
         AND pubkey NOT IN (SELECT pubkey FROM blocked_pubkeys)
       ORDER BY created_at DESC, id ASC`,
    )
    .all(NOSTR_KINDS.MERCHANT_STALL) as unknown as RawEventRow[];

  const seenStalls = new Set<string>();
  for (const row of stallRows) {
    const ev = parseRawEvent(row);
    if (!ev || ev.kind !== NOSTR_KINDS.MERCHANT_STALL) continue;
    const stall = parseStallEvent(ev);
    if (!stall) continue;

    const normPk = normalizePubkey(stall.pubkey);
    if (!normPk || seenStalls.has(normPk)) continue;
    seenStalls.add(normPk);

    const ts = stall.createdAt;
    if (ts > latestCatalogTs) latestCatalogTs = ts;

    const prevTs = merchantLastMod.get(normPk) ?? 0;
    if (ts > prevTs) {
      merchantLastMod.set(normPk, ts);
    }
  }

  const merchantEntries: SitemapUrlEntry[] = Array.from(merchantLastMod.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .map(([pubkey, ts]) => ({
      loc: `${origin}/merchant/${pubkey}`,
      lastmod: formatIsoLastMod(ts),
      changefreq: 'weekly',
      priority: '0.7',
    }));

  const entries: SitemapUrlEntry[] = [
    {
      loc: `${origin}/`,
      lastmod: latestCatalogTs > 0 ? formatIsoLastMod(latestCatalogTs) : null,
      changefreq: 'daily',
      priority: '1.0',
    },
    {
      loc: `${origin}/sell`,
      changefreq: 'monthly',
      priority: '0.5',
    },
    ...listingEntries,
    ...merchantEntries,
  ];

  const urlsXml = entries.map(renderSitemapUrl).join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urlsXml,
    '</urlset>',
    '',
  ].join('\n');
}

/**
 * Create an HTTP handler serving `/robots.txt` and `/sitemap.xml` dynamically.
 */
export function createSeoRouter(options: SeoRouterOptions): HttpHandler {
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return false;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      return false;
    }

    if (pathname === '/robots.txt') {
      const publicOrigin = options.resolvePublicOrigin(req);
      const body = Buffer.from(buildRobotsTxt(publicOrigin), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'public, max-age=3600',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
      return true;
    }

    if (pathname === '/sitemap.xml') {
      const publicOrigin = options.resolvePublicOrigin(req);
      const body = Buffer.from(buildSitemapXml(options.db, publicOrigin), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'public, max-age=300',
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
      return true;
    }

    return false;
  };
}
