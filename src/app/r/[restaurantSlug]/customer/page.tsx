import { notFound } from "next/navigation";
import { getRestaurantBySlug, getPublicMenu, getBookableServices } from "@/lib/db";
import { loadOperationalRestaurant, getEffectiveAccess, canOrder, canBook } from "@/lib/plans";
import RemoteCustomerClient from "./RemoteCustomerClient";

export const dynamic = "force-dynamic";

export default async function CustomerCataloguePage({ params }: { params: Promise<{ restaurantSlug: string }> }) {
  const { restaurantSlug } = await params;
  const restaurant = await getRestaurantBySlug(restaurantSlug);
  if (!restaurant || !restaurant.isActive) notFound();
  const op = await loadOperationalRestaurant(restaurant.id);
  const access = op ? await getEffectiveAccess(op) : null;
  const orderingEnabled = access ? canOrder(access, restaurant.accountType) : false;
  const bookingEnabled = access && op ? canBook(access, op.bookingsEnabled) : false;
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
    />
  );
}
