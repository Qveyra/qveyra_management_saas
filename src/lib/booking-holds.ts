import { prisma } from "@/lib/prisma";
import { checkRangeCapacity, dateToUtcMinutes } from "@/lib/booking-occupancy";
import { bookingWindowError, minutesToLabel } from "@/lib/booking-time";
import { ACTIVE_BOOKING_STATUSES } from "@/lib/db";

export const BOOKING_HOLD_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface CreateBookingHoldInput {
  restaurantId: string;
  serviceId: string;
  sessionKey: string;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  endDate?: string | null;
  endMinutes?: number | null;
  quantity?: number;
  selectedResourceId?: string | null;
  seatNumbers?: string[];
}

/**
 * Reserve a temporary, concurrency-safe hold on a service slot, resource, or
 * seats while a guest completes their booking form.
 */
export async function createOrRefreshBookingHold(
  input: CreateBookingHoldInput
): Promise<{ ok: true; holdId: string; expiresAt: Date } | { ok: false; error: string }> {
  const service = await prisma.bookableService.findFirst({
    where: { id: input.serviceId, restaurantId: input.restaurantId, isActive: true },
    include: {
      resources: { where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
    },
  });
  if (!service) return { ok: false, error: "Service not found or unavailable." };
  if (!service.isBookable) {
    return { ok: false, error: "This service is information-only and cannot be booked online." };
  }

  const windowError = bookingWindowError({
    bookingDate: input.bookingDate,
    startMinutes: input.startMinutes,
    minimumAdvanceMinutes: service.minimumAdvanceMinutes + service.bookingCutoffMinutes,
    maximumAdvanceDays: service.maximumAdvanceDays,
  });
  if (windowError) return { ok: false, error: windowError };

  // An explicit end date/time is authoritative; derive the stored duration from
  // it so multi-day holds match the exact requested range instead of ignoring
  // `endDate` / `endMinutes`.
  let durationMinutes = input.durationMinutes;
  const endDate = input.endDate ?? null;
  let endMinutes = input.endMinutes ?? null;
  if (endDate) {
    const startMs = dateToUtcMinutes(input.bookingDate, input.startMinutes);
    const resolvedEndMinutes = endMinutes ?? input.startMinutes;
    const endMs = dateToUtcMinutes(endDate, resolvedEndMinutes);
    if (endMs <= startMs) return { ok: false, error: "End date/time must be after the start." };
    durationMinutes = Math.round((endMs - startMs) / 60_000);
    endMinutes = resolvedEndMinutes;
  }

  if (
    durationMinutes < 1440 &&
    !endDate &&
    (input.startMinutes < service.openingMinutes ||
      input.startMinutes + durationMinutes > service.closingMinutes)
  ) {
    return {
      ok: false,
      error: `Choose a time within available hours (${minutesToLabel(service.openingMinutes)}–${minutesToLabel(service.closingMinutes)}).`,
    };
  }

  const quantity = Math.max(1, Math.floor(input.quantity ?? 1));
  const seatNumbers = Array.from(new Set((input.seatNumbers ?? []).map((s) => s.trim()).filter(Boolean)));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + BOOKING_HOLD_TTL_MS);

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking:${input.serviceId}`}))`;

    await tx.bookingHold.deleteMany({
      where: { serviceId: input.serviceId, expiresAt: { lte: now } },
    });

    const [existingBookings, activeHolds] = await Promise.all([
      tx.booking.findMany({
        where: {
          serviceId: input.serviceId,
          status: { in: ACTIVE_BOOKING_STATUSES },
          bookingDate: { lte: endDate ?? input.bookingDate },
        },
        select: {
          id: true,
          bookingDate: true,
          startMinutes: true,
          durationMinutes: true,
          endDate: true,
          endMinutes: true,
          guests: true,
          selectedResourceId: true,
          seatNumbers: true,
        },
      }),
      tx.bookingHold.findMany({
        where: {
          serviceId: input.serviceId,
          expiresAt: { gt: now },
          sessionKey: { not: input.sessionKey },
        },
        select: {
          bookingDate: true,
          startMinutes: true,
          durationMinutes: true,
          quantity: true,
          selectedResourceId: true,
          seatNumbers: true,
        },
      }),
    ]);

    const combined = [
      ...existingBookings,
      ...activeHolds.map((h) => ({
        bookingDate: h.bookingDate,
        startMinutes: h.startMinutes,
        durationMinutes: h.durationMinutes,
        guests: h.quantity,
        selectedResourceId: h.selectedResourceId,
        seatNumbers: h.seatNumbers,
      })),
    ];

    const check = checkRangeCapacity({
      service,
      bookings: combined,
      bookingDate: input.bookingDate,
      startMinutes: input.startMinutes,
      durationMinutes,
      endDate,
      endMinutes,
      guests: quantity,
      selectedResourceId: input.selectedResourceId,
      seatNumbers,
    });
    if (!check.ok) return { ok: false as const, error: check.error };

    const hold = await tx.bookingHold.upsert({
      where: { sessionKey: input.sessionKey },
      update: {
        restaurantId: input.restaurantId,
        serviceId: input.serviceId,
        bookingDate: input.bookingDate,
        startMinutes: input.startMinutes,
        durationMinutes,
        quantity,
        selectedResourceId: input.selectedResourceId ?? null,
        seatNumbers,
        expiresAt,
      },
      create: {
        restaurantId: input.restaurantId,
        serviceId: input.serviceId,
        sessionKey: input.sessionKey,
        bookingDate: input.bookingDate,
        startMinutes: input.startMinutes,
        durationMinutes,
        quantity,
        selectedResourceId: input.selectedResourceId ?? null,
        seatNumbers,
        expiresAt,
      },
      select: { id: true, expiresAt: true },
    });

    return { ok: true as const, holdId: hold.id, expiresAt: hold.expiresAt };
  });
}

export async function releaseBookingHold(sessionKey: string, restaurantId?: string): Promise<void> {
  if (!sessionKey) return;
  await prisma.bookingHold.deleteMany({
    where: {
      sessionKey,
      ...(restaurantId ? { restaurantId } : {}),
    },
  });
}
