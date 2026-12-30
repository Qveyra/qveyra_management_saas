import { requireRestaurantAdmin } from "@/lib/auth-guard";
import { getAdminSessionOverview, getRestaurantById, getRemoteOrders } from "@/lib/db";
import { t } from "@/lib/i18n";
import OrdersClient from "./OrdersClient";
import { requireAdminPageAccess } from "@/lib/admin-page-guard";

export const metadata = { title: "Orders & Checkout – Qveyra Admin" };
export const dynamic = "force-dynamic";

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string; orderId?: string }>;
}) {
  const user = await requireRestaurantAdmin();
  await requireAdminPageAccess(user.restaurantId!, "/admin/orders");
  const { session, orderId } = await searchParams;
  const [sessions, restaurant, remoteOrders] = await Promise.all([
    getAdminSessionOverview(user.restaurantId!),
    getRestaurantById(user.restaurantId!),
    getRemoteOrders(user.restaurantId!),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">
          {t(restaurant?.language, "Orders & Table Checkout", "अर्डर र टेबल चेकआउट")}
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          {t(restaurant?.language, "Manage orders, preparation progress, and 1-click checkout", "अर्डर, तयारी स्थिति र एक-क्लिक चेकआउट व्यवस्थापन गर्नुहोस्")}
        </p>
      </div>
      <OrdersClient
        sessions={JSON.parse(JSON.stringify(sessions))}
        remoteOrders={JSON.parse(JSON.stringify(remoteOrders))}
        restaurant={restaurant ? JSON.parse(JSON.stringify(restaurant)) : undefined}
        focusSessionId={session ?? undefined}
        focusOrderId={orderId ?? undefined}
      />
    </div>
  );
}
