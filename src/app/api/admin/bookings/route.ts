import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createBooking, getAdminBookings, getAwaitingPaymentBookings } from "@/lib/db";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { registerCustomerFromContact } from "@/lib/customer-identity";
import { apiError, handleRouteError, readJson } from "@/lib/api";

const adminCreateSchema = z.object({
  serviceId: z.string().min(1),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  durationMinutes: z.coerce.number().int().min(15).max(525600),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  endMinutes: z.coerce.number().int().min(0).max(1439).optional().nullable(),
  contactName: z.string().trim().min(1).max(80),
  contactPhone: z.string().trim().min(4).max(30),
  guests: z.coerce.number().int().min(1).max(500).default(1),
  note: z.string().trim().max(500).optional(),
  planId: z.string().optional().nullable(),
  selectedResourceId: z.string().optional().nullable(),
  seatNumbers: z.array(z.string().trim().min(1).max(20)).max(100).optional(),
  confirmImmediately: z.boolean().default(true),
});

async function getRestaurantId(): Promise<string | null> {
  const session = await auth();
  return (session?.user as { restaurantId?: string | null })?.restaurantId ?? null;
}

export async function GET(req: Request) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/bookings");
  if (featureDenied) return featureDenied;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status");
  if (status === "awaiting-payment") {
    const bookings = await getAwaitingPaymentBookings(restaurantId);
    return NextResponse.json(bookings);
  }
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    const bookings = await getAdminBookings(restaurantId, undefined, { from, to });
    return NextResponse.json(bookings);
  }
  const date = searchParams.get("date");
  const bookings = await getAdminBookings(
    restaurantId,
    date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined
  );
  return NextResponse.json(bookings);
}

export async function POST(req: Request) {
  try {
    const restaurantId = await getRestaurantId();
    if (!restaurantId) return apiError("Unauthorized", 401);
    const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/bookings");
    if (featureDenied) return featureDenied;

    const parsed = await readJson(req, adminCreateSchema);
    if (!parsed.ok) return parsed.response;

    const customer = await registerCustomerFromContact({
      restaurantId,
      name: parsed.data.contactName,
      phone: parsed.data.contactPhone,
    }).catch(() => null);

    const result = await createBooking({
      restaurantId,
      serviceId: parsed.data.serviceId,
      customerId: customer?.id ?? null,
      source: "ADMIN",
      initialStatus: parsed.data.confirmImmediately ? "ACCEPTED" : "PENDING",
      contactName: parsed.data.contactName,
      contactPhone: parsed.data.contactPhone,
      note: parsed.data.note,
      bookingDate: parsed.data.bookingDate,
      startMinutes: parsed.data.startMinutes,
      durationMinutes: parsed.data.durationMinutes,
      endDate: parsed.data.endDate,
      endMinutes: parsed.data.endMinutes,
      guests: parsed.data.guests,
      planId: parsed.data.planId,
      selectedResourceId: parsed.data.selectedResourceId,
      seatNumbers: parsed.data.seatNumbers,
    });

    if (!result.ok) return apiError(result.error, 409);

    const created = await prisma.booking.findFirst({
      where: { id: result.bookingId, restaurantId },
      include: {
        service: { select: { name: true, type: true, bookingModel: true } },
        customer: { select: { id: true, name: true, phone: true } },
        selectedResource: { select: { id: true, name: true } },
        payment: { select: { id: true, amount: true, method: true, paidAt: true } },
      },
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/admin/bookings" });
  }
}
