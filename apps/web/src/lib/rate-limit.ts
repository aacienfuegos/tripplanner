import { isIPv6 } from "node:net";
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

  // Takes back one call counted at `at`: for limits on failures, which count the
  // attempt first so that several at once can't all pass before any is counted.
  forget(key: string, at: number): void {
    const hits = this.hits.get(key) ?? [];
    const index = hits.lastIndexOf(at);
    if (index !== -1) this.hits.set(key, hits.toSpliced(index, 1));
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
  const ip = headers.get("cf-connecting-ip")?.trim() || headers.get("x-real-ip")?.trim() || "unknown";
  return isIPv6(ip) ? ipv6Network(ip) : ip;
}

// Whoever has one IPv6 address has its whole /64, so that is what counts. An
// IPv4 address written as IPv6 is still that one address.
function ipv6Network(ip: string): string {
  const [address] = ip.toLowerCase().split("%");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped) return mapped[1];
  const [head, tail] = address.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    // A dotted IPv4 at the end takes the room of two groups.
    const after = tail ? tail.split(":").length + (tail.includes(".") ? 1 : 0) : 0;
    while (groups.length < 8 - after && groups.length < 4) groups.push("0");
    if (groups.length < 4 && tail) groups.push(...tail.split(":"));
  }
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":")}::/64`;
}

export function tooManyRequests(retryAfterSeconds: number, headers: Record<string, string> = {}): Response {
  return Response.json(
    { error: "slow_down" },
    { status: 429, headers: { ...headers, "Retry-After": String(retryAfterSeconds) } },
  );
}
