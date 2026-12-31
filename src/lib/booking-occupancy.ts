/**
 * Shared, business-aware slot occupancy rules.
 *
 * Every booking business configures the same core numbers on its service:
 *  - capacity: max guests per venue/room/station
 *  - venueCount: how many venues can run at the same time
 *  - slotDurationMinutes / openingMinutes / closingMinutes: slot grid
 *  - optional resources (`BookingResource`), seats (`seatsJson`), buffer (`bufferMinutes`),
 *    and multi-day ranges (`endDate`, `endMinutes`).
 *
 * A party larger than `capacity` uses multiple venues
 * (`ceil(guests / capacity)`), so a resort room, pool table, game table,
 * saloon chair or fitness station all follow the same safe capacity rule.
 * Booking intervals are compared in full, including multi-day reservations.
 */

import { minutesToLabel, RESTAURANT_TIMEZONE_OFFSET_MS } from "@/lib/booking-time";

export interface OccupancyResource {
  id: string;
  name: string;
  capacity: number;
  isActive?: boolean;
}

export interface OccupancyServiceConfig {
  type: string;
  bookingModel?: string | null;
  capacity: number;
  venueCount: number;
  minQuantity?: number | null;
  maxQuantity?: number | null;
  bufferMinutes?: number | null;
  allowSeatSelection?: boolean | null;
  seatsJson?: unknown;
  slotDurationMinutes: number;
  openingMinutes: number;
  closingMinutes: number;
  isBookable: boolean;
  resources?: OccupancyResource[];
}

export interface OccupancyBooking {
  id?: string;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  endDate?: string | null;
  endMinutes?: number | null;
  guests: number;
  selectedResourceId?: string | null;
  seatNumbers?: string[] | null;
}

export interface SlotOccupancy {
  startMinutes: number;
  endMinutes: number;
  startLabel: string;
  endLabel: string;
  bookedVenues: number;
  venueCount: number;
  remainingVenues: number;
  bookedGuests: number;
  maxGuests: number;
  busyResourceIds: string[];
  takenSeats: string[];
  isFull: boolean;
  isPast: boolean;
}

export interface OccupancySummary {
  totalSlots: number;
  fullSlots: number;
  freeSlots: number;
  venueCount: number;
  capacity: number;
  maxGuests: number;
  bookedGuests: number;
  unitEn: string;
  unitNep: string;
  ruleEn: string;
  ruleNep: string;
}

export function dateToUtcMinutes(bookingDate: string, minutes: number): number {
  const [year, month, day] = bookingDate.split("-").map(Number);
  return Date.UTC(year, month - 1, day) + minutes * 60_000;
}

/** Resolve active seat labels configured on a service. */
export function parseSeatList(seatsJson: unknown): string[] {
  if (!Array.isArray(seatsJson)) return [];
  return seatsJson
    .filter((item): item is string => typeof item === "string")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Compute start and end epoch ms for a booking or hold, including buffer. */
export function bookingIntervalMs(
  booking: Pick<OccupancyBooking, "bookingDate" | "startMinutes" | "durationMinutes" | "endDate" | "endMinutes">,
  bufferMinutes = 0
): { start: number; end: number; bufferedEnd: number } {
  const start = dateToUtcMinutes(booking.bookingDate, booking.startMinutes);
  const rawEnd =
    booking.endDate && booking.endMinutes != null
      ? dateToUtcMinutes(booking.endDate, booking.endMinutes)
      : start + booking.durationMinutes * 60_000;
  const end = Math.max(start + 60_000, rawEnd);
  const bufferMs = Math.max(0, Math.floor(bufferMinutes || 0)) * 60_000;
  return { start, end, bufferedEnd: end + bufferMs };
}

export function effectiveVenueCount(service: Pick<OccupancyServiceConfig, "venueCount" | "resources">): number {
  const activeResources = (service.resources ?? []).filter((r) => r.isActive !== false);
  if (activeResources.length > 0) return activeResources.length;
  return Math.max(1, Math.floor(service.venueCount || 1));
}

export function venuesNeededForGuests(guests: number, capacity: number): number {
  const g = Math.max(1, Math.floor(Number(guests) || 1));
  const c = Math.max(1, Math.floor(Number(capacity) || 1));
  return Math.max(1, Math.ceil(g / c));
}

/** Human-readable capacity noun tailored to the business/service type. */
export function occupancyUnit(
  accountType?: string | null,
  serviceType?: string | null
): { en: string; nep: string } {
  if (serviceType === "ROOM") return { en: "rooms", nep: "कोठाहरू" };
  switch (accountType) {
    case "POOL_HOUSE":
      return { en: "pool slots", nep: "पौंडी स्लटहरू" };
    case "GAME_PARLOUR":
      return { en: "tables", nep: "टेबलहरू" };
    case "BEAUTY_STUDIO":
      return { en: "stations", nep: "सेवा स्टेशनहरू" };
    case "FITNESS_CLUB":
      return { en: "spots", nep: "स्थानहरू" };
    case "RESORT":
      return { en: "venues", nep: "स्थानहरू" };
    case "RESTAURANT":
      return { en: "tables", nep: "टेबलहरू" };
    default:
      return serviceType === "POOL"
        ? { en: "pool slots", nep: "पौंडी स्लटहरू" }
        : serviceType === "TABLE_GAME"
        ? { en: "tables", nep: "टेबलहरू" }
        : { en: "slots", nep: "स्लटहरू" };
  }
}

export function occupancyRuleText(
  service: OccupancyServiceConfig,
  accountType?: string | null
): { en: string; nep: string } {
  const unit = occupancyUnit(accountType, service.type);
  const venueCount = effectiveVenueCount(service);
  const capacity = Math.max(1, Math.floor(service.capacity || 1));
  return {
    en: `Up to ${capacity} ${capacity === 1 ? "guest" : "guests"} per ${unit.en.replace(/s$/, "")}; ${venueCount} ${unit.en} available at a time. Larger groups use more than one.`,
    nep: `प्रति स्थान धेरैमा ${capacity} जना; एकै समयमा ${venueCount} ${unit.nep} उपलब्ध। ठूलो समूहले एकभन्दा बढी स्थान प्रयोग गर्छ।`,
  };
}

/** Preset slot candidates for a service on a calendar day. */
export function slotCandidates(
  service: Pick<
    OccupancyServiceConfig,
    "type" | "slotDurationMinutes" | "openingMinutes" | "closingMinutes"
  >
): { start: number; end: number }[] {
  const duration = Math.max(30, Math.floor(service.slotDurationMinutes || 60));
  if (service.type === "ROOM") {
    return [{ start: service.openingMinutes, end: service.openingMinutes + duration }];
  }
  const out: { start: number; end: number }[] = [];
  for (let s = service.openingMinutes; s + duration <= service.closingMinutes; s += duration) {
    out.push({ start: s, end: s + duration });
  }
  return out;
}

/**
 * Build every preset slot with its exact occupancy for a day.
 * `now` is injectable for deterministic tests.
 */
export function computeSlotOccupancy(input: {
  service: OccupancyServiceConfig;
  bookings: OccupancyBooking[];
  bookingDate: string;
  accountType?: string | null;
  now?: Date;
}): { slots: SlotOccupancy[]; summary: OccupancySummary } {
  const { service, bookings, bookingDate, accountType = null } = input;
  const now = input.now ?? new Date();
  const unit = occupancyUnit(accountType, service.type);
  const rule = occupancyRuleText(service, accountType);
  const venueCount = effectiveVenueCount(service);
  const capacity = Math.max(1, Math.floor(service.capacity || 1));
  const bufferMinutes = Math.max(0, Math.floor(service.bufferMinutes ?? 0));
  const maxGuests = venueCount * capacity;
  const dayStartMs = dateToUtcMinutes(bookingDate, 0);
  const dayEndMs = dateToUtcMinutes(bookingDate, 1440);
  // Current time expressed as UTC minutes on the restaurant's calendar day.
  const nowUtcMs = now.getTime() + RESTAURANT_TIMEZONE_OFFSET_MS;

  const occupying = bookings.map((b) => {
    const interval = bookingIntervalMs(b, bufferMinutes);
    return {
      start: interval.start,
      end: interval.bufferedEnd,
      venues: venuesNeededForGuests(b.guests, capacity),
      guests: Math.max(1, Math.floor(b.guests || 1)),
      selectedResourceId: b.selectedResourceId ?? null,
      seatNumbers: Array.isArray(b.seatNumbers) ? b.seatNumbers : [],
    };
  });

  const slots: SlotOccupancy[] = service.isBookable
    ? slotCandidates(service).map(({ start, end }) => {
        const cs = dateToUtcMinutes(bookingDate, start);
        const ce = dateToUtcMinutes(bookingDate, end) + bufferMinutes * 60_000;
        const overlaps = occupying.filter((o) => o.start < ce && o.end > cs);
        const bookedVenues = overlaps.reduce((sum, o) => sum + o.venues, 0);
        const bookedGuests = overlaps.reduce((sum, o) => sum + o.guests, 0);
        const remainingVenues = Math.max(0, venueCount - bookedVenues);
        const busyResourceIds = Array.from(
          new Set(overlaps.map((o) => o.selectedResourceId).filter((id): id is string => Boolean(id)))
        );
        const takenSeats = Array.from(
          new Set(overlaps.flatMap((o) => o.seatNumbers).filter(Boolean))
        );
        return {
          startMinutes: start,
          endMinutes: end,
          startLabel: minutesToLabel(start),
          endLabel: minutesToLabel(end),
          bookedVenues,
          venueCount,
          remainingVenues,
          bookedGuests,
          maxGuests,
          busyResourceIds,
          takenSeats,
          isFull: bookedVenues >= venueCount,
          isPast: cs < nowUtcMs && ce > dayStartMs && cs < dayEndMs,
        };
      })
    : [];

  const fullSlots = slots.filter((s) => s.isFull || s.isPast).length;
  const bookedGuests = Math.min(
    maxGuests,
    occupying.reduce((sum, o) => sum + o.guests, 0)
  );

  return {
    slots,
    summary: {
      totalSlots: slots.length,
      fullSlots,
      freeSlots: slots.length - fullSlots,
      venueCount,
      capacity,
      maxGuests,
      bookedGuests,
      unitEn: unit.en,
      unitNep: unit.nep,
      ruleEn: rule.en,
      ruleNep: rule.nep,
    },
  };
}

/** Return busy resources and taken seats for an arbitrary date/time interval. */
export function computeRangeConflicts(input: {
  service: OccupancyServiceConfig;
  bookings: OccupancyBooking[];
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  endDate?: string | null;
  endMinutes?: number | null;
}): { busyResourceIds: string[]; takenSeats: string[] } {
  const bufferMinutes = Math.max(0, Math.floor(input.service.bufferMinutes ?? 0));
  const candidate = bookingIntervalMs(
    {
      bookingDate: input.bookingDate,
      startMinutes: input.startMinutes,
      durationMinutes: input.durationMinutes,
      endDate: input.endDate,
      endMinutes: input.endMinutes,
    },
    bufferMinutes
  );

  const busyResourceIds = new Set<string>();
  const takenSeats = new Set<string>();

  for (const b of input.bookings) {
    const existing = bookingIntervalMs(b, bufferMinutes);
    if (existing.start < candidate.bufferedEnd && existing.bufferedEnd > candidate.start) {
      if (b.selectedResourceId) busyResourceIds.add(b.selectedResourceId);
      for (const seat of b.seatNumbers ?? []) {
        if (seat) takenSeats.add(seat);
      }
    }
  }

  return {
    busyResourceIds: Array.from(busyResourceIds),
    takenSeats: Array.from(takenSeats),
  };
}

/** Result of checking a custom time range against remaining venue capacity, resources & seats. */
export function checkRangeCapacity(input: {
  service: OccupancyServiceConfig;
  bookings: OccupancyBooking[];
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  endDate?: string | null;
  endMinutes?: number | null;
  guests: number;
  selectedResourceId?: string | null;
  seatNumbers?: string[];
  excludeBookingId?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const {
    service,
    bookings,
    bookingDate,
    startMinutes,
    durationMinutes,
    endDate,
    endMinutes,
    guests,
    selectedResourceId,
    seatNumbers = [],
    excludeBookingId,
  } = input;

  const minQ = Math.max(1, Math.floor(service.minQuantity ?? 1));
  const maxQ = Math.max(minQ, Math.floor(service.maxQuantity ?? 500));
  if (guests < minQ || guests > maxQ) {
    return {
      ok: false,
      error: `Guest or ticket count must be between ${minQ} and ${maxQ}.`,
    };
  }

  const activeResources = (service.resources ?? []).filter((r) => r.isActive !== false);
  if (selectedResourceId) {
    const resource = activeResources.find((r) => r.id === selectedResourceId);
    if (!resource) {
      return { ok: false, error: "Selected resource or staff member is not available." };
    }
    if (guests > resource.capacity) {
      return {
        ok: false,
        error: `${resource.name} supports up to ${resource.capacity} guests.`,
      };
    }
  }

  const configuredSeats = parseSeatList(service.seatsJson);
  const requestedSeats = Array.from(new Set(seatNumbers.map((s) => s.trim()).filter(Boolean)));
  if (service.allowSeatSelection && requestedSeats.length > 0 && configuredSeats.length > 0) {
    const allowedSeatSet = new Set(configuredSeats);
    const invalidSeat = requestedSeats.find((s) => !allowedSeatSet.has(s));
    if (invalidSeat) {
      return { ok: false, error: `Seat "${invalidSeat}" is not valid for this service.` };
    }
  }

  const venueCount = effectiveVenueCount(service);
  const capacity = Math.max(1, Math.floor(service.capacity || 1));
  const needed = selectedResourceId ? 1 : venuesNeededForGuests(guests, capacity);
  if (needed > venueCount) {
    return {
      ok: false,
      error: `This party needs ${needed} ${occupancyUnit(null, service.type).en} at once, but only ${venueCount} are available.`,
    };
  }

  const bufferMinutes = Math.max(0, Math.floor(service.bufferMinutes ?? 0));
  const candidate = bookingIntervalMs(
    { bookingDate, startMinutes, durationMinutes, endDate, endMinutes },
    bufferMinutes
  );

  const overlaps = bookings
    .filter((b) => !excludeBookingId || b.id !== excludeBookingId)
    .map((b) => {
      const interval = bookingIntervalMs(b, bufferMinutes);
      return {
        start: interval.start,
        end: interval.bufferedEnd,
        venues: b.selectedResourceId ? 1 : venuesNeededForGuests(b.guests, capacity),
        selectedResourceId: b.selectedResourceId ?? null,
        seatNumbers: b.seatNumbers ?? [],
      };
    })
    .filter((o) => o.start < candidate.bufferedEnd && o.end > candidate.start);

  if (selectedResourceId) {
    const resourceTaken = overlaps.some((o) => o.selectedResourceId === selectedResourceId);
    if (resourceTaken) {
      const resName = activeResources.find((r) => r.id === selectedResourceId)?.name ?? "This resource";
      return {
        ok: false,
        error: `${resName} is already booked for that time. Please pick another option or time.`,
      };
    }
  }

  if (requestedSeats.length > 0) {
    const takenSeats = new Set(overlaps.flatMap((o) => o.seatNumbers));
    const conflictSeat = requestedSeats.find((s) => takenSeats.has(s));
    if (conflictSeat) {
      return {
        ok: false,
        error: `Seat ${conflictSeat} is already reserved for that time. Please choose another seat.`,
      };
    }
  }

  const bookedVenues = overlaps.reduce((sum, o) => sum + o.venues, 0);
  if (bookedVenues + needed > venueCount) {
    const remaining = Math.max(0, venueCount - bookedVenues);
    return {
      ok: false,
      error: `That time slot is already full (${bookedVenues} of ${venueCount} ${occupancyUnit(null, service.type).en} booked, ${remaining} left). Please choose another time.`,
    };
  }
  return { ok: true };
}
