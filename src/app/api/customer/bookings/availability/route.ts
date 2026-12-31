import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getBookableSlots } from "@/lib/db";
import { getEffectiveAccess, canBook, isRestaurantOperational, loadOperationalRestaurant } from "@/lib/plans";
import { apiError } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

export async function GET(req: Request) {
  // Availability is a DB-heavy public endpoint; throttle by source address.
  if (!(await rateLimitAsync(`booking-availability:${clientIp(req)}`, 120, 60_000))) {
    return apiError("Too many requests. Try again in a minute.", 429);
  }

  const { searchParams } = new URL(req.url);
  const token = searchParams.get("token");
  const slug = searchParams.get("slug");
  const serviceId = searchParams.get("serviceId");
  const date = searchParams.get("date");

  if ((!token && !slug) || !serviceId || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return apiError("Missing or invalid parameters", 400);
  }

  let restaurantId: string | null = null;
  if (slug) {
    const r = await prisma.restaurant.findFirst({
      where: { slug },
      select: { id: true },
    });
    restaurantId = r?.id ?? null;
  } else if (token) {
    const table = await prisma.table.findFirst({
      where: { qrToken: token, isActive: true },
      select: { restaurantId: true },
    });
    restaurantId = table?.restaurantId ?? null;
  }

  if (!restaurantId) {
    return NextResponse.json({ error: token ? "Table is unavailable" : "Restaurant is unavailable" }, { status: 404 });
  }

  const restaurant = await loadOperationalRestaurant(restaurantId);
  if (!restaurant || !isRestaurantOperational(restaurant)) {
    return NextResponse.json({ error: "Restaurant is unavailable" }, { status: 404 });
  }

  const access = await getEffectiveAccess(restaurant);
  if (!canBook(access, restaurant.bookingsEnabled)) {
    return NextResponse.json({ error: "Bookings are not available at this restaurant." }, { status: 403 });
  }

  const service = await prisma.bookableService.findFirst({
    where: { id: serviceId, restaurantId, isActive: true },
    select: { id: true, isBookable: true },
  });
  if (!service) return NextResponse.json({ error: "Service not found" }, { status: 404 });
  if (!service.isBookable) {
    return NextResponse.json({ slots: [], summary: null, readOnly: true });
  }

  const startMinutesParam = searchParams.get("startMinutes");
  const durationMinutesParam = searchParams.get("durationMinutes");
  const endDateParam = searchParams.get("endDate");
  const endMinutesParam = searchParams.get("endMinutes");
  const holdSessionKey = searchParams.get("holdSessionKey");

  const startMinutes = startMinutesParam != null && /^\d+$/.test(startMinutesParam)
    ? Number(startMinutesParam)
    : undefined;
  const durationMinutes = durationMinutesParam != null && /^\d+$/.test(durationMinutesParam)
    ? Number(durationMinutesParam)
    : undefined;
  const endDate = endDateParam && /^\d{4}-\d{2}-\d{2}$/.test(endDateParam)
    ? endDateParam
    : undefined;
  const endMinutes = endMinutesParam != null && /^\d+$/.test(endMinutesParam)
    ? Number(endMinutesParam)
    : undefined;

  const availability = await getBookableSlots(serviceId, restaurantId, date, {
    startMinutes,
    durationMinutes,
    endDate,
    endMinutes,
    excludeHoldSessionKey: holdSessionKey,
  });
  if (!availability) return NextResponse.json({ error: "Service not found" }, { status: 404 });
  return NextResponse.json(availability);
}
