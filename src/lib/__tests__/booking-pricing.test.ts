import { describe, expect, it } from "vitest";
import { quoteEarlyFinishDiscount } from "@/lib/booking-pricing";

describe("quoteEarlyFinishDiscount", () => {
  it("matches the 1 hour / 100 used for 30 min -> 25% discount, pay 75", () => {
    const quote = quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 30 });
    expect(quote).toEqual({
      durationMinutes: 60,
      usedMinutes: 30,
      remainingMinutes: 30,
      totalAmount: 100,
      unusedAmount: 50,
      discountAmount: 25,
      payableAmount: 75,
      discountPercent: 25,
    });
  });

  it("gives 50% discount when cancelled immediately after starting (0 min used)", () => {
    const quote = quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 0 });
    expect(quote?.discountAmount).toBe(50);
    expect(quote?.payableAmount).toBe(50);
    expect(quote?.discountPercent).toBe(50);
  });

  it("rounds money to 2 decimals", () => {
    const quote = quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 20 });
    // 40 min unused -> 66.67 unused -> 33.33 discount -> 66.67 payable -> 33.33%
    expect(quote?.unusedAmount).toBe(66.67);
    expect(quote?.discountAmount).toBe(33.33);
    expect(quote?.payableAmount).toBe(66.67);
    expect(quote?.discountPercent).toBe(33.33);
  });

  it("returns null when the booking already finished or is unpaid", () => {
    expect(quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 60 })).toBeNull();
    expect(quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 60, usedMinutes: 75 })).toBeNull();
    expect(quoteEarlyFinishDiscount({ totalAmount: 0, durationMinutes: 60, usedMinutes: 30 })).toBeNull();
    expect(quoteEarlyFinishDiscount({ totalAmount: null, durationMinutes: 60, usedMinutes: 30 })).toBeNull();
    expect(quoteEarlyFinishDiscount({ totalAmount: 100, durationMinutes: 0, usedMinutes: 0 })).toBeNull();
  });
});
