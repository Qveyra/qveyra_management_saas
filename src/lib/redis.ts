import Redis from "ioredis";

let redis: Redis | null = null;
let redisUnavailable = false;

export async function getRedisRateLimitClient(): Promise<Redis | null> {
  const url = process.env.REDIS_URL?.trim();
  if (!url || redisUnavailable) return null;
  if (redis) return redis;
  redis = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
  });
  redis.on("error", () => {
    redisUnavailable = true;
  });
  if (redis.status === "wait") {
    await redis.connect();
  }
  return redis;
}
