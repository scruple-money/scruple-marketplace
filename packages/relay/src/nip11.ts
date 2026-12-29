import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HttpHandler } from '@scruple-marketplace/shared';

export interface RelayLimits {
  max_message_length: number;
  max_subscriptions: number;
  max_filters: number;
  max_limit: number;
  max_subid_length: number;
  max_event_tags: number;
  max_content_length: number;
}

export const DEFAULT_RELAY_LIMITS: Readonly<RelayLimits> = {
  max_message_length: 131072,
  max_subscriptions: 24,
  max_filters: 12,
  max_limit: 500,
  max_subid_length: 64,
  max_event_tags: 250,
  max_content_length: 65536,
};

export const SUPPORTED_NIPS: readonly number[] = [1, 9, 11, 42, 50, 59, 70, 99];

export interface Nip11Document {
  name: string;
  description: string;
  pubkey?: string;
  contact?: string;
  supported_nips: number[];
  software: string;
  version: string;
  limitation: RelayLimits & {
    auth_required: false;
    payment_required: false;
    restricted_writes: true;
  };
  /** Non-standard extension: base URL of the companion Blossom media server. */
  blossom_url?: string;
}

export interface Nip11Options {
  name?: string;
  description?: string;
  pubkey?: string;
  contact?: string;
  software?: string;
  version?: string;
  publicUrl?: string;
  /** Base URL (or relative path) of the companion Blossom media server, advertised as `blossom_url`. */
  blossomUrl?: string;
  limits?: Partial<RelayLimits>;
  paths?: readonly string[];
}

function resolveBlossomUrl(blossomUrl?: string, publicUrl?: string): string | undefined {
  const raw = blossomUrl?.trim();
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\/+$/, '');
  }
  const base = publicUrl?.trim().replace(/\/+$/, '');
  if (base && /^https?:\/\//i.test(base)) {
    const suffix = raw.startsWith('/') ? raw : `/${raw}`;
    return `${base}${suffix}`.replace(/\/+$/, '');
  }
  return raw.replace(/\/+$/, '') || '/';
}

export function buildNip11Document(options: Nip11Options = {}): Nip11Document {
  const limits: RelayLimits = {
    ...DEFAULT_RELAY_LIMITS,
    ...options.limits,
  };

  const doc: Nip11Document = {
    name: options.name?.trim() || 'Scruple Marketplace Relay',
    description:
      options.description?.trim() ||
      'Open-read, NIP-42 authenticated-write Nostr relay for Scruple Marketplace (physical goods, digital products, and fixed-price services settled in Scruple eCash and on-chain XSL).',
    supported_nips: [...SUPPORTED_NIPS],
    software: options.software?.trim() || 'scruple-marketplace-relay',
    version: options.version?.trim() || '0.1.0',
    limitation: {
      ...limits,
      auth_required: false,
      payment_required: false,
      restricted_writes: true,
    },
  };

  if (options.pubkey && options.pubkey.trim().length > 0) {
    doc.pubkey = options.pubkey.trim();
  }
  if (options.contact && options.contact.trim().length > 0) {
    doc.contact = options.contact.trim();
  }
  const resolvedBlossomUrl = resolveBlossomUrl(options.blossomUrl, options.publicUrl);
  if (resolvedBlossomUrl) {
    doc.blossom_url = resolvedBlossomUrl;
  }

  return doc;
}

function acceptsNostrJson(req: IncomingMessage): boolean {
  const accept = req.headers.accept;
  if (!accept) return false;
  if (Array.isArray(accept)) {
    return accept.some((h) => h.toLowerCase().includes('application/nostr+json'));
  }
  return accept.toLowerCase().includes('application/nostr+json');
}

function normalizePathname(rawUrl: string | undefined): string {
  try {
    const parsed = new URL(rawUrl ?? '/', 'http://localhost');
    const trimmed = parsed.pathname.replace(/\/+$/, '');
    return trimmed === '' ? '/' : trimmed;
  } catch {
    return '/';
  }
}

/**
 * Create an HTTP handler implementing NIP-11 Relay Information Document.
 * Responds on `GET`/`HEAD` requests to `/` or `/ws` (configurable via `paths`)
 * when `Accept` includes `application/nostr+json`.
 */
export function createNip11Handler(options: Nip11Options = {}): HttpHandler {
  const doc = buildNip11Document(options);
  const body = JSON.stringify(doc);
  const allowedPaths = new Set(
    (options.paths ?? ['/', '/ws']).map((p) => {
      const trimmed = p.replace(/\/+$/, '');
      return trimmed === '' ? '/' : trimmed;
    }),
  );

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return false;
    }

    const pathname = normalizePathname(req.url);
    if (!allowedPaths.has(pathname)) {
      return false;
    }

    if (!acceptsNostrJson(req)) {
      return false;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/nostr+json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');

    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(body);
    }
    return true;
  };
}
