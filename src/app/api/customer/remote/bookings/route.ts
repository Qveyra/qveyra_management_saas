import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyRemoteCustomer } from "@/lib/remote-customer";
import { prisma } from "@/lib/prisma";
import { createBooking, checkBookingTimeAvailable } from "@/lib/db";
import { getEffectiveAccess, canBook } from "@/lib/plans";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

const remoteBookingSchema = z.object({
  slug: z.string().trim().min(1).max(160),
  verificationToken: z.string().min(20).max(200),
  serviceId: z.string().min(1),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  durationMinutes: z.coerce.number().int().min(30).max(525600),
  guests: z.coerce.number().int().min(1).max(500).default(1),
  note: z.string().trim().max(500).optional(),
  planId: z.string().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`remote-booking:${clientIp(req)}`, 8, 60_000))) {
      return apiError("Too many booking attempts. Try again in a minute.", 429);
    }
    const parsed = await readJson(req, remoteBookingSchema);
    if (!parsed.ok) return parsed.response;
    const verified = await verifyRemoteCustomer(parsed.data.slug, parsed.data.verificationToken);
    if (!verified) return apiError("Customer verification is invalid or expired.", 401);

    const restaurant = await prisma.restaurant.findUnique({
      where: { id: verified.restaurantId },
      select: {
        plan: true,
        featureOverrides: true,
        limitOverrides: true,
        starNumber: true,
        bookingsEnabled: true,
        isActive: true,
      },
    });
    if (!restaurant?.isActive) return apiError("Business is unavailable.", 403);
    const access = await getEffectiveAccess(restaurant);
    if (!canBook(access, restaurant.bookingsEnabled)) return apiError("Remote bookings are not available.", 403);

    if (parsed.data.durationMinutes <= 1440) {
      const available = await checkBookingTimeAvailable({
        restaurantId: verified.restaurantId,
        serviceId: parsed.data.serviceId,
        bookingDate: parsed.data.bookingDate,
        startMinutes: parsed.data.startMinutes,
        durationMinutes: parsed.data.durationMinutes,
        guests: parsed.data.guests,
      });
      if (!available.ok) return apiError(available.error, 409);
    }

    const result = await createBooking({
      restaurantId: verified.restaurantId,
      serviceId: parsed.data.serviceId,
      customerId: verified.customer.id,
      source: "REMOTE_CUSTOMER",
      contactName: verified.customer.name,
      contactPhone: verified.customer.phone,
      note: parsed.data.note,
      bookingDate: parsed.data.bookingDate,
      startMinutes: parsed.data.startMinutes,
      durationMinutes: parsed.data.durationMinutes,
      guests: parsed.data.guests,
      planId: parsed.data.planId,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    if (!result.ok) return apiError(result.error, 409);
    return NextResponse.json({ ok: true, id: result.bookingId }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/remote/bookings" });
  }
}
