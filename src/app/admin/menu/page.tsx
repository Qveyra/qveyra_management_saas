import { requireRestaurantAdmin } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { canBookings, getAdminAccessContext } from "@/lib/admin-access";
import { t } from "@/lib/i18n";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import MenuPageClient from "./MenuPageClient";
import { requireAdminPageAccess } from "@/lib/admin-page-guard";

export const metadata = { title: "Catalogue – Qveyra Admin" };
export const dynamic = "force-dynamic";

export default async function MenuPage() {
  const user = await requireRestaurantAdmin();
  const restaurantId = user.restaurantId!;
  await requireAdminPageAccess(restaurantId, "/admin/menu");

  const [categories, restaurant] = await Promise.all([
    prisma.category.findMany({
      where: { restaurantId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      // Lean projection: no _count subqueries on every item and variant, and
      // no JSON stringify/parse round trip before passing to the client.
      select: {
        id: true,
        name: true,
        isActive: true,
        menuItems: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            name: true,
            description: true,
            catalogueType: true,
            referenceCode: true,
            unitLabel: true,
            specifications: true,
            isFeatured: true,
            isBestSeller: true,
            priceOnRequest: true,
            isDraft: true,
            price: true,
            imageUrl: true,
            isAvailable: true,
            hasSpicyOption: true,
            hasNoteOption: true,
            discountPercent: true,
            foodType: true,
            variants: {
              orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
              select: { id: true, name: true, price: true, isAvailable: true },
            },
          },
        },
      },
    }),
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        language: true,
        accountType: true,
        currency: true,
        slug: true,
        plan: true,
        featureOverrides: true,
        limitOverrides: true,
        starNumber: true,
        bookingsEnabled: true,
        catalogueSectionOrder: true,
      },
    }),
  ]);
  const lang = restaurant?.language ?? "EN";
  const accessCtx = restaurant ? await getAdminAccessContext(restaurant) : null;
  const bookingsEnabled = accessCtx ? canBookings(accessCtx) : false;
  const services = bookingsEnabled
    ? await prisma.bookableService.findMany({
        where: { restaurantId },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          name: true,
          type: true,
          description: true,
          price: true,
          imageUrl: true,
          capacity: true,
          venueCount: true,
          slotDurationMinutes: true,
          openingMinutes: true,
          closingMinutes: true,
          isBookable: true,
          isActive: true,
          plans: {
            orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
            select: { id: true, name: true, durationMinutes: true, price: true, sortOrder: true, isActive: true },
          },
        },
      })
    : [];

  const serializedCategories = categories.map((category) => ({
    ...category,
    menuItems: category.menuItems.map((item) => ({
      ...item,
      price: String(item.price),
      variants: item.variants.map((variant) => ({ ...variant, price: String(variant.price) })),
    })),
  }));
  const serializedServices = services.map((service) => ({
    ...service,
    price: String(service.price),
    plans: service.plans.map((plan) => ({ ...plan, price: String(plan.price) })),
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t(lang, "Catalogue", "क्याटलग")}</h1>
          <p className="text-muted-foreground text-sm mt-1">
            {bookingsEnabled
              ? t(lang, "Manage everything customers can browse, order, or book in one place.", "ग्राहकले हेर्न, अर्डर गर्न वा बुक गर्न सक्ने सबै कुरा एकै ठाउँमा व्यवस्थापन गर्नुहोस्।")
              : t(lang, "Organise categories and items customers can browse or order.", "ग्राहकले हेर्न वा अर्डर गर्न सक्ने वर्ग र वस्तुहरू व्यवस्थापन गर्नुहोस्।")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/menu/import">
            <Button variant="outline">{t(lang, "Paste Catalogue", "क्याटलग टाँस्नुहोस्")}</Button>
          </Link>
          <Link href="/admin/menu/categories">
            <Button variant="outline">{t(lang, "Manage Categories", "वर्गहरू व्यवस्थापन गर्नुहोस्")}</Button>
          </Link>
          {bookingsEnabled && (
            <Link href="/admin/bookings/services?new=1">
              <Button variant="outline">{t(lang, "+ Bookable Service", "+ बुक हुने सेवा")}</Button>
            </Link>
          )}
          <Link href="/admin/menu/items/new">
            <Button>{t(lang, "+ Add Item", "+ वस्तु थप्नुहोस्")}</Button>
          </Link>
        </div>
      </div>
      <MenuPageClient
        categories={serializedCategories}
        bookableServices={serializedServices}
        bookingsEnabled={bookingsEnabled}
        accountType={restaurant?.accountType ?? "RESTAURANT"}
        currency={restaurant?.currency ?? "Rs."}
        slug={restaurant?.slug ?? ""}
        language={lang}
        sectionOrder={restaurant?.catalogueSectionOrder ?? "BOOKABLE_SERVICES,CATALOGUE"}
      />
    </div>
  );
}
