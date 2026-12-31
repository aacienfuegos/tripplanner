import { BoundedCache } from "@/lib/bounded-cache";

export type RateLimitResult = { readonly limited: false } | { readonly limited: true; readonly retryAfterSeconds: number };

// Sliding window in memory. It is enough for today's single container; with
// several replicas it would have to move to the database (docs/tecnico.md).
// The number of keys is bounded, so a flood of new keys evicts the oldest
// instead of growing the heap.
export class RateLimiter {
  private readonly hits: BoundedCache<string, readonly number[]>;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    maxKeys = 10_000,
  ) {
    this.hits = new BoundedCache(maxKeys);
  }

  private recent(key: string, now: number): readonly number[] {
    return (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
  }

  // Whether `count` more calls would go over the limit, without counting them.
  peek(key: string, now = Date.now(), count = 1): RateLimitResult {
    const recent = this.recent(key, now);
    const excess = recent.length + count - this.limit;
    if (excess <= 0) return { limited: false };
    // They fit once the `excess` oldest calls leave the window.
    const freedAt = (recent[Math.min(excess, recent.length) - 1] ?? now) + this.windowMs;
    return { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((freedAt - now) / 1000)) };
  }

  record(key: string, now = Date.now(), count = 1): void {
    const added = new Array<number>(Math.min(count, this.limit)).fill(now);
    this.hits.set(key, [...this.recent(key, now), ...added].slice(-this.limit));
  }

  // Counts the calls and says whether they went over: all of them or none.
  hit(key: string, now = Date.now(), count = 1): RateLimitResult {
    const result = this.peek(key, now, count);
    if (!result.limited) this.record(key, now, count);
    return result;
  }
}

// Behind Cloudflare and the router's proxy. It slows abuse down; it is not a
// security barrier (PKCE, single use and token entropy are).
export function clientIp(headers: Headers): string {
  return headers.get("cf-connecting-ip")?.trim() || headers.get("x-real-ip")?.trim() || "unknown";
}

export function tooManyRequests(retryAfterSeconds: number, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: "slow_down" },
    { status: 429, headers: { ...headers, "Retry-After": String(retryAfterSeconds) } },
  );
}
