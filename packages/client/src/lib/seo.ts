import { useEffect, useMemo } from 'react';
import {
  formatGrainsAsXsl,
  getCategoryBySlug,
  type MarketplaceListing,
  type ReputationSummary,
} from '@scruple-marketplace/shared';
import { listingPath, merchantPath } from './routes';

export const SITE_NAME = 'Scruple Marketplace';
export const DEFAULT_ORIGIN = 'https://marketplace.scruple.money';
export const DEFAULT_TITLE =
  'Scruple Marketplace — Buy & Sell Goods and Services with Scruple';
export const DEFAULT_DESCRIPTION =
  'Buy and sell physical goods, digital products, and fixed-price services directly with Scruple eCash or on-chain XSL. Private encrypted checkout, direct payments, and verified reviews.';
export const DEFAULT_OG_IMAGE_PATH = '/og-image.png';
export const JSON_LD_SCRIPT_ID = 'scruple-seo-jsonld';

export type RobotsDirective = 'index, follow' | 'noindex, nofollow';
export type OgType = 'website' | 'product' | 'profile';

export interface PageSeoInput {
  title: string;
  description?: string;
  canonicalPath?: string;
  robots?: RobotsDirective;
  ogType?: OgType;
  ogTitle?: string;
  ogDescription?: string;
  image?: string | null;
  imageAlt?: string;
  jsonLd?: Record<string, unknown> | ReadonlyArray<Record<string, unknown>> | null;
  origin?: string;
  /** When false, skips mutating `<head>` (useful while waiting for initial relay hydration so server-injected meta stays intact). */
  enabled?: boolean;
}

export function resolveOrigin(explicitOrigin?: string): string {
  const trimmed = explicitOrigin?.trim();
  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return DEFAULT_ORIGIN;
}

export function toAbsoluteUrl(
  pathOrUrl: string | null | undefined,
  explicitOrigin?: string,
): string {
  const origin = resolveOrigin(explicitOrigin);
  const raw = pathOrUrl?.trim();
  if (!raw) return `${origin}/`;
  if (/^https?:\/\//i.test(raw)) return raw;
  const cleanPath = raw.startsWith('/') ? raw : `/${raw}`;
  return `${origin}${cleanPath}`;
}

/** Collapse Markdown syntax into clean, single-line plain text for meta descriptions & JSON-LD. */
export function stripMarkdownForMeta(input: string, maxLen = 175): string {
  const cleaned = input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= maxLen) return cleaned;
  const slice = cleaned.slice(0, Math.max(1, maxLen - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace > maxLen * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s.,;:!?-]+$/, '')}…`;
}

function upsertMeta(
  doc: Document,
  attr: 'name' | 'property',
  key: string,
  content: string,
): void {
  let el = doc.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = doc.createElement('meta');
    el.setAttribute(attr, key);
    doc.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(doc: Document, href: string): void {
  let link = doc.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = doc.createElement('link');
    link.setAttribute('rel', 'canonical');
    doc.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function upsertJsonLd(
  doc: Document,
  data: Record<string, unknown> | ReadonlyArray<Record<string, unknown>> | null | undefined,
): void {
  const existing = doc.getElementById(JSON_LD_SCRIPT_ID);
  if (!data) {
    if (existing) existing.remove();
    return;
  }

  let script = existing as HTMLScriptElement | null;
  if (!script) {
    script = doc.createElement('script');
    script.id = JSON_LD_SCRIPT_ID;
    script.type = 'application/ld+json';
    doc.head.appendChild(script);
  } else {
    script.setAttribute('type', 'application/ld+json');
  }
  // Escape '<' so untrusted listing/merchant strings can never close the script tag
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
}

/** Synchronously apply page `<title>`, meta tags, canonical link, OG/Twitter tags, and JSON-LD. */
export function applyPageSeo(input: PageSeoInput, doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || !targetDoc.head) return;

  const origin = resolveOrigin(input.origin);
  const title = input.title.trim() || DEFAULT_TITLE;
  const description = (input.description?.trim() || DEFAULT_DESCRIPTION).trim();
  const robots: RobotsDirective = input.robots ?? 'index, follow';
  const ogType: OgType = input.ogType ?? 'website';
  const ogTitle = input.ogTitle?.trim() || title;
  const ogDescription = input.ogDescription?.trim() || description;

  const fallbackPath =
    typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/';
  const canonicalUrl = toAbsoluteUrl(input.canonicalPath ?? fallbackPath, origin);
  const imageUrl = input.image?.trim()
    ? toAbsoluteUrl(input.image, origin)
    : `${origin}${DEFAULT_OG_IMAGE_PATH}`;
  const imageAlt = input.imageAlt?.trim() || ogTitle;

  targetDoc.title = title;

  upsertMeta(targetDoc, 'name', 'description', description);
  upsertMeta(targetDoc, 'name', 'robots', robots);
  upsertCanonical(targetDoc, canonicalUrl);

  upsertMeta(targetDoc, 'property', 'og:site_name', SITE_NAME);
  upsertMeta(targetDoc, 'property', 'og:type', ogType);
  upsertMeta(targetDoc, 'property', 'og:title', ogTitle);
  upsertMeta(targetDoc, 'property', 'og:description', ogDescription);
  upsertMeta(targetDoc, 'property', 'og:url', canonicalUrl);
  upsertMeta(targetDoc, 'property', 'og:image', imageUrl);
  upsertMeta(targetDoc, 'property', 'og:image:alt', imageAlt);

  upsertMeta(targetDoc, 'name', 'twitter:card', 'summary_large_image');
  upsertMeta(targetDoc, 'name', 'twitter:title', ogTitle);
  upsertMeta(targetDoc, 'name', 'twitter:description', ogDescription);
  upsertMeta(targetDoc, 'name', 'twitter:image', imageUrl);
  upsertMeta(targetDoc, 'name', 'twitter:image:alt', imageAlt);

  upsertJsonLd(targetDoc, input.jsonLd ?? null);
}

/** React hook keeping document `<head>` SEO metadata and Schema.org JSON-LD synced with the current route. */
export function usePageSeo(input: PageSeoInput): void {
  const {
    title,
    description,
    canonicalPath,
    robots,
    ogType,
    ogTitle,
    ogDescription,
    image,
    imageAlt,
    jsonLd,
    origin,
    enabled = true,
  } = input;

  const jsonLdKey = useMemo(() => (jsonLd ? JSON.stringify(jsonLd) : ''), [jsonLd]);

  useEffect(() => {
    if (!enabled) return;
    applyPageSeo({
      title,
      description,
      canonicalPath,
      robots,
      ogType,
      ogTitle,
      ogDescription,
      image,
      imageAlt,
      jsonLd: jsonLdKey ? (JSON.parse(jsonLdKey) as Record<string, unknown>) : null,
      origin,
    });
  }, [
    enabled,
    title,
    description,
    canonicalPath,
    robots,
    ogType,
    ogTitle,
    ogDescription,
    image,
    imageAlt,
    jsonLdKey,
    origin,
  ]);
}

export function buildWebsiteJsonLd(explicitOrigin?: string): Record<string, unknown> {
  const origin = resolveOrigin(explicitOrigin);
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        name: SITE_NAME,
        url: `${origin}/`,
        description: DEFAULT_DESCRIPTION,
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
        url: `${origin}/`,
        logo: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
      },
    ],
  };
}

export function buildListingJsonLd(
  listing: MarketplaceListing,
  options: {
    merchantName: string;
    reputation?: ReputationSummary | null;
    origin?: string;
  },
): Record<string, unknown> {
  const origin = resolveOrigin(options.origin);
  const url = toAbsoluteUrl(listingPath(listing.pubkey, listing.slug), origin);
  const sellerUrl = toAbsoluteUrl(merchantPath(listing.pubkey), origin);
  const categoryName = getCategoryBySlug(listing.category)?.name ?? listing.category;
  const desc = stripMarkdownForMeta(
    listing.summary.trim() || listing.description.trim() || listing.title,
    240,
  );
  const images =
    listing.images.length > 0
      ? listing.images.map((img) => toAbsoluteUrl(img, origin))
      : [`${origin}${DEFAULT_OG_IMAGE_PATH}`];

  const isOrderable =
    listing.status === 'active' && (listing.stock === null || listing.stock > 0);
  const availability = isOrderable
    ? 'https://schema.org/InStock'
    : 'https://schema.org/OutOfStock';

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': listing.listingType === 'service' ? 'Service' : 'Product',
    name: listing.title,
    description: desc,
    url,
    image: images,
    category: categoryName,
    offers: {
      '@type': 'Offer',
      price: formatGrainsAsXsl(listing.priceGrains),
      priceCurrency: 'XSL',
      availability,
      url,
      seller: {
        '@type': 'Organization',
        name: options.merchantName,
        url: sellerUrl,
      },
    },
  };

  if (options.reputation && options.reputation.totalReviews > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(options.reputation.averageRating.toFixed(2)),
      reviewCount: options.reputation.totalReviews,
      bestRating: 5,
      worstRating: 1,
    };
  }

  return schema;
}

export function buildMerchantJsonLd(options: {
  pubkey: string;
  name: string;
  description: string;
  image?: string | null;
  reputation?: ReputationSummary | null;
  origin?: string;
}): Record<string, unknown> {
  const origin = resolveOrigin(options.origin);
  const url = toAbsoluteUrl(merchantPath(options.pubkey), origin);
  const image = options.image?.trim()
    ? toAbsoluteUrl(options.image, origin)
    : `${origin}${DEFAULT_OG_IMAGE_PATH}`;

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Store',
    name: options.name,
    description: options.description,
    url,
    image,
  };

  if (options.reputation && options.reputation.totalReviews > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(options.reputation.averageRating.toFixed(2)),
      reviewCount: options.reputation.totalReviews,
      bestRating: 5,
      worstRating: 1,
    };
  }

  return schema;
}
