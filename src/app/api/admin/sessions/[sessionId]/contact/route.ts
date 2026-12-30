import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { handleRouteError } from "@/lib/api";
import { hasValidPhoneLength, normalizePhone, phonesMatch } from "@/lib/phone";
import { registerCustomerFromContact } from "@/lib/customer-identity";

const schema = z.object({
  customerName: z.string().trim().max(80).nullable().optional(),
  customerPhone: z.string().trim().max(30).nullable().optional(),
});

/**
 * Attach optional walk-in customer name/number to an open table session.
 *
 * The phone is optional, but when it matches a registered BusinessCustomer the
 * session's orders are attributed to that customer so order history, customer
 * history and the dashboard all show the real person instead of only a table
 * number. Orders placed before the phone was added are linked retroactively.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const session = await auth();
    const restaurantId = (session?.user as { restaurantId?: string | null } | undefined)?.restaurantId;
    if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/sessions/[sessionId]/contact");
    if (denied) return denied;

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid customer details" }, { status: 400 });

    const { sessionId } = await params;
    const existing = await prisma.tableSession.findFirst({
      where: { id: sessionId, restaurantId },
      select: { id: true, status: true },
    });
    if (!existing) return NextResponse.json({ error: "Session not found" }, { status: 404 });
    if (existing.status !== "ACTIVE") {
      return NextResponse.json({ error: "Customer details can only be changed on an open session." }, { status: 409 });
    }

    const name = parsed.data.customerName?.trim() || null;
    const phone = parsed.data.customerPhone?.trim() ? normalizePhone(parsed.data.customerPhone) : null;
    if (phone && !hasValidPhoneLength(phone)) {
      return NextResponse.json({ error: "Enter a valid mobile number." }, { status: 400 });
    }

    // Save an unregistered walk-in (name + number) so the customer list and
    // the registered-customer QR stay in sync with table sessions.
    const savedCustomer = await registerCustomerFromContact({
      restaurantId,
      name,
      phone,
    }).catch(() => null);

    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "TableSession" WHERE id = ${sessionId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
      const registered = savedCustomer ?? (phone
        ? (await tx.businessCustomer.findMany({
            where: { restaurantId, isActive: true },
            select: { id: true, phone: true, name: true },
            take: 5000,
          })).find((customer) => phonesMatch(phone, customer.phone))
        : undefined);

      // If the number is registered and the staff left the name blank, use the
      // registered name so the session is recognisable.
      const resolvedName = name ?? registered?.name ?? null;
      const updated = await tx.tableSession.update({
        where: { id: sessionId },
        data: { customerName: resolvedName, customerPhone: phone },
        select: { id: true, customerName: true, customerPhone: true },
      });

      await tx.order.updateMany({
        where: { tableSessionId: sessionId, restaurantId, status: { not: "REJECTED" } },
        data: { customerId: registered?.id ?? null },
      });
      return { ...updated, registered: Boolean(registered) };
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error, { route: "PATCH /api/admin/sessions/[sessionId]/contact" });
  }
}
