export interface SlidingWindowRateLimiterOptions {
  /** Maximum events permitted per key within `windowMs`. `<= 0` disables limiting. */
  limitPerWindow: number;
  /** Sliding window duration in milliseconds (default 60_000 ms). */
  windowMs?: number;
  /** Injectable clock for deterministic tests. */
  nowMs?: () => number;
}

/**
 * In-memory per-pubkey sliding-window rate limiter.
 */
export class SlidingWindowRateLimiter {
  private readonly limitPerWindow: number;
  private readonly windowMs: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.limitPerWindow = Math.trunc(options.limitPerWindow);
    this.windowMs = Math.max(1, Math.trunc(options.windowMs ?? 60_000));
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /**
   * Attempt to consume one quota slot for `key`.
   * Returns `true` if allowed, or `false` if the sliding window limit is exhausted.
   */
  allow(key: string): boolean {
    if (this.limitPerWindow <= 0) {
      return true;
    }

    const now = this.nowMs();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);

    if (!existing || existing.length === 0) {
      this.buckets.set(key, [now]);
      return true;
    }

    // Evict timestamps outside the sliding window
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid] <= cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      existing.splice(0, firstValid);
    }

    if (existing.length >= this.limitPerWindow) {
      return false;
    }

    existing.push(now);

    // Periodically clean stale empty buckets when map grows
    if (this.buckets.size > 1000) {
      this.prune(cutoff);
    }

    return true;
  }

  /** Remove expired buckets to bound memory usage. */
  prune(cutoffMs = this.nowMs() - this.windowMs): void {
    for (const [key, timestamps] of this.buckets.entries()) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoffMs) {
        this.buckets.delete(key);
      }
    }
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.buckets.clear();
    } else {
      this.buckets.delete(key);
    }
  }
}
