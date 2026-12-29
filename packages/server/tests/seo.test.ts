import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NOSTR_KINDS,
  buildListingTemplate,
  buildReviewTemplate,
  buildStallTemplate,
  listingAddressTag,
  pubkeyToNpub,
  type ModerationStatus,
  type NostrEvent,
} from '@scruple-marketplace/shared';
import { openDatabase, upsertBlockedPubkey, type DatabaseSync } from '@scruple-marketplace/shared/db';
import { seedDevDatabase } from '../../../scripts/seed-dev.js';
import {
  SEO_JSONLD_SCRIPT_ID,
  buildRobotsTxt,
  buildSitemapXml,
  createMarketplaceServer,
  injectDynamicOgMeta,
  resolveDynamicOgMetadata,
  type MarketplaceServerInstance,
} from '../src/index.js';

const BASE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Old Static Title</title>
    <meta name="description" content="Old static description" />
    <meta name="robots" content="index, follow" />
    <link rel="canonical" href="https://marketplace.scruple.money/" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Old Site" />
    <meta property="og:title" content="Old OG Title" />
    <meta property="og:description" content="Old OG Desc" />
    <meta property="og:url" content="https://marketplace.scruple.money/" />
    <meta property="og:image" content="/og-image.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Old OG Image Alt" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="Old Tw Title" />
    <meta name="twitter:description" content="Old Tw Desc" />
    <meta name="twitter:image" content="/og-image.png" />
    <meta name="twitter:image:alt" content="Old Tw Image Alt" />
  </head>
  <body><div id="root"></div></body>
</html>`;

const ORIGIN = 'https://marketplace.scruple.money';

const tempDirs: string[] = [];
const activeServers: MarketplaceServerInstance[] = [];

function makeTempDir(prefix = 'scruple-seo-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function insertEvent(
  db: DatabaseSync,
  event: NostrEvent,
  moderationStatus: ModerationStatus = 'approved',
): void {
  const dTag = event.tags.find((t) => Array.isArray(t) && t[0] === 'd')?.[1] ?? null;
  db.prepare(
    `INSERT INTO events
       (id, pubkey, created_at, kind, d_tag, tags_json, content, sig, raw_json, moderation_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.id,
    event.pubkey,
    event.created_at,
    event.kind,
    dTag,
    JSON.stringify(event.tags),
    event.content,
    event.sig,
    JSON.stringify(event),
    moderationStatus,
  );
}

function extractJsonLd(html: string): Record<string, unknown> | null {
  const match = html.match(
    new RegExp(
      `<script\\s+id="${SEO_JSONLD_SCRIPT_ID}"\\s+type="application/ld\\+json">([\\s\\S]*?)<\\/script>`,
    ),
  );
  if (!match) return null;
  return JSON.parse(match[1]!) as Record<string, unknown>;
}

function extractMeta(html: string, attr: 'name' | 'property', key: string): string | null {
  const re = new RegExp(`<meta\\s+${attr}="${key}"\\s+content="([^"]*)"\\s*/>`);
  return html.match(re)?.[1] ?? null;
}

function extractTitle(html: string): string | null {
  return html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? null;
}

function extractCanonical(html: string): string | null {
  return html.match(/<link\s+rel="canonical"\s+href="([^"]*)"\s*\/>/)?.[1] ?? null;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SEO crawlability: /robots.txt and /sitemap.xml', () => {
  it('builds a clean robots.txt with disallow rules and dynamic sitemap URL', () => {
    const txt = buildRobotsTxt('https://shop.example.org/');
    expect(txt).toBe(
      [
        'User-agent: *',
        'Allow: /',
        'Disallow: /admin',
        'Disallow: /orders',
        'Disallow: /messages',
        'Disallow: /api/',
        'Disallow: /mcp',
        '',
        'Sitemap: https://shop.example.org/sitemap.xml',
        '',
      ].join('\n'),
    );
  });

  it('generates sitemap.xml containing only approved active listings & merchants and never leaking unapproved or kind:1059 events', () => {
    const db = openDatabase(':memory:');
    try {
      const mApprovedSk = generateSecretKey();
      const mApprovedPk = getPublicKey(mApprovedSk);

      const mNoStallSk = generateSecretKey();
      const mNoStallPk = getPublicKey(mNoStallSk);

      const mPendingSk = generateSecretKey();
      const mPendingPk = getPublicKey(mPendingSk);

      const mBlockedSk = generateSecretKey();
      const mBlockedPk = getPublicKey(mBlockedSk);

      // Approved stall
      insertEvent(
        db,
        finalizeEvent(
          buildStallTemplate({
            name: 'Approved Craft Studio',
            tagline: 'Handmade goods',
            createdAt: 1_750_000_100,
          }),
          mApprovedSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      // Approved active listing
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'oak-desk-tray',
            title: 'Solid Oak Desk Tray',
            summary: 'Hand-oiled white oak tray',
            description: 'Great desk tray.',
            listingType: 'physical',
            category: 'home-goods',
            priceGrains: 300_000_000,
            acceptedRails: ['xsl-ecash'],
            status: 'active',
            createdAt: 1_750_000_200,
          }),
          mApprovedSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      // Approved PAUSED and SOLD listings (excluded from sitemap)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'paused-item',
            title: 'Paused Item',
            description: 'Temporarily paused.',
            listingType: 'physical',
            category: 'home-goods',
            priceGrains: 100_000_000,
            acceptedRails: ['xsl-ecash'],
            status: 'paused',
            createdAt: 1_750_000_210,
          }),
          mApprovedSk,
        ) as unknown as NostrEvent,
        'approved',
      );
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'sold-item',
            title: 'Sold Item',
            description: 'Already sold.',
            listingType: 'physical',
            category: 'home-goods',
            priceGrains: 100_000_000,
            acceptedRails: ['xsl-ecash'],
            status: 'sold',
            createdAt: 1_750_000_220,
          }),
          mApprovedSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      // Approved active listing by a merchant with NO kind:30017 stall -> still gets merchant URL!
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'quick-logo-pack',
            title: 'Minimal Brand Logo Pack',
            description: 'Vector logo kit.',
            listingType: 'digital',
            category: 'design-media',
            priceGrains: 500_000_000,
            acceptedRails: ['xsl-ecash'],
            status: 'active',
            createdAt: 1_750_000_300,
          }),
          mNoStallSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      // Pending, rejected, and removed listings (MUST NOT appear)
      for (const [slug, status] of [
        ['secret-pending-item', 'pending'],
        ['secret-rejected-item', 'rejected'],
        ['secret-removed-item', 'removed'],
      ] as const) {
        insertEvent(
          db,
          finalizeEvent(
            buildListingTemplate({
              slug,
              title: `Hidden ${status} Listing`,
              description: 'Must never appear in sitemap.',
              listingType: 'physical',
              category: 'physical-other',
              priceGrains: 200_000_000,
              acceptedRails: ['xsl-ecash'],
              status: 'active',
              createdAt: 1_750_000_400,
            }),
            mPendingSk,
          ) as unknown as NostrEvent,
          status,
        );
      }

      // Pending stall (MUST NOT appear)
      insertEvent(
        db,
        finalizeEvent(
          buildStallTemplate({
            name: 'Unapproved Stall',
            createdAt: 1_750_000_410,
          }),
          mPendingSk,
        ) as unknown as NostrEvent,
        'pending',
      );

      // Blocked merchant with approved row (MUST NOT appear)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'blocked-merchant-item',
            title: 'Blocked Item',
            description: 'Should be excluded.',
            listingType: 'physical',
            category: 'physical-other',
            priceGrains: 100_000_000,
            acceptedRails: ['xsl-ecash'],
            status: 'active',
            createdAt: 1_750_000_500,
          }),
          mBlockedSk,
        ) as unknown as NostrEvent,
        'approved',
      );
      upsertBlockedPubkey(db, {
        pubkey: mBlockedPk,
        reason: 'spam',
        blockedBy: 'admin',
      });

      // Private kind:1059 gift wrap event (MUST NEVER appear)
      const giftWrapSk = generateSecretKey();
      const giftWrapPk = getPublicKey(giftWrapSk);
      const giftWrapEv = finalizeEvent(
        {
          kind: NOSTR_KINDS.GIFT_WRAP,
          created_at: 1_750_000_600,
          tags: [['p', mApprovedPk]],
          content: 'encrypted-private-order-payload',
        },
        giftWrapSk,
      ) as unknown as NostrEvent;
      insertEvent(db, giftWrapEv, 'approved');

      const xml = buildSitemapXml(db, 'https://market.example.com?a=1&b=2');
      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
      // XML escaping of `&` in origin
      expect(xml).toContain('&amp;');

      const cleanXml = buildSitemapXml(db, ORIGIN);
      expect(cleanXml).toContain(`<loc>${ORIGIN}/</loc>`);
      expect(cleanXml).toContain('<changefreq>daily</changefreq>');
      expect(cleanXml).toContain('<priority>1.0</priority>');

      expect(cleanXml).toContain(`<loc>${ORIGIN}/sell</loc>`);
      expect(cleanXml).toContain('<changefreq>monthly</changefreq>');
      expect(cleanXml).toContain('<priority>0.5</priority>');

      expect(cleanXml).toContain(`<loc>${ORIGIN}/listing/${mApprovedPk}/oak-desk-tray</loc>`);
      expect(cleanXml).toContain(`<loc>${ORIGIN}/listing/${mNoStallPk}/quick-logo-pack</loc>`);
      expect(cleanXml).toContain(`<loc>${ORIGIN}/merchant/${mApprovedPk}</loc>`);
      expect(cleanXml).toContain(`<loc>${ORIGIN}/merchant/${mNoStallPk}</loc>`);
      expect(cleanXml).toContain('<lastmod>2025-06-15T');

      // Exclusions
      expect(cleanXml).not.toContain('paused-item');
      expect(cleanXml).not.toContain('sold-item');
      expect(cleanXml).not.toContain('secret-pending-item');
      expect(cleanXml).not.toContain('secret-rejected-item');
      expect(cleanXml).not.toContain('secret-removed-item');
      expect(cleanXml).not.toContain(mPendingPk);
      expect(cleanXml).not.toContain(mBlockedPk);
      expect(cleanXml).not.toContain('blocked-merchant-item');
      expect(cleanXml).not.toContain(giftWrapPk);
      expect(cleanXml).not.toContain('encrypted-private-order-payload');
    } finally {
      db.close();
    }
  });
});

describe('Full-route SEO head tags & Schema.org JSON-LD injection', () => {
  it('optimizes homepage (/), /sell, private routes (/orders, /messages, /admin), and 404 routes', () => {
    const db = openDatabase(':memory:');
    try {
      // Homepage `/`
      const homeHtml = injectDynamicOgMeta(BASE_HTML, '/', ORIGIN, db);
      expect(extractTitle(homeHtml)).toBe(
        'Scruple Marketplace — Buy &amp; Sell Goods and Services with Scruple',
      );
      expect(extractMeta(homeHtml, 'name', 'description')).toContain('Scruple eCash');
      expect(extractMeta(homeHtml, 'name', 'description')).toContain('on-chain XSL');
      expect(extractMeta(homeHtml, 'name', 'description')).not.toMatch(/Layer 1|\bL1\b|SIP-0002|NIP-59/i);
      expect(extractMeta(homeHtml, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(homeHtml)).toBe(`${ORIGIN}/`);
      expect(extractMeta(homeHtml, 'property', 'og:type')).toBe('website');
      expect(extractMeta(homeHtml, 'property', 'og:site_name')).toBe('Scruple Marketplace');
      expect(extractMeta(homeHtml, 'property', 'og:image')).toBe(`${ORIGIN}/og-image.png`);
      expect(extractMeta(homeHtml, 'name', 'twitter:card')).toBe('summary_large_image');
      expect(extractMeta(homeHtml, 'name', 'twitter:image')).toBe(`${ORIGIN}/og-image.png`);
      expect(homeHtml).not.toContain('Old Static Title');
      expect(homeHtml).not.toContain('Old OG Title');

      const homeLd = extractJsonLd(homeHtml);
      expect(homeLd).not.toBeNull();
      const graph = homeLd?.['@graph'] as Array<Record<string, unknown>>;
      expect(Array.isArray(graph)).toBe(true);
      const websiteNode = graph.find((n) => n['@type'] === 'WebSite');
      const orgNode = graph.find((n) => n['@type'] === 'Organization');
      expect(websiteNode?.name).toBe('Scruple Marketplace');
      expect(
        ((websiteNode?.potentialAction as Record<string, unknown>)?.target as Record<string, unknown>)
          ?.urlTemplate,
      ).toBe(`${ORIGIN}/?q={search_term_string}`);
      expect(orgNode?.name).toBe('Scruple Marketplace');

      // `/sell`
      const sellHtml = injectDynamicOgMeta(BASE_HTML, '/sell', ORIGIN, db);
      expect(extractTitle(sellHtml)).toBe(
        'Sell on Scruple Marketplace — List Products &amp; Services',
      );
      expect(extractMeta(sellHtml, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(sellHtml)).toBe(`${ORIGIN}/sell`);
      expect(extractJsonLd(sellHtml)?.['@type']).toBe('WebPage');

      // Private routes -> noindex, nofollow, no JSON-LD
      const privateCases: Array<[string, string]> = [
        ['/orders', 'Your Orders — Scruple Marketplace'],
        ['/orders/ord-12345', 'Your Orders — Scruple Marketplace'],
        ['/messages', 'Messages — Scruple Marketplace'],
        ['/messages/npub1example', 'Messages — Scruple Marketplace'],
        ['/admin', 'Marketplace Admin — Scruple Marketplace'],
        ['/admin/queue', 'Marketplace Admin — Scruple Marketplace'],
        ['/does-not-exist', 'Page Not Found — Scruple Marketplace'],
      ];

      for (const [path, expectedTitle] of privateCases) {
        const html = injectDynamicOgMeta(BASE_HTML, path, ORIGIN, db);
        expect(extractTitle(html)).toBe(expectedTitle);
        expect(extractMeta(html, 'name', 'robots')).toBe('noindex, nofollow');
        expect(extractJsonLd(html)).toBeNull();
      }
    } finally {
      db.close();
    }
  });

  it('emits Product and Service JSON-LD with seller, availability, aggregateRating, and clean consumer copy on /listing/:pubkey/:slug', () => {
    const db = openDatabase(':memory:');
    try {
      const merchantSk = generateSecretKey();
      const merchantPk = getPublicKey(merchantSk);
      const merchantNpub = pubkeyToNpub(merchantPk);
      const buyer1Sk = generateSecretKey();
      const buyer2Sk = generateSecretKey();

      insertEvent(
        db,
        finalizeEvent(
          buildStallTemplate({
            name: 'Cedar Workshop',
            tagline: 'Handcrafted tools and small-batch hardware.',
            bannerUrl: '/media/cedar-banner.png',
          }),
          merchantSk,
        ) as unknown as NostrEvent,
      );

      // Physical listing (Product, InStock, with 2 approved reviews + 1 pending review + 1 self-review)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'brass-compass',
            title: 'Machined Brass Pocket Compass',
            summary: 'Precision oil-damped compass turned from solid C360 brass.',
            description: 'Built for a lifetime of fieldwork.',
            listingType: 'physical',
            category: 'home-goods',
            priceGrains: 1_250_000_000, // 12.5 XSL
            acceptedRails: ['xsl-ecash'],
            status: 'active',
            stock: 5,
            images: ['/media/compass-1.png', '/media/compass-2.png'],
          }),
          merchantSk,
        ) as unknown as NostrEvent,
      );

      const compassCoord = listingAddressTag(merchantPk, 'brass-compass');
      insertEvent(
        db,
        finalizeEvent(
          buildReviewTemplate({
            reviewId: 'rev-1',
            merchantPubkey: merchantPk,
            listingAddress: compassCoord,
            rating: 5,
            content: 'Superb machining.',
          }),
          buyer1Sk,
        ) as unknown as NostrEvent,
        'approved',
      );
      insertEvent(
        db,
        finalizeEvent(
          buildReviewTemplate({
            reviewId: 'rev-2',
            merchantPubkey: merchantPk,
            listingAddress: compassCoord,
            rating: 4,
            content: 'Fast delivery.',
          }),
          buyer2Sk,
        ) as unknown as NostrEvent,
        'approved',
      );
      // Pending review (must NOT be counted!)
      insertEvent(
        db,
        finalizeEvent(
          buildReviewTemplate({
            reviewId: 'rev-pending',
            merchantPubkey: merchantPk,
            listingAddress: compassCoord,
            rating: 1,
            content: 'Unapproved spam review.',
          }),
          generateSecretKey(),
        ) as unknown as NostrEvent,
        'pending',
      );
      // Self-review by merchant (must NOT be counted!)
      insertEvent(
        db,
        finalizeEvent(
          buildReviewTemplate({
            reviewId: 'rev-self',
            merchantPubkey: merchantPk,
            listingAddress: compassCoord,
            rating: 5,
            content: 'I love my own product.',
          }),
          merchantSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      // Service listing (Service, no reviews, sold -> OutOfStock)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'cad-design-sprint',
            title: 'Fixed-Price CAD Enclosure Design',
            description: 'Custom 3D enclosure modeling.',
            listingType: 'service',
            category: 'design-media',
            priceGrains: 3_000_000_000, // 30 XSL
            acceptedRails: ['xsl-ecash'],
            status: 'sold',
          }),
          merchantSk,
        ) as unknown as NostrEvent,
      );

      // Request via npub -> canonical normalizes to hex pubkey!
      const productHtml = injectDynamicOgMeta(
        BASE_HTML,
        `/listing/${merchantNpub}/brass-compass`,
        ORIGIN,
        db,
      );
      expect(extractTitle(productHtml)).toBe('Machined Brass Pocket Compass — Scruple Marketplace');
      expect(extractMeta(productHtml, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(productHtml)).toBe(`${ORIGIN}/listing/${merchantPk}/brass-compass`);
      expect(extractMeta(productHtml, 'property', 'og:type')).toBe('product');
      expect(extractMeta(productHtml, 'property', 'og:image')).toBe(
        `${ORIGIN}/media/compass-1.png`,
      );
      expect(extractMeta(productHtml, 'property', 'og:image:alt')).toBe(
        'Machined Brass Pocket Compass — Scruple Marketplace',
      );
      expect(extractMeta(productHtml, 'property', 'og:image:width')).toBeNull();
      expect(extractMeta(productHtml, 'name', 'twitter:image:alt')).toBe(
        'Machined Brass Pocket Compass — Scruple Marketplace',
      );
      expect(productHtml).not.toContain('Old OG Image Alt');
      expect(productHtml).not.toContain('Old Tw Image Alt');
      const desc = extractMeta(productHtml, 'name', 'description') ?? '';
      expect(desc).toContain('12.5 XSL');
      expect(desc).not.toMatch(/SIP-0002|NIP-59|Bech32m|non-custodial|L1/i);

      const productLd = extractJsonLd(productHtml);
      expect(productLd).not.toBeNull();
      expect(productLd?.['@type']).toBe('Product');
      expect(productLd?.name).toBe('Machined Brass Pocket Compass');
      expect(productLd?.category).toBe('Home, Kitchen & Living');
      expect(productLd?.image).toEqual([
        `${ORIGIN}/media/compass-1.png`,
        `${ORIGIN}/media/compass-2.png`,
      ]);
      expect(productLd?.offers).toEqual({
        '@type': 'Offer',
        price: '12.5',
        priceCurrency: 'XSL',
        availability: 'https://schema.org/InStock',
        url: `${ORIGIN}/listing/${merchantPk}/brass-compass`,
        seller: {
          '@type': 'Organization',
          name: 'Cedar Workshop',
          url: `${ORIGIN}/merchant/${merchantPk}`,
        },
      });
      expect(productLd?.aggregateRating).toEqual({
        '@type': 'AggregateRating',
        ratingValue: 4.5,
        reviewCount: 2,
        bestRating: 5,
        worstRating: 1,
      });

      // Service listing -> @type: 'Service', OutOfStock, no aggregateRating
      const serviceHtml = injectDynamicOgMeta(
        BASE_HTML,
        `/listing/${merchantPk}/cad-design-sprint`,
        ORIGIN,
        db,
      );
      expect(extractTitle(serviceHtml)).toBe(
        'Fixed-Price CAD Enclosure Design — Scruple Marketplace',
      );
      const serviceLd = extractJsonLd(serviceHtml);
      expect(serviceLd?.['@type']).toBe('Service');
      expect((serviceLd?.offers as Record<string, unknown>)?.availability).toBe(
        'https://schema.org/OutOfStock',
      );
      expect((serviceLd?.offers as Record<string, unknown>)?.price).toBe('30');
      expect(serviceLd?.aggregateRating).toBeUndefined();

      // Merchant storefront -> Store JSON-LD with aggregateRating
      const merchantHtml = injectDynamicOgMeta(BASE_HTML, `/merchant/${merchantNpub}`, ORIGIN, db);
      expect(extractTitle(merchantHtml)).toBe('Cedar Workshop — Scruple Marketplace');
      expect(extractMeta(merchantHtml, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(merchantHtml)).toBe(`${ORIGIN}/merchant/${merchantPk}`);
      expect(extractMeta(merchantHtml, 'property', 'og:type')).toBe('profile');
      expect(extractMeta(merchantHtml, 'property', 'og:image')).toBe(
        `${ORIGIN}/media/cedar-banner.png`,
      );
      expect(extractMeta(merchantHtml, 'name', 'description')).toContain('1 listing');

      const storeLd = extractJsonLd(merchantHtml);
      expect(storeLd?.['@type']).toBe('Store');
      expect(storeLd?.name).toBe('Cedar Workshop');
      expect(storeLd?.aggregateRating).toEqual({
        '@type': 'AggregateRating',
        ratingValue: 4.5,
        reviewCount: 2,
        bestRating: 5,
        worstRating: 1,
      });
    } finally {
      db.close();
    }
  });

  it('never leaks pending/rejected/removed listings or stalls and escapes </script> XSS inside JSON-LD', () => {
    const db = openDatabase(':memory:');
    try {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);

      // Pending listing (must NOT leak!)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'unapproved-secret',
            title: 'Top Secret Pending Product',
            summary: 'Confidential unapproved summary',
            description: 'Must never appear in HTML.',
            listingType: 'physical',
            category: 'physical-other',
            priceGrains: 999_000_000,
            acceptedRails: ['xsl-ecash'],
            images: ['/media/secret-img.png'],
          }),
          sk,
        ) as unknown as NostrEvent,
        'pending',
      );

      // Rejected listing (must NOT leak!)
      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'rejected-secret',
            title: 'Rejected Listing Title',
            summary: 'Rejected listing summary',
            description: 'Must never appear.',
            listingType: 'physical',
            category: 'physical-other',
            priceGrains: 500_000_000,
            acceptedRails: ['xsl-ecash'],
          }),
          sk,
        ) as unknown as NostrEvent,
        'rejected',
      );

      // Pending stall (must NOT leak!)
      insertEvent(
        db,
        finalizeEvent(
          buildStallTemplate({
            name: 'Unapproved Secret Storefront',
            tagline: 'Hidden storefront tagline',
          }),
          sk,
        ) as unknown as NostrEvent,
        'pending',
      );

      const pendingListingHtml = injectDynamicOgMeta(
        BASE_HTML,
        `/listing/${pk}/unapproved-secret`,
        ORIGIN,
        db,
      );
      expect(extractTitle(pendingListingHtml)).toBe('Listing Not Found — Scruple Marketplace');
      expect(extractMeta(pendingListingHtml, 'name', 'robots')).toBe('noindex, nofollow');
      expect(pendingListingHtml).not.toContain('Top Secret Pending Product');
      expect(pendingListingHtml).not.toContain('Confidential unapproved summary');
      expect(pendingListingHtml).not.toContain('secret-img.png');
      expect(extractJsonLd(pendingListingHtml)).toBeNull();

      const rejectedListingHtml = injectDynamicOgMeta(
        BASE_HTML,
        `/listing/${pk}/rejected-secret`,
        ORIGIN,
        db,
      );
      expect(extractTitle(rejectedListingHtml)).toBe('Listing Not Found — Scruple Marketplace');
      expect(extractMeta(rejectedListingHtml, 'name', 'robots')).toBe('noindex, nofollow');
      expect(rejectedListingHtml).not.toContain('Rejected Listing Title');

      const pendingMerchantHtml = injectDynamicOgMeta(BASE_HTML, `/merchant/${pk}`, ORIGIN, db);
      expect(extractTitle(pendingMerchantHtml)).toBe('Storefront Not Found — Scruple Marketplace');
      expect(extractMeta(pendingMerchantHtml, 'name', 'robots')).toBe('noindex, nofollow');
      expect(pendingMerchantHtml).not.toContain('Unapproved Secret Storefront');
      expect(pendingMerchantHtml).not.toContain('Hidden storefront tagline');
      expect(extractJsonLd(pendingMerchantHtml)).toBeNull();

      // XSS payload inside an APPROVED listing & stall
      const xssSk = generateSecretKey();
      const xssPk = getPublicKey(xssSk);
      const xssPayload = 'Widget </script><script>alert("xss")</script>';

      insertEvent(
        db,
        finalizeEvent(
          buildStallTemplate({
            name: `Shop ${xssPayload}`,
            tagline: `Tagline </script><img src=x onerror=alert(1)>`,
          }),
          xssSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      insertEvent(
        db,
        finalizeEvent(
          buildListingTemplate({
            slug: 'xss-test-item',
            title: xssPayload,
            summary: 'Safe summary </script><script>evil()</script>',
            description: 'Details here.',
            listingType: 'physical',
            category: 'physical-other',
            priceGrains: 100_000_000,
            acceptedRails: ['xsl-ecash'],
          }),
          xssSk,
        ) as unknown as NostrEvent,
        'approved',
      );

      const xssListingHtml = injectDynamicOgMeta(
        BASE_HTML,
        `/listing/${xssPk}/xss-test-item`,
        ORIGIN,
        db,
      );
      expect(xssListingHtml).not.toContain('</script><script>');
      expect(xssListingHtml).toContain('\\u003c/script\\u003e');
      const parsedXssLd = extractJsonLd(xssListingHtml);
      expect(parsedXssLd?.name).toBe(xssPayload);
      expect(
        ((parsedXssLd?.offers as Record<string, unknown>)?.seller as Record<string, unknown>)?.name,
      ).toBe(`Shop ${xssPayload}`);

      const xssMerchantHtml = injectDynamicOgMeta(BASE_HTML, `/merchant/${xssPk}`, ORIGIN, db);
      expect(xssMerchantHtml).not.toContain('</script><script>');
      expect(extractJsonLd(xssMerchantHtml)?.name).toBe(`Shop ${xssPayload}`);
    } finally {
      db.close();
    }
  });
});

describe('Live HTTP SEO endpoints & de-jargoned seeded catalog integration', () => {
  it('serves /robots.txt, /sitemap.xml, and clean consumer SEO metadata across the seeded catalog', async () => {
    const dir = makeTempDir('scruple-seo-live-');
    const dbPath = join(dir, 'seeded.sqlite');
    const blossomDir = join(dir, 'blossom');
    const clientDistDir = join(dir, 'dist');
    mkdirSync(clientDistDir, { recursive: true });
    writeFileSync(join(clientDistDir, 'index.html'), BASE_HTML);

    const summary = seedDevDatabase({ dbPath, blossomDir, network: 'mainnet' });
    expect(summary.listings).toBe(12);
    expect(summary.pendingListings).toBe(2);
    expect(summary.totalEvents).toBe(48);
    expect(summary.blossomBlobs).toBe(25);

    const server = await createMarketplaceServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      clientDistDir,
      publicUrl: ORIGIN,
      env: {
        NODE_ENV: 'development',
        SCRUPLE_NETWORK: 'mainnet',
        SCRUPLE_CHAIN_BACKEND: 'mock',
        BLOSSOM_STORAGE_DIR: blossomDir,
      },
    });
    activeServers.push(server);

    // 1. GET & HEAD /robots.txt
    const robotsRes = await fetch(`${server.httpUrl}/robots.txt`);
    expect(robotsRes.status).toBe(200);
    expect(robotsRes.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(robotsRes.headers.get('cache-control')).toBe('public, max-age=3600');
    const robotsText = await robotsRes.text();
    expect(robotsText).toContain('Disallow: /admin');
    expect(robotsText).toContain('Disallow: /orders');
    expect(robotsText).toContain('Disallow: /messages');
    expect(robotsText).toContain('Disallow: /api/');
    expect(robotsText).toContain('Disallow: /mcp');
    expect(robotsText).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);

    const robotsHead = await fetch(`${server.httpUrl}/robots.txt`, { method: 'HEAD' });
    expect(robotsHead.status).toBe(200);
    expect(robotsHead.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await robotsHead.text()).toBe('');

    // 2. GET & HEAD /sitemap.xml
    const sitemapRes = await fetch(`${server.httpUrl}/sitemap.xml`);
    expect(sitemapRes.status).toBe(200);
    expect(sitemapRes.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(sitemapRes.headers.get('cache-control')).toBe('public, max-age=300');
    const sitemapXml = await sitemapRes.text();

    const locs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    // 1 homepage + 1 /sell + 12 approved active listings + 4 approved merchants = 18 URLs
    expect(locs.length).toBe(18);
    expect(locs).toContain(`${ORIGIN}/`);
    expect(locs).toContain(`${ORIGIN}/sell`);
    expect(locs.filter((u) => u.includes('/listing/')).length).toBe(12);
    expect(locs.filter((u) => u.includes('/merchant/')).length).toBe(4);
    // Pending seeded items must NEVER appear
    expect(sitemapXml).not.toContain('titanium-seed-backup-plates');
    expect(sitemapXml).not.toContain('mcp-agent-integration-sprint');

    const sitemapHead = await fetch(`${server.httpUrl}/sitemap.xml`, { method: 'HEAD' });
    expect(sitemapHead.status).toBe(200);
    expect(sitemapHead.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(await sitemapHead.text()).toBe('');

    // 3. Every seeded approved listing & merchant URL returns valid SEO tags, JSON-LD, and ZERO protocol jargon
    const jargonPattern = /SIP-0002|NIP-59|NIP-17|NIP-42|NIP-50|Bech32m|Non-Custodial|Scruple L1|L1 XSL|Layer 1|\bL1\b|kind:1059|BUD-01/i;

    const listingUrls = locs.filter((u) => u.includes('/listing/'));
    for (const fullUrl of listingUrls) {
      const path = new URL(fullUrl).pathname;
      const res = await fetch(`${server.httpUrl}${path}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(extractMeta(html, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(html)).toBe(fullUrl);
      expect(extractMeta(html, 'property', 'og:type')).toBe('product');
      const ld = extractJsonLd(html);
      expect(ld).not.toBeNull();
      expect(['Product', 'Service']).toContain(ld?.['@type']);
      expect(extractTitle(html)).not.toMatch(jargonPattern);
      expect(extractMeta(html, 'name', 'description') ?? '').not.toMatch(jargonPattern);
    }

    const merchantUrls = locs.filter((u) => u.includes('/merchant/'));
    for (const fullUrl of merchantUrls) {
      const path = new URL(fullUrl).pathname;
      const res = await fetch(`${server.httpUrl}${path}`);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(extractMeta(html, 'name', 'robots')).toBe('index, follow');
      expect(extractCanonical(html)).toBe(fullUrl);
      expect(extractMeta(html, 'property', 'og:type')).toBe('profile');
      const ld = extractJsonLd(html);
      expect(ld?.['@type']).toBe('Store');
      expect(ld?.aggregateRating).toBeDefined();
      expect(extractTitle(html)).not.toMatch(jargonPattern);
      expect(extractMeta(html, 'name', 'description') ?? '').not.toMatch(jargonPattern);
    }

    // 4. Verify homepage & private routes over HTTP
    const homeRes = await fetch(`${server.httpUrl}/`);
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(extractTitle(homeHtml)).toBe(
      'Scruple Marketplace — Buy &amp; Sell Goods and Services with Scruple',
    );
    expect(extractMeta(homeHtml, 'name', 'robots')).toBe('index, follow');
    expect(extractJsonLd(homeHtml)?.['@graph']).toBeDefined();

    const adminRes = await fetch(`${server.httpUrl}/admin`);
    expect(adminRes.status).toBe(200);
    const adminHtml = await adminRes.text();
    expect(extractTitle(adminHtml)).toBe('Marketplace Admin — Scruple Marketplace');
    expect(extractMeta(adminHtml, 'name', 'robots')).toBe('noindex, nofollow');

    // 5. Verify resolveDynamicOgMetadata works cleanly even without DB for static routes
    const sellMeta = resolveDynamicOgMetadata('/sell', ORIGIN);
    expect(sellMeta.title).toBe('Sell on Scruple Marketplace — List Products & Services');
    expect(sellMeta.robots).toBe('index, follow');
    expect(sellMeta.canonical).toBe(`${ORIGIN}/sell`);
  });
});
