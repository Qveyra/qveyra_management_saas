import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";

const patchSchema = z.object({
  isAvailable: z.boolean().optional(),
  price: z.coerce.number().positive().optional(),
}).refine((data) => data.isAvailable !== undefined || data.price !== undefined, {
  message: "Provide isAvailable or price",
});

async function getRestaurantId(): Promise<string | null> {
  const session = await auth();
  return (session?.user as { restaurantId?: string | null })?.restaurantId ?? null;
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ itemId: string; variantId: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/menu/items/[itemId]/variants/[variantId]");
  if (featureDenied) return featureDenied;

  const { itemId, variantId } = await params;

  // The item must exist and belong to this restaurant first.
  const item = await prisma.menuItem.findFirst({ where: { id: itemId, restaurantId } });
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const variant = await prisma.menuItemVariant.findFirst({ where: { id: variantId, menuItemId: itemId } });
  if (!variant) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = await req.json();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.menuItemVariant.update({
      where: { id: variantId },
      data: parsed.data,
    });
    // Item price mirrors the highest variant price, matching the item form.
    const all = await tx.menuItemVariant.findMany({ where: { menuItemId: itemId }, select: { price: true } });
    const maxPrice = all.reduce((max, v) => Math.max(max, Number(v.price)), 0);
    if (maxPrice > 0) {
      await tx.menuItem.update({ where: { id: itemId }, data: { price: maxPrice.toFixed(2) } });
    }
    return next;
  });
  return NextResponse.json(updated);
}
