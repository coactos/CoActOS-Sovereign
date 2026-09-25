/** Small fixed-window, in-memory rate limiter (one app process per instance). */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>();
  readonly #limit: number;
  readonly #windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** Record a hit for `key`; returns false once the key is over its limit for this window. */
  take(key: string, now = Date.now()): boolean {
    const h = this.#hits.get(key);
    if (!h || h.resetAt <= now) {
      this.#hits.set(key, { count: 1, resetAt: now + this.#windowMs });
      if (this.#hits.size > 10_000) this.#prune(now);
      return true;
    }
    h.count++;
    return h.count <= this.#limit;
  }

  #prune(now: number) {
    for (const [k, v] of this.#hits) if (v.resetAt <= now) this.#hits.delete(k);
  }
}
