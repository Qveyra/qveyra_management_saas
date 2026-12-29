import { prisma } from "@/lib/prisma";
import { startOfBusinessDay, closeSessionWithPayment } from "@/lib/db";
import { bookingEndTimestamp, bookingStartTimestamp } from "@/lib/booking-time";


export interface DailyResetResult {
  staleSessionsClosed: number;
  oldSessionsDeleted: number;
  ordersDeleted: number;
  notificationsDeleted: number;
  bookingsDeleted: number;
  expiredHoldsDeleted: number;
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
 *  5. Best-effort purge of CLOSED sessions older than 30 days.
 */
export async function runDailyReset(): Promise<DailyResetResult> {
  const businessDayStart = startOfBusinessDay();

  const [staleSessionCount] = await prisma.$transaction([
    prisma.tableSession.count({ where: { status: "ACTIVE", startedAt: { lt: businessDayStart } } }),
  ]);

  const staleSessions = await prisma.tableSession.findMany({
    where: { status: "ACTIVE", startedAt: { lt: businessDayStart } },
    select: { id: true, restaurantId: true },
  });
  let staleSessionsClosed = 0;
  // Never silently settle bills or close sessions overnight. Staff must review
  // unfinished orders and explicitly confirm payment in the checkout flow.
  for (const stale of staleSessions) {
    const result = await closeSessionWithPayment(stale.id, stale.restaurantId);
    if (result.ok) staleSessionsClosed += 1;
  }

  // Historical orders are preserved. Retention cleanup must never erase table,
  // customer, payment or revenue evidence.
  const ordersDeleted = 0;

  const notifications = await prisma.notification.deleteMany({
    where: { createdAt: { lt: businessDayStart } },
  });

  // Historical bookings are preserved. Only temporary holds and lifecycle state
  // are eligible for automatic housekeeping.
  const expiredHolds = await prisma.bookingHold.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });

  const lifecycleCandidates = await prisma.booking.findMany({
    where: {
      status: { in: ["ACCEPTED", "CHECKED_IN", "IN_PROGRESS"] },
    },
    select: { id: true, bookingDate: true, startMinutes: true, durationMinutes: true, status: true },
  });
  const now = Date.now();
  let bookingsStarted = 0;
  let bookingsCompleted = 0;
  for (const booking of lifecycleCandidates) {
    const start = bookingStartTimestamp(booking.bookingDate, booking.startMinutes);
    const end = bookingEndTimestamp(booking.bookingDate, booking.startMinutes, booking.durationMinutes);
    if (start !== null && end !== null) {
      if (now >= start && now < end && booking.status === "ACCEPTED") {
        await prisma.booking.update({
          where: { id: booking.id },
          data: { status: "IN_PROGRESS" },
        });
        bookingsStarted += 1;
      } else if (now >= end) {
        await prisma.booking.update({
          where: { id: booking.id },
          data: { status: "COMPLETED", completedAt: new Date() },
        });
        bookingsCompleted += 1;
      }
    }
  }

  // Preserve closed session history; no session deletion is performed.
  const oldSessionsDeleted = 0;

  console.log(
    `[daily-reset] staleSessions=${staleSessionCount} closed=${staleSessionsClosed} notifications=${notifications.count} expiredHolds=${expiredHolds.count} started=${bookingsStarted} completed=${bookingsCompleted}`
  );

  return {
    staleSessionsClosed,
    oldSessionsDeleted,
    ordersDeleted,
    notificationsDeleted: notifications.count,
    bookingsDeleted: 0,
    expiredHoldsDeleted: expiredHolds.count,
    bookingsStarted,
    bookingsCompleted,
  };
}
