/**
 * Shared, business-aware slot occupancy rules.
 *
 * Every booking business configures the same three numbers on its service:
 *  - capacity: max guests per venue/room/station
 *  - venueCount: how many venues can run at the same time
 *  - slotDurationMinutes / openingMinutes / closingMinutes: slot grid
 *
 * A party larger than `capacity` uses multiple venues
 * (`ceil(guests / capacity)`), so a resort room, pool table, game table,
 * saloon chair or fitness station all follow the same safe capacity rule.
 * Multi-day memberships (duration > 1440) are sold per plan and do not occupy
 * an hourly slot.
 */

import { minutesToLabel, RESTAURANT_TIMEZONE_OFFSET_MS } from "@/lib/booking-time";

export interface OccupancyServiceConfig {
  type: string;
  capacity: number;
  venueCount: number;
  slotDurationMinutes: number;
  openingMinutes: number;
  closingMinutes: number;
  isBookable: boolean;
}

export interface OccupancyBooking {
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests: number;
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
  const venueCount = Math.max(1, Math.floor(service.venueCount || 1));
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
  const venueCount = Math.max(1, Math.floor(service.venueCount || 1));
  const capacity = Math.max(1, Math.floor(service.capacity || 1));
  const maxGuests = venueCount * capacity;
  const dayStartMs = dateToUtcMinutes(bookingDate, 0);
  const dayEndMs = dateToUtcMinutes(bookingDate, 1440);
  // Current time expressed as UTC minutes on the restaurant's calendar day.
  const nowUtcMs = now.getTime() + RESTAURANT_TIMEZONE_OFFSET_MS;

  const occupying = bookings
    .filter((b) => b.durationMinutes <= 1440)
    .map((b) => ({
      start: dateToUtcMinutes(b.bookingDate, b.startMinutes),
      end: dateToUtcMinutes(b.bookingDate, b.startMinutes + b.durationMinutes),
      venues: venuesNeededForGuests(b.guests, capacity),
      guests: Math.max(1, Math.floor(b.guests || 1)),
    }));

  const slots: SlotOccupancy[] = service.isBookable
    ? slotCandidates(service).map(({ start, end }) => {
        const cs = dateToUtcMinutes(bookingDate, start);
        const ce = dateToUtcMinutes(bookingDate, end);
        const overlaps = occupying.filter((o) => o.start < ce && o.end > cs);
        const bookedVenues = overlaps.reduce((sum, o) => sum + o.venues, 0);
        const bookedGuests = overlaps.reduce((sum, o) => sum + o.guests, 0);
        const remainingVenues = Math.max(0, venueCount - bookedVenues);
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

/** Result of checking a custom time range against remaining venue capacity. */
export function checkRangeCapacity(input: {
  service: OccupancyServiceConfig;
  bookings: OccupancyBooking[];
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests: number;
}): { ok: true } | { ok: false; error: string } {
  const { service, bookings, bookingDate, startMinutes, durationMinutes, guests } = input;
  const venueCount = Math.max(1, Math.floor(service.venueCount || 1));
  const capacity = Math.max(1, Math.floor(service.capacity || 1));
  const needed = venuesNeededForGuests(guests, capacity);
  if (needed > venueCount) {
    return {
      ok: false,
      error: `This party needs ${needed} ${occupancyUnit(null, service.type).en} at once, but only ${venueCount} are available.`,
    };
  }
  const rangeStart = dateToUtcMinutes(bookingDate, startMinutes);
  const rangeEnd = rangeStart + durationMinutes * 60_000;
  const overlaps = bookings
    .filter((b) => b.durationMinutes <= 1440)
    .map((b) => ({
      start: dateToUtcMinutes(b.bookingDate, b.startMinutes),
      end: dateToUtcMinutes(b.bookingDate, b.startMinutes + b.durationMinutes),
      venues: venuesNeededForGuests(b.guests, capacity),
    }))
    .filter((o) => o.start < rangeEnd && o.end > rangeStart);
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
