import { prisma } from "@/lib/prisma";
import { startOfBusinessDay } from "@/lib/db";
import { bookingEndTimestamp, bookingStartTimestamp } from "@/lib/booking-time";


export interface DailyResetResult {
  staleSessionsClosed: number;
  oldSessionsDeleted: number;
  ordersDeleted: number;
  notificationsDeleted: number;
  bookingsDeleted: number;
  expiredHoldsDeleted: number;
  expiredVerificationsDeleted: number;
  bookingsStarted: number;
  bookingsCompleted: number;
}

/**
 * Nightly data reset, meant to run just after midnight in the restaurant
 * timezone (Asia/Kathmandu). Keeps only restaurant details/menu/config:
 * orders, sessions, and notifications are ephemeral day-scoped data.
 *
 * Steps (each best-effort; counts reported in the result):
 *  1. Close ACTIVE table sessions left open from a previous business day.
 *  2. Delete COMPLETED / REJECTED orders past the 24h retention window.
 *  3. Delete notifications from before the current business day.
 *  4. Delete bookings finished (or dropped) before the retention window.
 *  5. Purge expired holds and spent/expired customer verification codes/tokens.
 */
export async function runDailyReset(): Promise<DailyResetResult> {
  const businessDayStart = startOfBusinessDay();

  const staleSessionCount = await prisma.tableSession.count({
    where: { status: "ACTIVE", startedAt: { lt: businessDayStart } },
  });
  // Never silently settle bills or close sessions overnight. Staff must review
  // unfinished orders and explicitly confirm payment in the checkout flow.
  const staleSessionsClosed = 0;

  // Historical orders are preserved. Retention cleanup must never erase table,
  // customer, payment or revenue evidence.
  const ordersDeleted = 0;

  const notifications = await prisma.notification.deleteMany({
    where: { createdAt: { lt: businessDayStart } },
  });

  // Historical bookings are preserved. Only temporary holds and active-session
  // transitions are eligible for automatic housekeeping.
  const expiredHolds = await prisma.bookingHold.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  // Prune spent/expired customer OTP and verification tokens so the table does
  // not grow indefinitely.
  const now = new Date();
  const expiredVerifications = await prisma.customerVerification.deleteMany({
    where: {
      // Lookup-verified rows intentionally consume their code immediately
      // (codeExpiresAt = now) while keeping a live verificationExpiresAt.
      codeExpiresAt: { lte: now },
      OR: [
        { verificationExpiresAt: null },
        { verificationExpiresAt: { lte: now } },
      ],
    },
  });

  const lifecycleCandidates = await prisma.booking.findMany({
    where: {
      status: { in: ["ACCEPTED", "CHECKED_IN"] },
    },
    select: { id: true, bookingDate: true, startMinutes: true, durationMinutes: true, status: true },
  });
  const nowMs = now.getTime();
  let bookingsStarted = 0;
  const bookingsCompleted = 0;
  for (const booking of lifecycleCandidates) {
    const start = bookingStartTimestamp(booking.bookingDate, booking.startMinutes);
    const end = bookingEndTimestamp(booking.bookingDate, booking.startMinutes, booking.durationMinutes);
    if (start !== null && end !== null && nowMs >= start && nowMs < end) {
      await prisma.booking.update({
        where: { id: booking.id },
        data: { status: "IN_PROGRESS" },
      });
      bookingsStarted += 1;
    }
    // Never mark an uncollected booking COMPLETED overnight without recording
    // payment — staff finish and collect payment explicitly in the booking view.
  }

  // Preserve closed session history; no session deletion is performed.
  const oldSessionsDeleted = 0;

  console.log(
    `[daily-reset] staleSessions=${staleSessionCount} closed=${staleSessionsClosed} notifications=${notifications.count} expiredHolds=${expiredHolds.count} expiredVerifications=${expiredVerifications.count} started=${bookingsStarted} completed=${bookingsCompleted}`
  );

  return {
    staleSessionsClosed,
    oldSessionsDeleted,
    ordersDeleted,
    notificationsDeleted: notifications.count,
    bookingsDeleted: 0,
    expiredHoldsDeleted: expiredHolds.count,
    expiredVerificationsDeleted: expiredVerifications.count,
    bookingsStarted,
    bookingsCompleted,
  };
}
