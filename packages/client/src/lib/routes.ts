import { useCallback, useEffect, useState } from 'react';
import { normalizePubkey } from '@scruple-marketplace/shared';

export type AppRoute =
  | {
      name: 'browse';
      query?: string;
      category?: string;
      type?: string;
      tag?: string;
    }
  | { name: 'listing'; pubkey: string; slug: string }
  | { name: 'merchant'; pubkey: string }
  | { name: 'sell' }
  | { name: 'orders'; orderId?: string }
  | { name: 'messages'; peerPubkey?: string }
  | { name: 'admin' }
  | { name: 'not_found'; path: string };

const NAVIGATE_EVENT = 'scruple-marketplace:navigate';

export function browsePath(params?: {
  query?: string;
  category?: string;
  type?: string;
  tag?: string | null;
}): string {
  if (!params) return '/';
  const search = new URLSearchParams();
  if (params.query?.trim()) search.set('q', params.query.trim());
  if (params.category && params.category !== 'all') search.set('category', params.category);
  if (params.type && params.type !== 'all') search.set('type', params.type);
  if (params.tag?.trim()) search.set('tag', params.tag.trim().toLowerCase());
  const qs = search.toString();
  return qs ? `/?${qs}` : '/';
}

export function listingPath(pubkey: string, slug: string): string {
  const norm = normalizePubkey(pubkey) ?? pubkey.trim();
  return `/listing/${encodeURIComponent(norm)}/${encodeURIComponent(slug.trim().toLowerCase())}`;
}

export function merchantPath(pubkey: string): string {
  const norm = normalizePubkey(pubkey) ?? pubkey.trim();
  return `/merchant/${encodeURIComponent(norm)}`;
}

export function sellPath(): string {
  return '/sell';
}

export function ordersPath(orderId?: string): string {
  if (!orderId?.trim()) return '/orders';
  return `/orders/${encodeURIComponent(orderId.trim())}`;
}

export function messagesPath(peerPubkey?: string): string {
  if (!peerPubkey?.trim()) return '/messages';
  const norm = normalizePubkey(peerPubkey) ?? peerPubkey.trim();
  return `/messages/${encodeURIComponent(norm)}`;
}

export function adminPath(): string {
  return '/admin';
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseRoute(pathname: string, search = ''): AppRoute {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  const segments = cleanPath === '/' ? [] : cleanPath.slice(1).split('/').map(safeDecode);

  if (segments.length === 0) {
    const sp = new URLSearchParams(search);
    const query = sp.get('q') ?? undefined;
    const category = sp.get('category') ?? undefined;
    const type = sp.get('type') ?? undefined;
    const tag = sp.get('tag')?.trim().toLowerCase() || undefined;
    return { name: 'browse', query, category, type, tag };
  }

  if (segments[0] === 'listing' && segments.length >= 3) {
    const pubkey = normalizePubkey(segments[1]);
    const slug = segments[2].trim().toLowerCase();
    if (pubkey && slug) {
      return { name: 'listing', pubkey, slug };
    }
    return { name: 'not_found', path: cleanPath };
  }

  if (segments[0] === 'merchant' && segments.length === 2) {
    const pubkey = normalizePubkey(segments[1]);
    if (pubkey) {
      return { name: 'merchant', pubkey };
    }
    return { name: 'not_found', path: cleanPath };
  }

  if (segments[0] === 'sell' && segments.length === 1) {
    return { name: 'sell' };
  }

  if (segments[0] === 'orders') {
    if (segments.length === 1) return { name: 'orders' };
    if (segments.length === 2 && segments[1].trim()) {
      return { name: 'orders', orderId: segments[1].trim() };
    }
    return { name: 'not_found', path: cleanPath };
  }

  if (segments[0] === 'messages') {
    if (segments.length === 1) return { name: 'messages' };
    if (segments.length === 2) {
      const peer = normalizePubkey(segments[1]);
      if (peer) return { name: 'messages', peerPubkey: peer };
    }
    return { name: 'not_found', path: cleanPath };
  }

  if (segments[0] === 'admin' && segments.length === 1) {
    return { name: 'admin' };
  }

  return { name: 'not_found', path: cleanPath };
}

export function navigate(
  path: string,
  options?: { replace?: boolean; scroll?: boolean },
): void {
  if (typeof window === 'undefined') return;
  const target = path.startsWith('/') ? path : `/${path}`;
  const current = `${window.location.pathname}${window.location.search}`;
  if (current !== target) {
    if (options?.replace) {
      window.history.replaceState(null, '', target);
    } else {
      window.history.pushState(null, '', target);
    }
    if (options?.scroll !== false) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }
  window.dispatchEvent(new CustomEvent(NAVIGATE_EVENT, { detail: { path: target } }));
}

function readCurrentLocation(): { pathname: string; search: string } {
  if (typeof window === 'undefined') {
    return { pathname: '/', search: '' };
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || '',
  };
}

export function useRoute(): {
  route: AppRoute;
  pathname: string;
  search: string;
  path: string;
  navigate: typeof navigate;
} {
  const [loc, setLoc] = useState(readCurrentLocation);

  useEffect(() => {
    const sync = () => setLoc(readCurrentLocation());
    window.addEventListener('popstate', sync);
    window.addEventListener(NAVIGATE_EVENT, sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener(NAVIGATE_EVENT, sync);
    };
  }, []);

  const nav = useCallback(
    (target: string, options?: { replace?: boolean; scroll?: boolean }) => {
      navigate(target, options);
    },
    [],
  );

  return {
    route: parseRoute(loc.pathname, loc.search),
    pathname: loc.pathname,
    search: loc.search,
    path: `${loc.pathname}${loc.search}`,
    navigate: nav,
  };
}
