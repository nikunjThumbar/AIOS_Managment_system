/** Sliding-window limiter per key, in memory (one server). Returns how many seconds to wait, or 0 when allowed. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs = 60_000,
  ) {}

  take(key: string, now = Date.now()): number {
    const recent = (this.hits.get(key) ?? []).filter(
      (t) => now - t < this.windowMs,
    );
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5_000)
      for (const [k, v] of this.hits)
        if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    return 0;
  }
}

export const apiRateLimiter = new RateLimiter(
  Number(process.env.API_RATE_LIMIT_PER_MIN) || 60,
);
