import { NextResponse } from "next/server";
import { getBookableServices, getPublicMenu } from "@/lib/db";
import {
  extractIntegrationApiKey,
  verifyBusinessIntegrationApiKey,
} from "@/lib/integration-auth";
import { canBook, getEffectiveAccess } from "@/lib/plans";

export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const rawKey = extractIntegrationApiKey(req);

  if (!rawKey) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Missing API key" } },
      { status: 401 },
    );
  }

  const verified = await verifyBusinessIntegrationApiKey(slug, rawKey);
  if (!verified) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Invalid API key or inactive business" } },
      { status: 401 },
    );
  }

  const { restaurant, operational } = verified;
  const access = await getEffectiveAccess(operational);
  const bookingEnabled = canBook(access, operational.bookingsEnabled);

  const [categories, services] = await Promise.all([
    getPublicMenu(restaurant.id),
    bookingEnabled ? getBookableServices(restaurant.id) : Promise.resolve([]),
  ]);

  const activeCategories = categories.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    sortOrder: c.sortOrder,
  }));

  const items = categories.flatMap((c) =>
    c.menuItems.map((item) => ({
      id: item.id,
      categoryId: item.categoryId,
      name: item.name,
      description: item.description,
      catalogueType: item.catalogueType,
      referenceCode: item.referenceCode,
      unitLabel: item.unitLabel,
      price: Number(item.price),
      priceOnRequest: item.priceOnRequest,
      discountPercent: item.discountPercent,
      imageUrl: item.imageUrl,
      isAvailable: item.isAvailable,
      isFeatured: item.isFeatured,
      isBestSeller: item.isBestSeller,
      foodType: item.foodType,
      sortOrder: item.sortOrder,
      variants: item.variants.map((v) => ({
        id: v.id,
        name: v.name,
        price: Number(v.price),
        foodType: v.foodType,
      })),
    })),
  );

  const mappedServices = services.map((svc) => ({
    id: svc.id,
    name: svc.name,
    type: svc.type,
    description: svc.description,
    price: Number(svc.price),
    imageUrl: svc.imageUrl,
    isBookable: svc.isBookable,
    sortOrder: svc.sortOrder,
    plans: svc.plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      durationMinutes: plan.durationMinutes,
      price: Number(plan.price),
    })),
  }));

  return NextResponse.json({
    success: true,
    data: {
      business: {
        slug: restaurant.slug,
        name: restaurant.name,
        accountType: restaurant.accountType,
        currency: restaurant.currency,
        bookingsEnabled: bookingEnabled,
      },
      categories: activeCategories,
      items,
      services: mappedServices,
    },
  });
}
