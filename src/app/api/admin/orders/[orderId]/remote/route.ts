import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { businessDateOf } from "@/lib/business-date";
import { z } from "zod";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ACCEPT") }),
  z.object({ action: z.literal("REJECT") }),
  z.object({ action: z.literal("COMPLETE"), paymentMethod: z.enum(["CASH", "CARD", "ONLINE", "OTHER"]).default("CASH") }),
]);

/** Process a remote (customer-QR) order through acceptance, rejection or paid completion. */
export async function PATCH(req: Request, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const session = await auth();
    const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
    if (!restaurantId) return apiError("Unauthorized", 401);
    const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/orders/[orderId]/remote");
    if (denied) return denied;

    const { orderId } = await params;
    const parsed = await readJson(req, schema);
    if (!parsed.ok) return parsed.response;

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Order" WHERE "id" = ${orderId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
      if (!locked[0]) return "not_found" as const;
      const order = await tx.order.findFirst({
        where: { id: orderId, restaurantId },
        include: { orderItems: true },
      });
      if (!order || order.source !== "REMOTE_CUSTOMER" || order.tableSessionId) return "not_found" as const;

      if (parsed.data.action === "REJECT") {
        await tx.orderItem.updateMany({ where: { orderId, status: { not: "CANCELLED" } }, data: { status: "CANCELLED" } });
        await tx.order.update({ where: { id: orderId }, data: { status: "REJECTED", statusChangedAt: new Date() } });
        return "rejected" as const;
      }

      if (parsed.data.action === "ACCEPT") {
        await tx.order.update({ where: { id: orderId }, data: { status: "ACCEPTED", statusChangedAt: new Date() } });
        await tx.orderItem.updateMany({ where: { orderId, status: "NEW" }, data: { status: "PREPARING" } });
        return "accepted" as const;
      }

      // COMPLETE: every item is served, the order closes, and a Payment row
      // records the collected order total (including tax/service charge) in the
      // revenue ledger. Remote orders have no table session to close.
      const alreadyPaid = await tx.payment.findUnique({ where: { orderId } });
      if (alreadyPaid) return "already_paid" as const;
      await tx.orderItem.updateMany({ where: { orderId, status: { not: "CANCELLED" } }, data: { status: "SERVED" } });
      const paidAt = new Date();
      await tx.order.update({
        where: { id: orderId },
        data: { status: "COMPLETED", statusChangedAt: paidAt },
      });
      await tx.payment.create({
        data: {
          restaurantId,
          orderId,
          type: "ORDER",
          amount: order.total.toFixed(2),
          method: parsed.data.paymentMethod,
          paidAt,
          businessDate: businessDateOf(paidAt),
          note: `Customer QR order #${order.orderNumber}`,
        },
      });
      return "completed" as const;
    });

    if (result === "not_found") return apiError("Remote order not found", 404);
    return NextResponse.json({ ok: true, status: result });
  } catch (error) {
    return handleRouteError(error, { route: "PATCH /api/admin/orders/[orderId]/remote" });
  }
}
