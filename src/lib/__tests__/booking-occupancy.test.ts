import { describe, expect, it } from "vitest";
import {
  checkRangeCapacity,
  computeSlotOccupancy,
  occupancyUnit,
  slotCandidates,
  venuesNeededForGuests,
} from "@/lib/booking-occupancy";
import { quoteEarlyFinishDiscount } from "@/lib/booking-pricing";
import { bookingCompletionError, bookingWindowError } from "@/lib/booking-time";

const baseService = {
  type: "POOL",
  capacity: 4,
  venueCount: 3,
  slotDurationMinutes: 60,
  openingMinutes: 600,
  closingMinutes: 1200,
  isBookable: true,
};

const beforeDay = new Date("2020-01-01T00:00:00Z");

describe("business-aware slot occupancy", () => {
  it("shows per-slot booked venues and remaining venues", () => {
    const result = computeSlotOccupancy({
      service: baseService,
      bookingDate: "2026-12-27",
      now: beforeDay,
      bookings: [
        { bookingDate: "2026-12-27", startMinutes: 600, durationMinutes: 60, guests: 4 },
        { bookingDate: "2026-12-27", startMinutes: 600, durationMinutes: 60, guests: 2 },
      ],
    });
    expect(result.slots).toHaveLength(10);
    expect(result.slots[0]).toMatchObject({
      startLabel: "10:00",
      endLabel: "11:00",
      bookedVenues: 2,
      venueCount: 3,
      remainingVenues: 1,
      bookedGuests: 6,
      maxGuests: 12,
      isFull: false,
    });
    expect(result.summary).toMatchObject({ totalSlots: 10, freeSlots: 10, fullSlots: 0 });
  });

  it("marks a slot FULL once all venues are occupied", () => {
    const result = computeSlotOccupancy({
      service: baseService,
      bookingDate: "2026-12-27",
      now: beforeDay,
      bookings: [
        { bookingDate: "2026-12-27", startMinutes: 660, durationMinutes: 60, guests: 4 },
        { bookingDate: "2026-12-27", startMinutes: 660, durationMinutes: 60, guests: 3 },
        { bookingDate: "2026-12-27", startMinutes: 660, durationMinutes: 60, guests: 2 },
      ],
    });
    expect(result.slots[1]).toMatchObject({ bookedVenues: 3, remainingVenues: 0, isFull: true });
    expect(result.summary.fullSlots).toBe(1);
    expect(result.summary.freeSlots).toBe(9);
  });

  it("uses business-specific capacity nouns and ROOM full-day slots", () => {
    expect(occupancyUnit("GAME_PARLOUR", "TABLE_GAME").en).toBe("tables");
    expect(occupancyUnit("POOL_HOUSE", "POOL").en).toBe("pool slots");
    expect(occupancyUnit("FITNESS_CLUB", "OTHER").en).toBe("spots");
    expect(slotCandidates({ ...baseService, type: "ROOM" })).toHaveLength(1);
  });

  it("counts overlapping bookings from adjacent days", () => {
    const result = computeSlotOccupancy({
      service: baseService,
      bookingDate: "2026-12-27",
      now: beforeDay,
      bookings: [
        { bookingDate: "2026-12-26", startMinutes: 1380, durationMinutes: 720, guests: 4 },
      ],
    });
    // Overnight booking covers 10:00–11:00 on Dec 27 using one venue.
    expect(result.slots[0].bookedVenues).toBe(1);
    expect(result.slots[1].bookedVenues).toBe(0);
  });

  it("checks custom ranges with guest-based venue usage", () => {
    expect(venuesNeededForGuests(9, 4)).toBe(3);
    const check = checkRangeCapacity({
      service: baseService,
      bookingDate: "2026-12-27",
      startMinutes: 600,
      durationMinutes: 60,
      guests: 2,
      bookings: [
        { bookingDate: "2026-12-27", startMinutes: 600, durationMinutes: 60, guests: 4 },
        { bookingDate: "2026-12-27", startMinutes: 600, durationMinutes: 60, guests: 4 },
        { bookingDate: "2026-12-27", startMinutes: 600, durationMinutes: 60, guests: 4 },
      ],
    });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.error).toMatch(/3 of 3 pool slots booked, 0 left/);
  });

  it("counts multi-day reservations against slots on later days", () => {
    const result = computeSlotOccupancy({
      service: { ...baseService, type: "ROOM", venueCount: 1 },
      bookingDate: "2026-12-27",
      now: beforeDay,
      bookings: [
        { bookingDate: "2026-12-26", startMinutes: 14 * 60, durationMinutes: 48 * 60, guests: 1 },
      ],
    });
    expect(result.slots[0]).toMatchObject({ bookedVenues: 1, remainingVenues: 0, isFull: true });
  });

  it("rejects a range that overlaps an existing multi-day reservation", () => {
    const result = checkRangeCapacity({
      service: { ...baseService, type: "ROOM", venueCount: 1 },
      bookingDate: "2026-12-27",
      startMinutes: 14 * 60,
      durationMinutes: 24 * 60,
      guests: 1,
      bookings: [
        { bookingDate: "2026-12-26", startMinutes: 14 * 60, durationMinutes: 48 * 60, guests: 1 },
      ],
    });
    expect(result.ok).toBe(false);
  });
});

describe("booking time and completion guards", () => {
  const now = new Date("2026-12-29T15:47:00.000Z"); // 9:32 PM in Kathmandu

  it("rejects passed dates and times and accepts a future slot today", () => {
    expect(bookingWindowError({ bookingDate: "2026-12-29", startMinutes: 9 * 60, now })).toMatch(/already passed/);
    expect(bookingWindowError({ bookingDate: "2026-12-28", startMinutes: 23 * 60, now })).toMatch(/already passed/);
    expect(bookingWindowError({ bookingDate: "2026-12-30", startMinutes: 9 * 60, now })).toBeNull();
  });

  it("enforces the configured maximum booking window", () => {
    expect(bookingWindowError({ bookingDate: "2028-01-01", startMinutes: 600, now })).toMatch(/up to 365 days/);
  });

  it("blocks premature completion unless staff explicitly checks out an active booking", () => {
    const date = "2026-12-29";
    const startMinutes = 21 * 60;
    expect(bookingCompletionError({ bookingDate: date, startMinutes, durationMinutes: 120, now })).toMatch(/cannot be completed/);
    expect(bookingCompletionError({ bookingDate: date, startMinutes, durationMinutes: 120, now, earlyCheckout: true })).toBeNull();
    expect(bookingCompletionError({ bookingDate: date, startMinutes: 22 * 60, durationMinutes: 60, now, earlyCheckout: true })).toMatch(/after the booking has started/);
  });
});

describe("early-finish discount quote", () => {
  it("discounts half of the unused-time amount and reports the percentage", () => {
    const quote = quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 30 });
    expect(quote).toMatchObject({
      unusedAmount: 50,
      discountAmount: 25,
      payableAmount: 75,
      discountPercent: 25,
    });
  });
});
