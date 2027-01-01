import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";

export function hashIntegrationApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

export function createIntegrationApiKey(): {
  rawKey: string;
  apiKeyPrefix: string;
  apiKeyHash: string;
} {
  const rawKey = `qm_live_${randomBytes(24).toString("hex")}`;
  return {
    rawKey,
    apiKeyPrefix: rawKey.slice(0, 16),
    apiKeyHash: hashIntegrationApiKey(rawKey),
  };
}

export function extractIntegrationApiKey(req: Request): string | null {
  const headerKey = req.headers.get("x-api-key")?.trim();
  if (headerKey) return headerKey;

  const authHeader = req.headers.get("authorization")?.trim();
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  return null;
}

export async function verifyBusinessIntegrationApiKey(slug: string, rawKey: string) {
  if (!slug || !rawKey) return null;

  const restaurant = await prisma.restaurant.findUnique({
    where: { slug: slug.trim().toLowerCase() },
    select: {
      id: true,
      slug: true,
      name: true,
      accountType: true,
      currency: true,
      bookingsEnabled: true,
      apiKeyHash: true,
    },
  });

  if (!restaurant?.apiKeyHash) return null;

  const candidateHash = Buffer.from(hashIntegrationApiKey(rawKey), "hex");
  const storedHash = Buffer.from(restaurant.apiKeyHash, "hex");
  if (
    candidateHash.length !== storedHash.length ||
    !timingSafeEqual(candidateHash, storedHash)
  ) {
    return null;
  }

  const operational = await loadOperationalRestaurant(restaurant.id);
  if (!operational || !isRestaurantOperational(operational)) {
    return null;
  }

  return { restaurant, operational };
}
