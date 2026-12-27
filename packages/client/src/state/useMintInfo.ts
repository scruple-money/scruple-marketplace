import { useEffect, useMemo, useState } from 'react';
import {
  isValidMintUrl,
  normalizeMintUrl,
  type MintInfoResponse,
} from '@scruple-marketplace/shared';
import { fetchMintInfo } from '../lib/api-client';

const POSITIVE_CACHE_TTL_MS = 5 * 60_000;
const NEGATIVE_CACHE_TTL_MS = 15_000;

interface CachedMintEntry {
  value: MintInfoResponse;
  expiresAt: number;
}

const mintInfoCache = new Map<string, CachedMintEntry>();
const mintInfoInFlight = new Map<string, Promise<MintInfoResponse>>();

function unreachableMint(url: string, error: string): MintInfoResponse {
  return {
    url,
    reachable: false,
    federationId: null,
    federationIdVerified: false,
    network: null,
    suiteId: null,
    status: null,
    migrationTargetFedId: null,
    custodyMode: null,
    threshold: null,
    guardiansTotal: null,
    guardians: [],
    guardianUrls: [],
    error,
  };
}

function getFreshCached(normUrl: string): MintInfoResponse | null {
  const entry = mintInfoCache.get(normUrl);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    mintInfoCache.delete(normUrl);
    return null;
  }
  return entry.value;
}

/** Clear the in-memory browser mint federation cache (primarily for unit tests). */
export function clearMintInfoCache(): void {
  mintInfoCache.clear();
  mintInfoInFlight.clear();
}

/**
 * Resolve SIP-0002 federation metadata for a mint URL via `/api/mint/info` with client-side TTL
 * caching and in-flight deduplication.
 */
export async function resolveMintInfoCached(rawUrl: string): Promise<MintInfoResponse> {
  const norm = normalizeMintUrl(rawUrl);
  if (!norm || !isValidMintUrl(norm)) {
    return unreachableMint(norm || rawUrl.trim(), 'Invalid eCash mint URL.');
  }

  const cached = getFreshCached(norm);
  if (cached) return cached;

  const existing = mintInfoInFlight.get(norm);
  if (existing) return existing;

  const promise = fetchMintInfo(norm)
    .then((info) => {
      const normalizedInfo: MintInfoResponse = {
        ...info,
        url: normalizeMintUrl(info.url || norm) || norm,
      };
      const ttl = normalizedInfo.reachable ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
      mintInfoCache.set(norm, { value: normalizedInfo, expiresAt: Date.now() + ttl });
      return normalizedInfo;
    })
    .catch((err) => {
      const fallback = unreachableMint(
        norm,
        err instanceof Error ? err.message : 'Unable to reach mint federation lookup service.',
      );
      mintInfoCache.set(norm, {
        value: fallback,
        expiresAt: Date.now() + NEGATIVE_CACHE_TTL_MS,
      });
      return fallback;
    })
    .finally(() => {
      mintInfoInFlight.delete(norm);
    });

  mintInfoInFlight.set(norm, promise);
  return promise;
}

function collectCachedSnapshot(urls: readonly string[]): Map<string, MintInfoResponse> {
  const map = new Map<string, MintInfoResponse>();
  for (const url of urls) {
    const cached = getFreshCached(url);
    if (cached) map.set(url, cached);
  }
  return map;
}

/**
 * React hook that resolves SIP-0002 federation metadata (including verified `federationId` and
 * all guardian gateway URLs) for a list of mint URLs via `/api/mint/info`.
 */
export function useResolvedMints(mintUrls: readonly string[]): {
  resolvedMints: ReadonlyMap<string, MintInfoResponse>;
  loading: boolean;
} {
  const normalizedUrls = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of mintUrls) {
      const norm = normalizeMintUrl(raw);
      if (norm && isValidMintUrl(norm) && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
    return out;
  }, [mintUrls]);

  const urlKey = normalizedUrls.join('\n');

  const [resolvedMints, setResolvedMints] = useState<Map<string, MintInfoResponse>>(() =>
    collectCachedSnapshot(normalizedUrls),
  );
  const [loading, setLoading] = useState<boolean>(() =>
    normalizedUrls.some((u) => !getFreshCached(u)),
  );

  useEffect(() => {
    const snapshot = collectCachedSnapshot(normalizedUrls);
    setResolvedMints(snapshot);

    const missing = normalizedUrls.filter((u) => !snapshot.has(u));
    if (missing.length === 0) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    void Promise.all(
      missing.map(async (url) => ({
        url,
        info: await resolveMintInfoCached(url),
      })),
    ).then((results) => {
      if (cancelled) return;
      setResolvedMints((prev) => {
        const next = new Map(prev);
        for (const { url, info } of results) {
          next.set(url, info);
        }
        return next;
      });
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);

  return { resolvedMints, loading };
}
