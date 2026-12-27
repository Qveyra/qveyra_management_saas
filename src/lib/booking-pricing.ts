/**
 * Early booking finish pricing.
 *
 * A booking can end in three ways:
 *  - Cancelled/rejected: no revenue is recorded.
 *  - Completed at (or after) the scheduled end: the full amount is charged.
 *  - Ended early: the admin chooses between charging the full amount or giving
 *    an early-end discount. The discount is half of the unused-time amount:
 *
 *      unusedAmount = total * remainingMinutes / durationMinutes
 *      discount     = unusedAmount / 2
 *      payable      = total - discount
 *      discountPct  = discount / total * 100
 *
 *    Example: 60 min / Rs. 100, ended after 30 min -> remaining 30 min ->
 *    unusedAmount 50 -> discount 25 -> payable 75 -> 25% discount.
 */

export interface EarlyFinishQuote {
  durationMinutes: number;
  usedMinutes: number;
  remainingMinutes: number;
  totalAmount: number;
  unusedAmount: number;
  discountAmount: number;
  payableAmount: number;
  discountPercent: number;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Compute the early-finish discount quote for a priced booking.
 * Returns null when no discount applies (invalid duration, no positive total,
 * or the booking already reached its scheduled end).
 */
export function quoteEarlyFinishDiscount(input: {
  totalAmount: number | null | undefined;
  durationMinutes: number;
  usedMinutes: number;
}): EarlyFinishQuote | null {
  const total = Number(input.totalAmount ?? 0);
  const duration = Math.floor(Number(input.durationMinutes ?? 0));
  const used = Math.floor(Number(input.usedMinutes ?? 0));
  if (!Number.isFinite(total) || total <= 0) return null;
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (!Number.isFinite(used) || used < 0 || used >= duration) return null;

  const remainingMinutes = duration - used;
  const unusedAmount = roundMoney((total * remainingMinutes) / duration);
  // Compute half of the exact unused amount before rounding, so e.g. 40/60 of
  // 100 gives 33.33 discount (not 33.34 from rounding 66.67 first).
  const discountAmount = roundMoney((total * remainingMinutes) / (duration * 2));
  const payableAmount = roundMoney(total - discountAmount);
  const discountPercent = roundMoney((discountAmount / total) * 100);

  return {
    durationMinutes: duration,
    usedMinutes: used,
    remainingMinutes,
    totalAmount: roundMoney(total),
    unusedAmount,
    discountAmount,
    payableAmount,
    discountPercent,
  };
}
