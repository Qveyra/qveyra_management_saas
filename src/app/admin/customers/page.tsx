import { requireRestaurantAdmin } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { getAdminAccessContext, canBookings, canTakeOrders } from "@/lib/admin-access";
import { redirect } from "next/navigation";
import CustomersClient from "./CustomersClient";

export const dynamic = "force-dynamic";

export default async function CustomersPage() {
  const user = await requireRestaurantAdmin();
  const restaurant = await prisma.restaurant.findUnique({ where: { id: user.restaurantId! }, select: { id: true, name: true, slug: true, language: true, plan: true, featureOverrides: true, limitOverrides: true, starNumber: true, bookingsEnabled: true, accountType: true } });
  if (!restaurant) redirect("/admin");
  const access = await getAdminAccessContext(restaurant);
  if (!canTakeOrders(access) && !canBookings(access)) redirect("/admin/feature-unavailable");
  return <CustomersClient slug={restaurant.slug} language={restaurant.language} />;
}
