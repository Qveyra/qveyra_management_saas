import { redirect } from "next/navigation";
import { getAdminAccessContext } from "@/lib/admin-access";
import { enforceAdminRoute } from "@/lib/admin-route-guard";
import { isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";

export async function requireAdminPageAccess(restaurantId: string, pathname: string) {
  // Use the operational loader so expired/suspended subscriptions are enforced
  // at the page level too, matching requireRestaurantAdmin and the API guards.
  const restaurant = await loadOperationalRestaurant(restaurantId);
  if (!restaurant || !isRestaurantOperational(restaurant)) redirect("/inactive");
  const ctx = await getAdminAccessContext(restaurant);
  enforceAdminRoute(pathname, ctx);
  return ctx;
}
