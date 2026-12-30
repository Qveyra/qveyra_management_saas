import { NextResponse } from "next/server";
import { z } from "zod";
import crypto from "node:crypto";
import { createRemoteOrder } from "@/lib/db";
import { verifyRemoteCustomer } from "@/lib/remote-customer";
import { getEffectiveAccess, canOrder, loadOperationalRestaurant } from "@/lib/plans";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

const remoteOrderSchema = z.object({
  slug: z.string().trim().min(1).max(160),
  verificationToken: z.string().min(20).max(200),
  deliveryAddress: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(500).optional(),
  clientRequestId: z.string().trim().min(1).max(200).optional(),
  items: z.array(z.object({
    menuItemId: z.string().min(1),
    variantId: z.string().min(1).optional().nullable(),
    quantity: z.number().int().positive().max(100),
    isSpicy: z.boolean().optional(),
    note: z.string().max(500).optional(),
  })).min(1).max(100),
});

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`remote-order:${clientIp(req)}`, 20, 60_000))) {
      return apiError("Too many attempts. Try again in a minute.", 429);
    }
    const parsed = await readJson(req, remoteOrderSchema);
    if (!parsed.ok) return parsed.response;
    const verified = await verifyRemoteCustomer(parsed.data.slug, parsed.data.verificationToken);
    if (!verified) return apiError("Customer verification is invalid or expired.", 401);

    const restaurant = await loadOperationalRestaurant(verified.restaurantId);
    if (!restaurant?.isActive) return apiError("Business is unavailable.", 403);
    const access = await getEffectiveAccess(restaurant);
    if (!canOrder(access, restaurant.accountType)) return apiError("Remote ordering is not available.", 403);

    const customerToken = crypto.randomBytes(24).toString("hex");
    const { order, duplicate } = await createRemoteOrder({
      restaurantId: verified.restaurantId,
      customerId: verified.customer.id,
      customerToken,
      deliveryAddress: parsed.data.deliveryAddress,
      notes: parsed.data.notes,
      clientRequestId: parsed.data.clientRequestId,
      items: parsed.data.items,
    });
    return NextResponse.json(
      { ok: true, duplicate, id: order.id, orderNumber: order.orderNumber, customerName: verified.customer.name, customerPhone: verified.customer.phone },
      { status: duplicate ? 200 : 201 }
    );
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/remote/orders" });
  }
}
