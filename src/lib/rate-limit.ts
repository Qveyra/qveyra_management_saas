// Rate limiter. Synchronous in-memory fixed window (edge-safe, used by proxy).
// Also exports an async Redis-backed variant for Node API routes so limits are
// shared across replicas when REDIS_URL is configured.

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 20_000;

function prune(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size < MAX_BUCKETS) return;
  const overflow = buckets.size - MAX_BUCKETS + 1;
  let removed = 0;
  for (const key of buckets.keys()) {
    buckets.delete(key);
    if (++removed >= overflow) break;
  }
}

/** Synchronous in-memory limiter. Safe for Edge/middleware and as fallback. */
export function rateLimit(key: string, limit = 10, windowMs = 60_000): boolean {
  const now = Date.now();
  prune(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

/**
 * Edge-compatible async limiter. Uses a Redis-compatible HTTP REST endpoint
 * (e.g. Upstash) when REDIS_REST_URL / REDIS_REST_TOKEN are configured so
 * multiple replicas/hot-edge regions share counters; otherwise falls back to
 * the in-process limiter. The TTL is refreshed on each hit (rolling window).
 */
export async function rateLimitEdgeAsync(key: string, limit = 10, windowMs = 60_000): Promise<boolean> {
  const baseUrl = process.env.REDIS_REST_URL?.trim().replace(/\/+$/, "");
  const token = process.env.REDIS_REST_TOKEN?.trim();
  if (!baseUrl || !token) return rateLimit(key, limit, windowMs);
  try {
    const redisKey = `rl:${key}`;
    const res = await fetch(`${baseUrl}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", redisKey],
        ["PEXPIRE", redisKey, String(windowMs)],
      ]),
      cache: "no-store",
    });
    if (!res.ok) return rateLimit(key, limit, windowMs);
    const data = (await res.json()) as Array<{ result?: unknown }>;
    const count = Number(data[0]?.result);
    if (!Number.isFinite(count)) return rateLimit(key, limit, windowMs);
    return count <= limit;
  } catch {
    return rateLimit(key, limit, windowMs);
  }
}

/**
 * Async limiter: uses Redis when REDIS_URL is configured (shared across app
 * replicas), otherwise falls back to the in-process limiter. Node runtime only.
 */
export async function rateLimitAsync(key: string, limit = 10, windowMs = 60_000): Promise<boolean> {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return rateLimit(key, limit, windowMs);
  try {
    const { getRedisRateLimitClient } = await import("@/lib/redis");
    const client = await getRedisRateLimitClient();
    if (!client) return rateLimit(key, limit, windowMs);
    const result = Number(
      await client.eval(
        `local count = redis.call('INCR', KEYS[1])
         if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
         if count <= tonumber(ARGV[1]) then return 1 end
         return 0`,
        1,
        `rl:${key}`,
        String(limit),
        String(windowMs)
      )
    );
    return result === 1;
  } catch {
    return rateLimit(key, limit, windowMs);
  }
}

/** Remaining requests in the current window (diagnostics/tests). */
export function rateLimitRemaining(key: string, limit = 10): number {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= Date.now()) return limit;
  return Math.max(0, limit - bucket.count);
}

/** Test helper — resets all counters. */
export function resetRateLimits(): void {
  buckets.clear();
}

function firstHeaderValue(value: string | null): string | null {
  if (!value) return null;
  const first = value.split(",")[0]?.trim();
  return first || null;
}

function lastHeaderValue(value: string | null): string | null {
  if (!value) return null;
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts[parts.length - 1] : null;
}

function normalizeIp(value: string): string {
  // Strip IPv6-mapped IPv4 prefix and any port suffix (1.2.3.4:5678).
  const trimmed = value.trim();
  if (trimmed.startsWith("::ffff:")) return trimmed.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(trimmed)) return trimmed.split(":")[0];
  return trimmed;
}

/**
 * Best-effort client IP.
 *
 * Trust model:
 *  - `x-real-ip` is set by our reverse proxy (nginx) and cannot be spoofed by
 *    clients that reach the app through it.
 *  - `x-forwarded-for` is append-only through proxies, so the RIGHTMOST entry
 *    is the one added by the nearest trusted proxy. The leftmost value is
 *    attacker-controlled and must not be trusted.
 *  - `cf-connecting-ip` is only meaningful behind Cloudflare; it is used last.
 *
 * Set `TRUST_PROXY=false` when the app is exposed directly (no proxy) so these
 * headers are ignored entirely. Compose binds the container to 127.0.0.1, so
 * the proxy is the only reachable path in production.
 */
export function clientIp(req: Request): string {
  if (process.env.TRUST_PROXY !== "false") {
    const real = firstHeaderValue(req.headers.get("x-real-ip"));
    if (real) return normalizeIp(real);

    const forwarded = lastHeaderValue(req.headers.get("x-forwarded-for"));
    if (forwarded) return normalizeIp(forwarded);

    const cf = firstHeaderValue(req.headers.get("cf-connecting-ip"));
    if (cf) return normalizeIp(cf);
  }

  // No trusted address available (direct dev traffic, health checks). All
  // such callers share a bucket rather than being treated as unlimited.
  return "unknown";
}
