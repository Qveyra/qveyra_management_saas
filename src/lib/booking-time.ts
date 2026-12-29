/**
 * Shared helpers for booking times.
 *
 * Booking times are stored as minutes after midnight (0–1440). The customer
 * picker and the admin service editor both work with "HH:MM" strings, so the
 * conversions live here to keep them consistent on the server and the client.
 */

/** 480 → "08:00" */
export function minutesToLabel(minutes: number): string {
  const safe = Math.max(0, Math.min(1440, Math.round(minutes)));
  const h = String(Math.floor(safe / 60)).padStart(2, "0");
  const m = String(safe % 60).padStart(2, "0");
  return `${h}:${m}`;
}

/** "08:30" → 510. Invalid input falls back to 0. */
export function labelToMinutes(label: string): number {
  const [h, m] = label.split(":").map((part) => Number(part));
  if (!Number.isFinite(h)) return 0;
  return Math.max(0, Math.min(1440, h * 60 + (Number.isFinite(m) ? m : 0)));
}

/**
 * Minute marks from `from` up to and including `to`, stepped by `step`.
 * The first mark is always `from` so the opening time is always selectable.
 */
export function timeOptions(from: number, to: number, step = 15): number[] {
  const safeStep = Math.max(1, Math.round(step));
  const out: number[] = [];
  for (let m = Math.max(0, Math.round(from)); m <= to; m += safeStep) out.push(m);
  return out;
}

/** Restaurant timezone offset (Asia/Kathmandu, UTC+05:45, no DST). */
export const RESTAURANT_TIMEZONE_OFFSET_MS = (5 * 60 + 45) * 60 * 1000;
export const DEFAULT_MAX_BOOKING_ADVANCE_DAYS = 365;

/** Calendar day in the restaurant timezone ("YYYY-MM-DD"). */
export function restaurantDate(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** UTC instant represented by a Nepal business date and its local minute mark. */
export function bookingStartTimestamp(bookingDate: string, startMinutes: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(bookingDate);
  if (!match || !Number.isFinite(startMinutes) || startMinutes < 0 || startMinutes >= 1440) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.getTime() + startMinutes * 60_000 - RESTAURANT_TIMEZONE_OFFSET_MS;
}

/** UTC instant when a booking's scheduled interval ends. */
export function bookingEndTimestamp(bookingDate: string, startMinutes: number, durationMinutes: number): number | null {
  const start = bookingStartTimestamp(bookingDate, startMinutes);
  if (start == null || !Number.isFinite(durationMinutes) || durationMinutes <= 0) return null;
  return start + durationMinutes * 60_000;
}

/** Lifecycle guard shared by the status action and its unit tests. */
export function bookingCompletionError(input: {
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  now?: Date;
  earlyCheckout?: boolean;
}): string | null {
  const now = input.now ?? new Date();
  const end = bookingEndTimestamp(input.bookingDate, input.startMinutes, input.durationMinutes);
  if (end == null) return "This booking has an invalid scheduled end time.";
  if (now.getTime() < end && !input.earlyCheckout) {
    return "This booking cannot be completed before its scheduled end. Use Early Checkout if the customer has left.";
  }
  if (input.earlyCheckout && bookingElapsedMinutes(input.bookingDate, input.startMinutes, now) <= 0) {
    return "Early checkout is available after the booking has started.";
  }
  return null;
}

/** Shared server/client validation for past and too-far-ahead booking dates. */
export function bookingWindowError(input: {
  bookingDate: string;
  startMinutes: number;
  now?: Date;
  minimumAdvanceMinutes?: number;
  maximumAdvanceDays?: number;
}): string | null {
  const start = bookingStartTimestamp(input.bookingDate, input.startMinutes);
  if (start == null) return "Choose a valid booking date and time.";
  const now = input.now ?? new Date();
  const minimumStart = now.getTime() + Math.max(0, input.minimumAdvanceMinutes ?? 0) * 60_000;
  if (start <= minimumStart) return "That date or time has already passed. Please choose a future available time.";
  const [year, month, day] = input.bookingDate.split("-").map(Number);
  const targetDay = Date.UTC(year, month - 1, day);
  const today = new Date(`${restaurantDate(now)}T00:00:00.000Z`).getTime();
  const daysAhead = Math.floor((targetDay - today) / 86_400_000);
  if (daysAhead > (input.maximumAdvanceDays ?? DEFAULT_MAX_BOOKING_ADVANCE_DAYS)) {
    return `Bookings can be made up to ${input.maximumAdvanceDays ?? DEFAULT_MAX_BOOKING_ADVANCE_DAYS} days in advance.`;
  }
  return null;
}

/**
 * Minutes elapsed since the scheduled booking start, in restaurant time.
 * Negative means the booking has not started yet.
 */
export function bookingElapsedMinutes(
  bookingDate: string,
  startMinutes: number,
  now = new Date()
): number {
  const [year, month, day] = bookingDate.split("-").map(Number);
  const startMs = Date.UTC(year, month - 1, day) + startMinutes * 60_000 - RESTAURANT_TIMEZONE_OFFSET_MS;
  return Math.floor((now.getTime() - startMs) / 60_000);
}

/** Service name for a booking, falling back to the snapshot when deleted. */
export function bookingServiceName(booking: {
  service?: { name?: string | null } | null;
  serviceName?: string | null;
}): string {
  return booking.service?.name ?? booking.serviceName ?? "Deleted service";
}

/** Service type for a booking, with a safe fallback when the service was deleted. */
export function bookingServiceType(booking: {
  service?: { type?: string | null } | null;
}): string {
  return booking.service?.type ?? "OTHER";
}
