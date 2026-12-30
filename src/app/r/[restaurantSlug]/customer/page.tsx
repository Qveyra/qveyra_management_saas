import { notFound } from "next/navigation";
import { getRestaurantBySlug, getPublicMenu, getBookableServices } from "@/lib/db";
import { loadOperationalRestaurant, getEffectiveAccess, canOrder, canBook } from "@/lib/plans";
import { businessDateKey, todayBusinessDate } from "@/lib/business-date";
import RemoteCustomerClient from "./RemoteCustomerClient";

export const dynamic = "force-dynamic";

export default async function CustomerCataloguePage({ params }: { params: Promise<{ restaurantSlug: string }> }) {
  const { restaurantSlug } = await params;
  const restaurant = await getRestaurantBySlug(restaurantSlug);
  if (!restaurant || !restaurant.isActive) notFound();
  const op = await loadOperationalRestaurant(restaurant.id);
  if (!op || !op.isActive) notFound();
  const access = await getEffectiveAccess(op);
  const orderingEnabled = canOrder(access, op.accountType);
  const bookingEnabled = canBook(access, op.bookingsEnabled);
  const categories = await getPublicMenu(restaurant.id);
  const services = bookingEnabled ? await getBookableServices(restaurant.id) : [];

  return (
    <RemoteCustomerClient
      restaurant={JSON.parse(JSON.stringify({
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        description: restaurant.description,
        currency: restaurant.currency,
        phone: restaurant.phone,
        address: restaurant.address,
        language: restaurant.language,
      }))}
      categories={JSON.parse(JSON.stringify(categories))}
      services={JSON.parse(JSON.stringify(services))}
      orderingEnabled={orderingEnabled}
      bookingEnabled={bookingEnabled}
      today={businessDateKey(todayBusinessDate())}
    />
  );
}
