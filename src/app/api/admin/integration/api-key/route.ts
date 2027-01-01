import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { createIntegrationApiKey } from "@/lib/integration-auth";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
  if (!restaurantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { slug: true, apiKeyPrefix: true, apiKeyHash: true },
  });

  if (!restaurant) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({
    slug: restaurant.slug,
    configured: Boolean(restaurant.apiKeyHash && restaurant.apiKeyPrefix),
    apiKeyPrefix: restaurant.apiKeyPrefix ?? null,
  });
}

export async function POST() {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
  if (!restaurantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { rawKey, apiKeyPrefix, apiKeyHash } = createIntegrationApiKey();

  const updated = await prisma.restaurant.update({
    where: { id: restaurantId },
    data: { apiKeyHash, apiKeyPrefix },
    select: { slug: true, apiKeyPrefix: true },
  });

  return NextResponse.json({
    slug: updated.slug,
    apiKey: rawKey,
    apiKeyPrefix: updated.apiKeyPrefix,
  });
}

export async function DELETE() {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
  if (!restaurantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await prisma.restaurant.update({
    where: { id: restaurantId },
    data: { apiKeyHash: null, apiKeyPrefix: null },
  });

  return NextResponse.json({ revoked: true });
}
