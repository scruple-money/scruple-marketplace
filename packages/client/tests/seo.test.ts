// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import type { MarketplaceListing, ReputationSummary } from '@scruple-marketplace/shared';
import {
  applyPageSeo,
  buildListingJsonLd,
  buildMerchantJsonLd,
  buildWebsiteJsonLd,
  DEFAULT_DESCRIPTION,
  DEFAULT_OG_IMAGE_PATH,
  DEFAULT_ORIGIN,
  JSON_LD_SCRIPT_ID,
  SITE_NAME,
  stripMarkdownForMeta,
} from '../src/lib/seo';

function getMeta(attr: 'name' | 'property', key: string): string | null {
  return document.head.querySelector(`meta[${attr}="${key}"]`)?.getAttribute('content') ?? null;
}

describe('Client SEO manager (applyPageSeo & Schema.org builders)', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.title = '';
  });

  it('sets title, description, robots, canonical, OG/Twitter tags, and default OG image', () => {
    applyPageSeo({
      title: 'Cold Storage Plate — Scruple Marketplace',
      description: '12.5 XSL · Laser-etched steel seed backup plate.',
      canonicalPath: '/listing/abcd/cold-storage-plate',
      robots: 'index, follow',
      ogType: 'product',
      origin: 'https://marketplace.scruple.money',
    });

    expect(document.title).toBe('Cold Storage Plate — Scruple Marketplace');
    expect(getMeta('name', 'description')).toBe(
      '12.5 XSL · Laser-etched steel seed backup plate.',
    );
    expect(getMeta('name', 'robots')).toBe('index, follow');
    expect(
      document.head.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    ).toBe('https://marketplace.scruple.money/listing/abcd/cold-storage-plate');

    expect(getMeta('property', 'og:site_name')).toBe(SITE_NAME);
    expect(getMeta('property', 'og:type')).toBe('product');
    expect(getMeta('property', 'og:title')).toBe('Cold Storage Plate — Scruple Marketplace');
    expect(getMeta('property', 'og:description')).toBe(
      '12.5 XSL · Laser-etched steel seed backup plate.',
    );
    expect(getMeta('property', 'og:url')).toBe(
      'https://marketplace.scruple.money/listing/abcd/cold-storage-plate',
    );
    expect(getMeta('property', 'og:image')).toBe(
      `${DEFAULT_ORIGIN}${DEFAULT_OG_IMAGE_PATH}`,
    );

    expect(getMeta('name', 'twitter:card')).toBe('summary_large_image');
    expect(getMeta('name', 'twitter:title')).toBe('Cold Storage Plate — Scruple Marketplace');
    expect(getMeta('name', 'twitter:image')).toBe(
      `${DEFAULT_ORIGIN}${DEFAULT_OG_IMAGE_PATH}`,
    );
  });

  it('resolves relative media images, updates tags in place without duplicates, and injects/cleans up JSON-LD safely', () => {
    applyPageSeo({
      title: 'Evil </script><script>alert(1)</script> — Scruple Marketplace',
      description: 'Test XSS safety in JSON-LD.',
      canonicalPath: '/listing/ab/xss-test',
      image: '/media/abc123.png',
      origin: 'https://marketplace.scruple.money',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Evil </script><script>alert(1)</script>',
      },
    });

    expect(getMeta('property', 'og:image')).toBe(
      'https://marketplace.scruple.money/media/abc123.png',
    );
    const script = document.getElementById(JSON_LD_SCRIPT_ID);
    expect(script).not.toBeNull();
    expect(script?.getAttribute('type')).toBe('application/ld+json');
    expect(script?.textContent).not.toContain('</script>');
    expect(script?.textContent).toContain('\\u003c/script>');
    expect(JSON.parse(script!.textContent!)).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Evil </script><script>alert(1)</script>',
    });

    // Navigate to a private page -> noindex, no duplicates, JSON-LD removed cleanly
    applyPageSeo({
      title: 'Your Orders — Scruple Marketplace',
      canonicalPath: '/orders',
      robots: 'noindex, nofollow',
      origin: 'https://marketplace.scruple.money',
      jsonLd: null,
    });

    expect(document.title).toBe('Your Orders — Scruple Marketplace');
    expect(getMeta('name', 'robots')).toBe('noindex, nofollow');
    expect(getMeta('name', 'description')).toBe(DEFAULT_DESCRIPTION);
    expect(document.head.querySelectorAll('meta[name="description"]').length).toBe(1);
    expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(1);
    expect(document.getElementById(JSON_LD_SCRIPT_ID)).toBeNull();
  });

  it('builds valid WebSite, Product/Service, and Store JSON-LD schemas', () => {
    const website = buildWebsiteJsonLd('https://marketplace.scruple.money');
    expect(website['@context']).toBe('https://schema.org');
    const graph = website['@graph'] as Array<Record<string, unknown>>;
    expect(graph[0]['@type']).toBe('WebSite');
    expect((graph[0].potentialAction as Record<string, unknown>)['@type']).toBe('SearchAction');

    const baseListing: MarketplaceListing = {
      id: 'ev1',
      pubkey: 'ab'.repeat(32),
      createdAt: 1700000000,
      publishedAt: 1700000000,
      slug: 'security-audit',
      addressTag: `30402:${'ab'.repeat(32)}:security-audit`,
      stallId: 'default',
      title: 'Smart Contract Security Audit',
      summary: 'Line-by-line review of your codebase.',
      description: '### Scope\nDetailed **security** audit with [report](https://example.com).',
      listingType: 'service',
      category: 'code-review-audit',
      priceGrains: 250_000_000,
      acceptedRails: ['xsl-ecash'],
      status: 'active',
      stock: null,
      condition: null,
      location: 'Remote',
      turnaround: '3 days',
      images: ['/media/audit.png'],
      shippingZones: [],
      deliverables: ['PDF report'],
      requirements: null,
      specs: [],
      xslAddress: null,
      ecashMints: ['https://mint.scruple.money'],
      tags: ['audit'],
      raw: {} as MarketplaceListing['raw'],
    };

    const rep: ReputationSummary = {
      averageRating: 4.8,
      totalReviews: 5,
      verifiedReviewCount: 4,
      verifiedOrderCount: 4,
      positivePercent: 100,
      disputeCount: 0,
      starCounts: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 4 },
      topTags: [],
    };

    const serviceSchema = buildListingJsonLd(baseListing, {
      merchantName: 'Atelier Labs',
      reputation: rep,
      origin: 'https://marketplace.scruple.money',
    });
    expect(serviceSchema['@type']).toBe('Service');
    expect(serviceSchema.name).toBe('Smart Contract Security Audit');
    expect((serviceSchema.offers as Record<string, unknown>).price).toBe('2.5');
    expect((serviceSchema.offers as Record<string, unknown>).priceCurrency).toBe('XSL');
    expect((serviceSchema.offers as Record<string, unknown>).availability).toBe(
      'https://schema.org/InStock',
    );
    expect(serviceSchema.aggregateRating).toEqual({
      '@type': 'AggregateRating',
      ratingValue: 4.8,
      reviewCount: 5,
      bestRating: 5,
      worstRating: 1,
    });

    const soldProductSchema = buildListingJsonLd(
      { ...baseListing, listingType: 'physical', status: 'sold', stock: 0 },
      { merchantName: 'Atelier Labs', origin: 'https://marketplace.scruple.money' },
    );
    expect(soldProductSchema['@type']).toBe('Product');
    expect((soldProductSchema.offers as Record<string, unknown>).availability).toBe(
      'https://schema.org/OutOfStock',
    );
    expect(soldProductSchema.aggregateRating).toBeUndefined();

    const storeSchema = buildMerchantJsonLd({
      pubkey: 'ab'.repeat(32),
      name: 'Atelier Labs',
      description: 'Precision hardware and engineering services.',
      image: '/media/banner.png',
      reputation: rep,
      origin: 'https://marketplace.scruple.money',
    });
    expect(storeSchema['@type']).toBe('Store');
    expect(storeSchema.image).toBe('https://marketplace.scruple.money/media/banner.png');
    expect(storeSchema.aggregateRating).toBeDefined();
  });

  it('strips Markdown cleanly for meta descriptions', () => {
    const plain = stripMarkdownForMeta(
      '### Title\nCheck out **bold** _text_ and [our site](https://scruple.money) `code`.',
      100,
    );
    expect(plain).toBe('Title Check out bold text and our site code.');
  });
});
