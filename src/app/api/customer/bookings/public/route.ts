import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createBooking, checkBookingTimeAvailable, getCustomerBookings } from "@/lib/db";
import { getEffectiveAccess, canBook, isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";
import { newRequestId } from "@/lib/logger";

const createSchema = z.object({
  slug: z.string().min(1),
  serviceId: z.string().min(1),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  durationMinutes: z.coerce.number().int().min(30).max(525600),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  endMinutes: z.coerce.number().int().min(0).max(1439).optional().nullable(),
  contactName: z.string().trim().min(1).max(80),
  contactPhone: z.string().trim().min(4).max(30),
  guests: z.coerce.number().int().min(1).max(500).default(1),
  note: z.string().trim().max(500).optional(),
  planId: z.string().optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  selectedResourceId: z.string().optional().nullable(),
  seatNumbers: z.array(z.string().trim().min(1).max(20)).max(100).optional(),
  holdSessionKey: z.string().trim().max(120).optional().nullable(),
});

export async function POST(req: Request) {
  const requestId = newRequestId();
  try {
    if (!(await rateLimitAsync(`booking:${clientIp(req)}`, 6, 60_000))) {
      return apiError("Too many booking attempts. Try again in a minute.", 429, { requestId });
    }

    const parsed = await readJson(req, createSchema);
    if (!parsed.ok) return parsed.response;

    const {
      slug,
      serviceId,
      bookingDate,
      startMinutes,
      durationMinutes,
      endDate,
      endMinutes,
      contactName,
      contactPhone,
      guests,
      note,
      planId,
      idempotencyKey,
      selectedResourceId,
      seatNumbers,
      holdSessionKey,
    } = parsed.data;

    const ref = await prisma.restaurant.findFirst({
      where: { slug },
      select: { id: true },
    });
    if (!ref) return apiError("Restaurant is unavailable", 404, { requestId });

    const restaurant = await loadOperationalRestaurant(ref.id);
    if (!restaurant || !isRestaurantOperational(restaurant)) {
      return apiError("Restaurant is unavailable", 404, { requestId });
    }

    const access = await getEffectiveAccess(restaurant);
    if (!canBook(access, restaurant.bookingsEnabled)) {
      return apiError("Bookings are not available at this restaurant.", 403, { requestId });
    }

    const service = await prisma.bookableService.findFirst({
      where: { id: serviceId, restaurantId: restaurant.id, isActive: true },
      select: { id: true },
    });
    if (!service) return apiError("Service not found", 404, { requestId });

    if (durationMinutes <= 1440 || endDate) {
      const timeCheck = await checkBookingTimeAvailable({
        restaurantId: restaurant.id,
        serviceId,
        bookingDate,
        startMinutes,
        durationMinutes,
        endDate,
        endMinutes,
        guests,
        selectedResourceId,
        seatNumbers,
        holdSessionKey,
      });
      if (!timeCheck.ok) {
        return apiError(timeCheck.error, 409, { requestId });
      }
    }

    const result = await createBooking({
      restaurantId: restaurant.id,
      serviceId,
      tableSessionId: null,
      contactName,
      contactPhone,
      note,
      bookingDate,
      startMinutes,
      durationMinutes,
      endDate,
      endMinutes,
      guests,
      planId,
      idempotencyKey,
      selectedResourceId,
      seatNumbers,
      holdSessionKey,
    });
    if (!result.ok) return apiError(result.error, 409, { requestId });
    return NextResponse.json({ id: result.bookingId }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/bookings/public", requestId });
  }
}

export async function GET(req: Request) {
  const requestId = newRequestId();
  try {
    if (!(await rateLimitAsync(`booking-lookup:${clientIp(req)}`, 20, 60_000))) {
      return apiError("Too many lookups. Try again in a minute.", 429, { requestId });
    }

    const { searchParams } = new URL(req.url);
    const slug = searchParams.get("slug");
    const phone = searchParams.get("phone");
    if (!slug || !phone) return apiError("Missing parameters", 400, { requestId });

    const ref = await prisma.restaurant.findFirst({
      where: { slug },
      select: { id: true },
    });
    if (!ref) return apiError("Restaurant is unavailable", 404, { requestId });

    const restaurant = await loadOperationalRestaurant(ref.id);
    if (!restaurant || !isRestaurantOperational(restaurant)) {
      return apiError("Restaurant is unavailable", 404, { requestId });
    }

    const bookings = await getCustomerBookings(restaurant.id, phone);
    return NextResponse.json(bookings);
  } catch (error) {
    return handleRouteError(error, { route: "GET /api/customer/bookings/public", requestId });
  }
}
