import { requireRestaurantAdmin } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { getAdminAccessContext, canBookings } from "@/lib/admin-access";
import { redirect } from "next/navigation";
import CustomersClient from "@/app/admin/customers/CustomersClient";

export const metadata = { title: "Our Customers – Bookings Admin" };
export const dynamic = "force-dynamic";

export default async function BookingsCustomersPage() {
  const user = await requireRestaurantAdmin();
  const restaurant = await prisma.restaurant.findUnique({
    where: { id: user.restaurantId! },
    select: { id: true, name: true, slug: true, language: true, plan: true, featureOverrides: true, limitOverrides: true, starNumber: true, bookingsEnabled: true, accountType: true },
  });
  if (!restaurant) redirect("/bookings-admin");
  const access = await getAdminAccessContext(restaurant);
  if (!canBookings(access)) redirect("/admin/feature-unavailable");
  return <CustomersClient slug={restaurant.slug} name={restaurant.name} language={restaurant.language} orderingEnabled={false} bookingEnabled />;
}
