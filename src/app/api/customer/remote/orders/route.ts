import { NextResponse } from "next/server";
import { z } from "zod";
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { createRemoteOrder } from "@/lib/db";
import { verifyRemoteCustomer } from "@/lib/remote-customer";
import { getEffectiveAccess, canOrder, isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";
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

/** Order status and history for a verified registered customer. */
export async function GET(req: Request) {
  try {
    if (!(await rateLimitAsync(`remote-order-history:${clientIp(req)}`, 60, 60_000))) {
      return apiError("Too many requests. Try again in a minute.", 429);
    }
    const { searchParams } = new URL(req.url);
    const slug = searchParams.get("slug")?.trim() ?? "";
    const verificationToken = searchParams.get("verificationToken")?.trim() ?? "";
    if (!slug || verificationToken.length < 20) {
      return apiError("Customer verification is required.", 401);
    }
    const verified = await verifyRemoteCustomer(slug, verificationToken);
    if (!verified) return apiError("Customer verification is invalid or expired.", 401);

    const orders = await prisma.order.findMany({
      where: {
        restaurantId: verified.restaurantId,
        customerId: verified.customer.id,
        source: "REMOTE_CUSTOMER",
      },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        orderNumber: true,
        status: true,
        total: true,
        deliveryAddress: true,
        notes: true,
        createdAt: true,
        statusChangedAt: true,
        orderItems: {
          select: { menuItemName: true, variantName: true, quantity: true },
        },
      },
    });
    return NextResponse.json({
      orders: orders.map((order) => ({
        ...order,
        total: Number(order.total),
        createdAt: order.createdAt.toISOString(),
        statusChangedAt: order.statusChangedAt.toISOString(),
      })),
    });
  } catch (error) {
    return handleRouteError(error, { route: "GET /api/customer/remote/orders" });
  }
}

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
    if (!restaurant || !isRestaurantOperational(restaurant)) return apiError("Business is unavailable.", 403);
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
