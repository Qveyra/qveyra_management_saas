import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createOrRefreshBookingHold, releaseBookingHold } from "@/lib/booking-holds";
import { canBook, getEffectiveAccess, isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

const holdSchema = z.object({
  slug: z.string().trim().min(1).optional(),
  token: z.string().trim().min(1).optional(),
  serviceId: z.string().min(1),
  sessionKey: z.string().trim().min(8).max(120),
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  durationMinutes: z.coerce.number().int().min(15).max(525600),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endMinutes: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  quantity: z.coerce.number().int().min(1).max(500).default(1),
  selectedResourceId: z.string().nullable().optional(),
  seatNumbers: z.array(z.string().trim().min(1).max(20)).max(100).optional(),
});

async function resolveOperationalBookingRestaurant(input: { slug?: string; token?: string }) {
  let restaurantId: string | null = null;
  if (input.token) {
    const table = await prisma.table.findFirst({
      where: { qrToken: input.token, isActive: true },
      select: { restaurantId: true },
    });
    restaurantId = table?.restaurantId ?? null;
  } else if (input.slug) {
    const r = await prisma.restaurant.findFirst({
      where: { slug: input.slug },
      select: { id: true },
    });
    restaurantId = r?.id ?? null;
  }
  if (!restaurantId) return null;
  const op = await loadOperationalRestaurant(restaurantId);
  if (!op || !isRestaurantOperational(op)) return null;
  const access = await getEffectiveAccess(op);
  if (!canBook(access, op.bookingsEnabled)) return null;
  return op;
}

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`booking-hold:${clientIp(req)}`, 40, 60_000))) {
      return apiError("Too many requests. Try again shortly.", 429);
    }
    const parsed = await readJson(req, holdSchema);
    if (!parsed.ok) return parsed.response;
    if (!parsed.data.slug && !parsed.data.token) {
      return apiError("Restaurant identifier is required.", 400);
    }

    const op = await resolveOperationalBookingRestaurant({
      slug: parsed.data.slug,
      token: parsed.data.token,
    });
    if (!op) return apiError("Bookings are unavailable for this business.", 403);

    const result = await createOrRefreshBookingHold({
      restaurantId: op.id,
      serviceId: parsed.data.serviceId,
      sessionKey: parsed.data.sessionKey,
      bookingDate: parsed.data.bookingDate,
      startMinutes: parsed.data.startMinutes,
      durationMinutes: parsed.data.durationMinutes,
      endDate: parsed.data.endDate,
      endMinutes: parsed.data.endMinutes,
      quantity: parsed.data.quantity,
      selectedResourceId: parsed.data.selectedResourceId,
      seatNumbers: parsed.data.seatNumbers,
    });

    if (!result.ok) return apiError(result.error, 409);
    return NextResponse.json({
      ok: true,
      holdId: result.holdId,
      expiresAt: result.expiresAt.toISOString(),
    });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/bookings/hold" });
  }
}

export async function DELETE(req: Request) {
  try {
    if (!(await rateLimitAsync(`booking-hold-release:${clientIp(req)}`, 60, 60_000))) {
      return apiError("Too many requests. Try again shortly.", 429);
    }
    const params = new URL(req.url).searchParams;
    const sessionKey = params.get("sessionKey")?.trim() ?? "";
    const slug = params.get("slug")?.trim() || undefined;
    const token = params.get("token")?.trim() || undefined;
    if (!sessionKey || (!slug && !token)) {
      return apiError("sessionKey and a restaurant identifier are required.", 400);
    }
    const op = await resolveOperationalBookingRestaurant({ slug, token });
    if (!op) return apiError("Bookings are unavailable for this business.", 403);

    await releaseBookingHold(sessionKey, op.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error, { route: "DELETE /api/customer/bookings/hold" });
  }
}
