import { prisma } from "@/lib/prisma";
import { Prisma, OrderStatus, OrderItemStatus, BookingStatus, PaymentMethod } from "@prisma/client";
import { isSessionCheckoutEligible } from "@/lib/session-math";
import { businessDateOf } from "@/lib/business-date";
import { createNotification } from "@/lib/notifications";
import { bookingCompletionError, bookingElapsedMinutes, bookingWindowError, minutesToLabel } from "@/lib/booking-time";
import { checkRangeCapacity, computeSlotOccupancy } from "@/lib/booking-occupancy";
import { quoteEarlyFinishDiscount, type EarlyFinishQuote } from "@/lib/booking-pricing";
import { getEffectiveAccess, isBookingOnlyMode } from "@/lib/plans";
import { normalizePhone, phonesMatch } from "@/lib/phone";
import { findRegisteredCustomer, registerCustomerFromContact } from "@/lib/customer-identity";
import {
  newOrderMessage,
  newOrderTitle,
  newTableSessionMessage,
  newTableSessionTitle,
  newBookingMessage,
  newBookingTitle,
} from "@/lib/i18n";

// Completed/Rejected order history is retained for exactly 24 hours.
// Retention is anchored to statusChangedAt (the moment the order reached its
// final COMPLETED / REJECTED status) rather than createdAt, so the window
// starts from the status change, as required.
export const ORDER_HISTORY_RETENTION_HOURS = 24;

function retentionCutoff(): Date {
  return new Date(Date.now() - ORDER_HISTORY_RETENTION_HOURS * 60 * 60 * 1000);
}

/** Round a Prisma Decimal to 2 decimal places (HALF_UP) for storage/display. */
function roundMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** Round a JS number to 2 decimal places for display. */
function roundMoneyNumber(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Client type that works with both the shared prisma instance and an interactive transaction. */
type DbClient = Prisma.TransactionClient | typeof prisma;

// "Today" for admin analytics and the notifications inbox is the current
// calendar day in Nepal (UTC+05:45, no DST). Resolved via the Intl API so the
// boundary is identical on every host regardless of the server's timezone.
const RESTAURANT_TIMEZONE_OFFSET_MS = (5 * 60 + 45) * 60 * 1000; // Asia/Kathmandu
const KATHMANDU_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kathmandu",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function startOfBusinessDay(): Date {
  const [year, month, day] = KATHMANDU_DATE_FORMATTER
    .format(new Date())
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year, month - 1, day) - RESTAURANT_TIMEZONE_OFFSET_MS);
}

/** Calendar day (YYYY-MM-DD) in the restaurant timezone. */
export function todayInRestaurantTz(date = new Date()): string {
  return KATHMANDU_DATE_FORMATTER.format(date);
}

// ─── Restaurant queries ───────────────────────────────────────────────────────

export async function getRestaurantBySlug(slug: string) {
  return prisma.restaurant.findUnique({
    where: { slug },
  });
}

export async function getRestaurantById(id: string) {
  return prisma.restaurant.findUnique({
    where: { id },
  });
}

// ─── Table queries ────────────────────────────────────────────────────────────

export async function getTableByToken(qrToken: string) {
  return prisma.table.findUnique({
    where: { qrToken },
    include: { restaurant: true },
  });
}

export async function getActiveSession(tableId: string, restaurantId: string) {
  return prisma.tableSession.findFirst({
    where: { tableId, restaurantId, status: "ACTIVE" },
    orderBy: { startedAt: "desc" },
  });
}

/** A session is deliberately created only after the guest presses Start. */
export async function startTableSession(
  tableId: string,
  restaurantId: string,
  customerName?: string | null,
  customerPhone?: string | null
) {
  const name = customerName?.trim() || null;
  const phone = customerPhone?.trim() ? normalizePhone(customerPhone) : null;
  // Serialise concurrent "Start ordering" taps for the same table. Without the
  // row lock two devices scanning the same QR at the same moment could create
  // duplicate ACTIVE sessions (there is no partial unique index for this).
  const { session, created } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "Table"
      WHERE id = ${tableId} AND "restaurantId" = ${restaurantId}
      FOR UPDATE`;

    const existing = await tx.tableSession.findFirst({
      where: { tableId, restaurantId, status: "ACTIVE" },
      orderBy: { startedAt: "desc" },
    });
    if (existing) {
      // A second guest at the same table can add missing contact details
      // without overwriting details already entered by the first guest.
      const patch = {
        ...(!existing.customerName && name ? { customerName: name } : {}),
        ...(!existing.customerPhone && phone ? { customerPhone: phone } : {}),
      };
      const updated = Object.keys(patch).length
        ? await tx.tableSession.update({ where: { id: existing.id }, data: patch })
        : existing;
      return { session: updated, created: false };
    }

    const created = await tx.tableSession.create({
      data: { tableId, restaurantId, status: "ACTIVE", customerName: name, customerPhone: phone },
    });
    return { session: created, created: true };
  });

  // A table guest who chooses to leave a name + number becomes a registered
  // customer for this business (unless already registered). Guests who skip
  // the optional fields stay anonymous in the session.
  if (phone) {
    const registeredCustomer = name
      ? await registerCustomerFromContact({ restaurantId, name, phone }).catch(() => null)
      : await findRegisteredCustomer(restaurantId, phone).catch(() => null);
    if (registeredCustomer) {
      // If this was an already-open anonymous session, include orders created
      // before the customer added their details in the customer's history.
      await prisma.order.updateMany({
        where: { tableSessionId: session.id, restaurantId, status: { not: "REJECTED" } },
        data: { customerId: registeredCustomer.id },
      });
    }
  }

  if (!created) return session;

  // Notify the restaurant admin that a customer scanned the QR code.
  const table = await prisma.table.findUnique({
    where: { id: tableId },
    select: { tableNumber: true, restaurant: { select: { language: true } } },
  });
  const lang = table?.restaurant?.language ?? "EN";
  await createNotification({
    restaurantId,
    type: "NEW_TABLE_SESSION",
    title: newTableSessionTitle(lang),
    message: newTableSessionMessage(lang, session.customerName, table?.tableNumber, session.customerPhone),
    link: "/admin/tables",
  });

  return session;
}

/** Waiter-opened session (walk-in / verbal order). No customer-arrival alert. */
export async function ensureTableSession(tableId: string, restaurantId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "Table"
      WHERE id = ${tableId} AND "restaurantId" = ${restaurantId}
      FOR UPDATE`;
    const existing = await tx.tableSession.findFirst({
      where: { tableId, restaurantId, status: "ACTIVE" },
      orderBy: { startedAt: "desc" },
    });
    if (existing) return existing;
    return tx.tableSession.create({
      data: { tableId, restaurantId, status: "ACTIVE" },
    });
  });
}

// ─── Menu queries ─────────────────────────────────────────────────────────────

export async function getPublicMenu(restaurantId: string) {
  return prisma.category.findMany({
    where: { restaurantId, isActive: true },
    orderBy: { createdAt: "asc" },
    include: {
      menuItems: {
        where: { restaurantId, isAvailable: true, isDraft: false },
        orderBy: { createdAt: "asc" },
        include: { variants: { where: { isAvailable: true }, orderBy: { createdAt: "asc" } } },
      },
    },
  });
}

// ─── Order queries ────────────────────────────────────────────────────────────

export async function getNextOrderNumber(restaurantId: string, client: DbClient = prisma): Promise<number> {
  // Upserted increment on one locked row = atomic issuance, and because it runs
  // inside the order's transaction, a rolled-back order returns its number.
  const seq = await client.orderSequence.upsert({
    where: { restaurantId },
    update: { lastNumber: { increment: 1 } },
    create: { restaurantId, lastNumber: 1001 },
  });
  return seq.lastNumber;
}

export interface NewOrderInputItem {
  menuItemId: string;
  variantId?: string | null;
  quantity: number;
  isSpicy?: boolean;
  note?: string;
}

export interface CreateOrderInput {
  restaurantId: string;
  tableSessionId: string;
  customerToken: string;
  items: NewOrderInputItem[];
  clientRequestId?: string | null;
}

class PriceOnRequestError extends Error {
  readonly code = "PRICE_ON_REQUEST";

  constructor() {
    super("This listing requires a price enquiry and cannot be ordered online.");
  }
}

/**
 * Resolve menu items/variants (tenant-safe), apply server-side pricing and
 * build OrderItem create rows. Shared by the customer and waiter order paths so
 * both always derive prices from the exact same menu catalogue.
 */
async function buildOrderItems(restaurantId: string, items: NewOrderInputItem[], client: DbClient = prisma) {
  const menuItemIds = [...new Set(items.map((i) => i.menuItemId))];
  const menuItems = await client.menuItem.findMany({
    where: {
      id: { in: menuItemIds },
      restaurantId, // tenant isolation
      isAvailable: true,
      isDraft: false,
    },
  });

  if (!menuItems.length || menuItems.length !== menuItemIds.length) {
    throw new Error("One or more items are unavailable or invalid.");
  }

  const menuItemMap = new Map(menuItems.map((m) => [m.id, m]));
  const variantIds = items.flatMap((item) => (item.variantId ? [item.variantId] : []));
  const variants = variantIds.length
    ? await client.menuItemVariant.findMany({
        where: { id: { in: variantIds }, isAvailable: true },
      })
    : [];
  const variantMap = new Map(variants.map((variant) => [variant.id, variant]));

  const builds = items.map((item) => {
    const menuItem = menuItemMap.get(item.menuItemId);
    if (!menuItem) throw new Error("One or more items are unavailable or invalid.");
    if (menuItem.priceOnRequest) {
      throw new PriceOnRequestError();
    }
    const variant = item.variantId ? variantMap.get(item.variantId) : undefined;
    if (item.variantId && (!variant || variant.menuItemId !== menuItem.id)) {
      throw new Error("One or more item variants are unavailable or invalid.");
    }
    const basePrice = variant?.price ?? menuItem.price;
    const discountMultiplier = new Prisma.Decimal(100 - menuItem.discountPercent).div(100);
    const unitPrice = roundMoney(basePrice.mul(discountMultiplier));
    const subtotal = roundMoney(unitPrice.mul(item.quantity));
    return {
      menuItem: { requiresPreparation: menuItem.requiresPreparation },
      data: {
        menuItemId: item.menuItemId,
        menuItemName: menuItem.name,
        menuItemVariantId: variant?.id ?? null,
        variantName: variant?.name ?? null,
        quantity: item.quantity,
        unitPrice,
        subtotal,
        isSpicy: item.isSpicy && menuItem.hasSpicyOption,
        note: item.note,
      },
    };
  });

  const subtotalSum = roundMoney(
    builds.reduce((sum, b) => sum.add(b.data.subtotal), new Prisma.Decimal(0))
  );
  return { builds, subtotalSum };
}

/**
 * Session-aware tax + service charge. Both are only applied when the
 * restaurant enabled them AND the customer session asked for them (the waiter
 * toggles applyTax / applyServiceCharge per session).
 */
async function computeTaxCharges(
  subtotal: Prisma.Decimal,
  restaurantId: string,
  session: { applyTax: boolean; applyServiceCharge: boolean },
  client: DbClient = prisma
) {
  const restaurant = await client.restaurant.findUnique({
    where: { id: restaurantId },
    select: { isTaxEnabled: true, taxRate: true, isServiceChargeEnabled: true, serviceChargeRate: true },
  });
  const taxAmount =
    restaurant?.isTaxEnabled && session.applyTax && restaurant.taxRate
      ? roundMoney(subtotal.mul(restaurant.taxRate).div(100))
      : new Prisma.Decimal(0);
  const serviceChargeAmount =
    restaurant?.isServiceChargeEnabled && session.applyServiceCharge && restaurant.serviceChargeRate
      ? roundMoney(subtotal.mul(restaurant.serviceChargeRate).div(100))
      : new Prisma.Decimal(0);
  return { taxAmount, serviceChargeAmount };
}

export async function createOrder(input: CreateOrderInput) {
  const { restaurantId, tableSessionId, customerToken, items, clientRequestId } = input;

  // One transaction, one serialised order: the session row is locked
  // (SELECT FOR UPDATE) so a concurrently-closing session can never swallow a
  // fresh order, and the issued order number is rolled back on failure.
  const order = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "TableSession"
      WHERE id = ${tableSessionId} AND "restaurantId" = ${restaurantId}
      FOR UPDATE`;

    const session = await tx.tableSession.findFirst({
      where: { id: tableSessionId, restaurantId, status: "ACTIVE" },
      select: {
        id: true,
        tableId: true,
        customerName: true,
        customerPhone: true,
        applyTax: true,
        applyServiceCharge: true,
        table: { select: { tableNumber: true } },
      },
    });
    if (!session) throw new Error("Invalid or expired session.");

    // Attribute table orders to a registered customer when the optional phone
    // matches a BusinessCustomer of this restaurant.
    const registeredCustomer = session.customerPhone
      ? (await tx.businessCustomer.findMany({ where: { restaurantId, isActive: true }, select: { id: true, phone: true }, take: 5000 }))
          .find((c) => phonesMatch(session.customerPhone, c.phone))
      : undefined;

    const { builds, subtotalSum } = await buildOrderItems(restaurantId, items, tx);
    const { taxAmount, serviceChargeAmount } = await computeTaxCharges(subtotalSum, restaurantId, session, tx);
    const total = roundMoney(subtotalSum.add(taxAmount).add(serviceChargeAmount));
    const orderNumber = await getNextOrderNumber(restaurantId, tx);

    return tx.order.create({
      data: {
        orderNumber,
        restaurantId,
        tableSessionId,
        tableId: session.tableId,
        tableNumber: session.table.tableNumber,
        customerId: registeredCustomer?.id ?? null,
        customerToken,
        source: "CUSTOMER",
        clientRequestId: clientRequestId?.trim() || null,
        subtotal: subtotalSum,
        taxAmount,
        serviceChargeAmount,
        total,
        orderItems: {
          create: builds.map((b) => b.data),
        },
      },
      include: {
        orderItems: true,
        tableSession: { include: { table: true } },
      },
    });
  });

  const tableNumber = order.tableSession?.table?.tableNumber;
  const itemSummary = order.orderItems
    .map((i) => `${i.menuItemName} ×${i.quantity}`)
    .join(", ");
  const lang = (await prisma.restaurant.findUnique({ where: { id: restaurantId }, select: { language: true } }))?.language ?? "EN";
  await createNotification({
    restaurantId,
    type: "NEW_ORDER",
    title: newOrderTitle(lang, order.orderNumber),
    message: newOrderMessage(lang, {
      orderNumber: order.orderNumber,
      tableNumber,
      customerName: order.tableSession?.customerName,
      customerPhone: order.tableSession?.customerPhone,
      itemSummary,
    }),
    link: `/admin/orders?sessionId=${tableSessionId}&orderId=${order.id}`,
  });

  return order;
}

export async function createRemoteOrder(input: {
  restaurantId: string;
  customerId: string;
  customerToken: string;
  deliveryAddress?: string | null;
  notes?: string | null;
  items: NewOrderInputItem[];
  clientRequestId?: string | null;
}) {
  const { order, duplicate } = await prisma.$transaction(async (tx) => {
    // Remote orders have tableSessionId = NULL, so the (tableSessionId,
    // clientRequestId) unique index cannot protect them. Serialise retries by
    // customer + request id instead.
    if (input.clientRequestId) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`remote-order:${input.restaurantId}:${input.customerId}:${input.clientRequestId}`}))`;
      const existing = await tx.order.findFirst({
        where: {
          restaurantId: input.restaurantId,
          customerId: input.customerId,
          clientRequestId: input.clientRequestId,
        },
        include: { orderItems: true, customer: true },
      });
      if (existing) return { order: existing, duplicate: true };
    }

    const { builds, subtotalSum } = await buildOrderItems(input.restaurantId, input.items, tx);
    const restaurant = await tx.restaurant.findUnique({
      where: { id: input.restaurantId },
      select: {
        isTaxEnabled: true,
        taxRate: true,
        isServiceChargeEnabled: true,
        serviceChargeRate: true,
      },
    });
    const taxAmount = restaurant?.isTaxEnabled && restaurant.taxRate
      ? roundMoney(subtotalSum.mul(restaurant.taxRate).div(100))
      : new Prisma.Decimal(0);
    const serviceChargeAmount = restaurant?.isServiceChargeEnabled && restaurant.serviceChargeRate
      ? roundMoney(subtotalSum.mul(restaurant.serviceChargeRate).div(100))
      : new Prisma.Decimal(0);
    const total = roundMoney(subtotalSum.add(taxAmount).add(serviceChargeAmount));
    const orderNumber = await getNextOrderNumber(input.restaurantId, tx);

    const order = await tx.order.create({
      data: {
        orderNumber,
        restaurantId: input.restaurantId,
        tableSessionId: null,
        tableId: null,
        tableNumber: null,
        customerId: input.customerId,
        customerToken: input.customerToken,
        source: "REMOTE_CUSTOMER",
        deliveryAddress: input.deliveryAddress?.trim() || null,
        notes: input.notes?.trim() || null,
        clientRequestId: input.clientRequestId?.trim() || null,
        subtotal: subtotalSum,
        taxAmount,
        serviceChargeAmount,
        total,
        orderItems: { create: builds.map((b) => b.data) },
      },
      include: { orderItems: true, customer: true },
    });
    return { order, duplicate: false };
  });

  if (duplicate) return { order, duplicate: true };

  const lang = (await prisma.restaurant.findUnique({
    where: { id: input.restaurantId },
    select: { language: true },
  }))?.language ?? "EN";
  await createNotification({
    restaurantId: input.restaurantId,
    type: "NEW_ORDER",
    title: newOrderTitle(lang, order.orderNumber),
    message: newOrderMessage(lang, {
      orderNumber: order.orderNumber,
      tableNumber: null,
      customerName: order.customer?.name,
      customerPhone: order.customer?.phone,
      itemSummary: order.orderItems.map((i) => `${i.menuItemName} ×${i.quantity}`).join(", "),
    }),
    link: `/admin/orders?orderId=${order.id}`,
  });
  return { order, duplicate: false };
}

interface WaiterOrderInput {
  restaurantId: string;
  tableId: string;
  items: NewOrderInputItem[];
}

/**
 * Waiter/owner verbal order. Joins the table's active session (opening one if
 * the table is sitting empty) and creates an immediately-actionable order:
 * items that need preparation start as NEW, instant-service items are marked
 * SERVED right away. The waiter never has to accept their own order.
 */
export async function createWaiterOrder(input: WaiterOrderInput) {
  const { restaurantId, tableId, items } = input;

  // Per-table serialisation + a single transaction: concurrent waiter orders on
  // the same table share one active session, and an order can never land in a
  // session that is closing at the same moment.
  const order = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM "Table"
      WHERE id = ${tableId} AND "restaurantId" = ${restaurantId} AND "isActive" = true
      FOR UPDATE`;

    const table = await tx.table.findFirst({
      where: { id: tableId, restaurantId, isActive: true },
    });
    if (!table) throw new Error("Table not found.");

    const existingSession = await tx.tableSession.findFirst({
      where: { tableId, restaurantId, status: "ACTIVE" },
      select: { id: true, applyTax: true, applyServiceCharge: true },
    });
    const session =
      existingSession ??
      (await tx.tableSession.create({
        data: { tableId, restaurantId, customerName: null },
        select: { id: true, applyTax: true, applyServiceCharge: true },
      }));

    const { builds, subtotalSum } = await buildOrderItems(restaurantId, items, tx);
    const { taxAmount, serviceChargeAmount } = await computeTaxCharges(subtotalSum, restaurantId, session, tx);
    const total = roundMoney(subtotalSum.add(taxAmount).add(serviceChargeAmount));
    const orderNumber = await getNextOrderNumber(restaurantId, tx);

    return tx.order.create({
      data: {
        orderNumber,
        restaurantId,
        tableSessionId: session.id,
        tableId: table.id,
        tableNumber: table.tableNumber,
        customerToken: "waiter",
        source: "WAITER",
        status: "ACCEPTED",
        subtotal: subtotalSum,
        taxAmount,
        serviceChargeAmount,
        total,
        orderItems: {
          create: builds.map((b) => {
            const instant = !b.menuItem.requiresPreparation;
            return {
              ...b.data,
              status: instant ? "SERVED" : "NEW",
              servedQuantity: instant ? b.data.quantity : 0,
            };
          }),
        },
      },
      include: {
        orderItems: true,
        tableSession: { include: { table: true } },
      },
    });
  });

  return order;
}

export async function getOrdersBySession(tableSessionId: string, restaurantId: string) {
  return prisma.order.findMany({
    where: { tableSessionId, restaurantId },
    include: { orderItems: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function getOrdersByCustomerToken(customerToken: string, restaurantId: string) {
  return prisma.order.findMany({
    where: { customerToken, restaurantId },
    include: {
      orderItems: true,
      tableSession: { include: { table: true } },
    },
    orderBy: { createdAt: "asc" },
  });
}

export async function updateOrderStatus(
  orderId: string,
  restaurantId: string,
  status: OrderStatus
) {
  return prisma.order.update({
    where: { id: orderId, restaurantId }, // ensures tenant isolation
    data: { status, statusChangedAt: new Date() },
  });
}

// ─── Per-item status & quantity ───────────────────────────────────────────────

const ORDER_ITEM_WITH_CONTEXT = {
  include: {
    menuItem: { select: { requiresPreparation: true } },
    order: {
      select: {
        id: true,
        status: true,
        source: true,
        restaurantId: true,
        tableSession: { select: { id: true, status: true } },
      },
    },
  },
} as const;

type TxClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

async function lockOrderForUpdate(tx: TxClient, orderId: string, restaurantId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" = ${orderId} AND "restaurantId" = ${restaurantId} FOR UPDATE
  `;
  return rows.length > 0;
}

async function findOrderItemInTx(tx: TxClient, itemId: string, restaurantId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string; orderId: string }>>`
    SELECT "OrderItem"."id", "OrderItem"."orderId"
    FROM "OrderItem"
    INNER JOIN "Order" ON "Order"."id" = "OrderItem"."orderId"
    WHERE "OrderItem"."id" = ${itemId} AND "Order"."restaurantId" = ${restaurantId}
    FOR UPDATE OF "OrderItem"
  `;
  if (!rows[0]) return null;
  await lockOrderForUpdate(tx, rows[0].orderId, restaurantId);
  return tx.orderItem.findUnique({
    where: { id: itemId },
    ...ORDER_ITEM_WITH_CONTEXT,
  });
}

async function findOrderItem(itemId: string, restaurantId: string) {
  return prisma.orderItem.findFirst({
    where: { id: itemId, order: { restaurantId } },
    ...ORDER_ITEM_WITH_CONTEXT,
  });
}

/**
 * Promote an accepted order to COMPLETED once all of its items are resolved.
 * Rejected orders stay REJECTED (they were declined at intake). Keeps order
 * status in sync with item-level progress so checkout and reporting work.
 */
async function completeOrderIfAllItemsResolved(tx: TxClient, orderId: string, restaurantId: string) {
  const order = await tx.order.findFirst({
    where: { id: orderId, restaurantId, status: { notIn: ["REJECTED", "COMPLETED"] } },
    include: { orderItems: { select: { status: true } } },
  });
  if (!order || order.status === "PENDING" || order.orderItems.length === 0) return;
  const allResolved = order.orderItems.every((i) => i.status === "SERVED" || i.status === "CANCELLED");
  if (allResolved) {
    await tx.order.update({
      where: { id: orderId },
      data: { status: "COMPLETED", statusChangedAt: new Date() },
    });
  }
}

/**
 * Apply the operational item lifecycle. NEW → PREPARING → SERVED with
 * cancellation support. Instant-service items (requiresPreparation=false) can
 * jump NEW → SERVED. SERVED and CANCELLED items are terminal.
 */
export async function setOrderItemStatus(
  itemId: string,
  restaurantId: string,
  status: OrderItemStatus,
  reason?: string
) {
  return prisma.$transaction(async (tx) => {
    const item = await findOrderItemInTx(tx, itemId, restaurantId);
    if (!item) throw Object.assign(new Error("Item not found"), { code: "NOT_FOUND" });

    if (status === item.status) return item;

    if (item.status === "SERVED" || item.status === "CANCELLED") {
      throw Object.assign(new Error("This item cannot be changed anymore."), { code: "TERMINAL" });
    }

    // A customer-submitted order must first be accepted by staff before it can
    // start cooking (waiter orders are created ACCEPTED so this never blocks
    // them). Cancelling an item is always allowed — even before acceptance.
    if (item.order.status === "PENDING" && status !== "CANCELLED") {
      throw Object.assign(new Error("Accept the order first."), { code: "PENDING_ORDER" });
    }

    const terminal = item.status;
    const isInstant = !item.menuItem?.requiresPreparation;
    const allowed =
      terminal === "NEW" &&
      (status === "PREPARING" || status === "CANCELLED" || (status === "SERVED" && isInstant));
    const preparingToServed = terminal === "PREPARING" && status === "SERVED";
    const preparingToCancelled = terminal === "PREPARING" && status === "CANCELLED";

    if (!allowed && !preparingToServed && !preparingToCancelled) {
      throw Object.assign(new Error("Invalid status change."), { code: "INVALID_TRANSITION" });
    }

    const data: Prisma.OrderItemUpdateInput =
      status === "SERVED"
        ? { status, servedQuantity: item.quantity }
        : { status, cancelledReason: reason?.trim() || null };

    const updated = await tx.orderItem.update({ where: { id: itemId }, data });
    await recomputeOrderTotalsInTx(tx, item.order.id, restaurantId);
    await completeOrderIfAllItemsResolved(tx, item.order.id, restaurantId);
    return updated;
  });
}

/**
 * Serve one more portion of an item (partial serving). Instant items jump to
 * fully SERVED on the first serve. The database remains the source of truth
 * via servedQuantity.
 */
export async function serveOrderItem(itemId: string, restaurantId: string, increment = 1) {
  return prisma.$transaction(async (tx) => {
    const item = await findOrderItemInTx(tx, itemId, restaurantId);
    if (!item) throw Object.assign(new Error("Item not found"), { code: "NOT_FOUND" });

    if (item.status === "SERVED") return item;
    if (item.status === "CANCELLED") {
      throw Object.assign(new Error("This item is cancelled."), { code: "TERMINAL" });
    }
    if (item.order.status === "PENDING") {
      throw Object.assign(new Error("Accept the order first."), { code: "PENDING_ORDER" });
    }

    const isInstant = !item.menuItem?.requiresPreparation;
    const servedQuantity = isInstant
      ? item.quantity
      : Math.min(item.servedQuantity + Math.max(1, increment), item.quantity);
    const fullyServed = servedQuantity >= item.quantity;
    const updated = await tx.orderItem.update({
      where: { id: itemId },
      data: {
        servedQuantity,
        status: fullyServed ? "SERVED" : item.status === "NEW" ? "PREPARING" : item.status,
      },
    });
    if (fullyServed) await completeOrderIfAllItemsResolved(tx, item.order.id, restaurantId);
    return updated;
  });
}

/**
 * Change quantity of an item before it is fully served. NEW items can be
 * increased or reduced; PREPARING items may only be reduced (still cookable).
 * A reduction cannot go below what has already been served (there must always
 * be at least one portion left owed to the customer — removing the last
 * portion is done via Cancel).
 */
export async function setOrderItemQuantity(itemId: string, restaurantId: string, quantity: number) {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw Object.assign(new Error("Quantity must be at least 1."), { code: "INVALID_QUANTITY" });
  }

  return prisma.$transaction(async (tx) => {
    const item = await findOrderItemInTx(tx, itemId, restaurantId);
    if (!item) throw Object.assign(new Error("Item not found"), { code: "NOT_FOUND" });

    if (item.status === "SERVED" || item.status === "CANCELLED") {
      throw Object.assign(new Error("This item has already been served or removed."), { code: "TERMINAL" });
    }

    const portion = Math.min(item.servedQuantity || 0, item.quantity);
    const minQuantity = Math.min(Math.max(portion + 1, 1), item.quantity);

    if (quantity < minQuantity) {
      throw Object.assign(
        new Error(
          `Quantity cannot be reduced below ${minQuantity} — remove the item instead.`
        ),
        { code: "INVALID_QUANTITY" }
      );
    }

    // Once preparation starts you cannot add to an item; create a new line instead.
    if (item.status === "PREPARING" && quantity > item.quantity) {
      throw Object.assign(
        new Error("This item is already being prepared — add a new item instead."),
        { code: "NOT_EDITABLE" }
      );
    }

    const unitPrice = new Prisma.Decimal(item.unitPrice);
    const updated = await tx.orderItem.update({
      where: { id: itemId },
      data: { quantity, subtotal: roundMoney(unitPrice.mul(quantity)) },
    });
    await recomputeOrderTotalsInTx(tx, item.order.id, restaurantId);
    return updated;
  });
}

/** Recompute an order's stored totals from its live (non-cancelled) items. */
async function recomputeOrderTotalsInTx(tx: TxClient, orderId: string, restaurantId: string) {
  const order = await tx.order.findFirst({
    where: { id: orderId, restaurantId },
    include: { orderItems: true, tableSession: { select: { applyTax: true, applyServiceCharge: true } } },
  });
  if (!order) return;

  const subtotal = roundMoney(
    order.orderItems
      .filter((i) => i.status !== "CANCELLED")
      .reduce((sum, i) => sum.add(roundMoney(new Prisma.Decimal(i.subtotal))), new Prisma.Decimal(0))
  );

  const restaurant = await tx.restaurant.findUnique({
    where: { id: restaurantId },
    select: { isTaxEnabled: true, taxRate: true, isServiceChargeEnabled: true, serviceChargeRate: true },
  });
  const taxAmount =
    restaurant?.isTaxEnabled && order.tableSession?.applyTax && restaurant.taxRate
      ? roundMoney(subtotal.mul(restaurant.taxRate).div(100))
      : new Prisma.Decimal(0);
  const serviceChargeAmount =
    restaurant?.isServiceChargeEnabled && order.tableSession?.applyServiceCharge && restaurant.serviceChargeRate
      ? roundMoney(subtotal.mul(restaurant.serviceChargeRate).div(100))
      : new Prisma.Decimal(0);
  const total = roundMoney(subtotal.add(taxAmount).add(serviceChargeAmount));

  await tx.order.update({
    where: { id: orderId },
    data: { subtotal, taxAmount, serviceChargeAmount, total },
  });
}

// ─── Session overview & billing ───────────────────────────────────────────────

/** Single active table session with its orders + full per-item status. */
export async function getSessionOverview(tableSessionId: string, restaurantId: string) {
  return prisma.tableSession.findFirst({
    where: { id: tableSessionId, restaurantId },
    include: {
      table: true,
      transfers: {
        orderBy: { createdAt: "asc" },
        include: {
          fromTable: { select: { tableNumber: true } },
          toTable: { select: { tableNumber: true } },
        },
      },
      orders: {
        orderBy: { createdAt: "asc" },
        where: { status: { not: "REJECTED" } },
        include: { orderItems: { orderBy: { createdAt: "asc" }, include: { menuItem: { select: { requiresPreparation: true } } } } },
      },
    },
  });
}

/** All operational sessions for a restaurant (active + recently closed). */
export async function getAdminSessionOverview(restaurantId: string) {
  return prisma.tableSession.findMany({
    where: {
      restaurantId,
      OR: [
        { status: "ACTIVE" },
        {
          status: { not: "ACTIVE" },
          orders: { some: { statusChangedAt: { gte: retentionCutoff() } } },
        },
      ],
    },
    include: {
      table: true,
      orders: {
        orderBy: { createdAt: "asc" },
        where: { status: { not: "REJECTED" } },
        include: { orderItems: { orderBy: { createdAt: "asc" }, include: { menuItem: { select: { requiresPreparation: true } } } } },
      },
    },
    orderBy: { startedAt: "desc" },
    // Bound the payload: the 24h window plus ACTIVE sessions is small in
    // practice, but a runaway table must never return thousands of rows.
    take: 300,
  });
}

export async function getRemoteOrders(restaurantId: string) {
  const orders = await prisma.order.findMany({
    where: {
      restaurantId,
      source: "REMOTE_CUSTOMER",
      OR: [{ status: { in: ["PENDING", "ACCEPTED"] } }, { statusChangedAt: { gte: retentionCutoff() } }],
    },
    orderBy: { createdAt: "desc" },
    include: {
      customer: { select: { name: true, phone: true } },
      orderItems: { orderBy: { createdAt: "asc" }, include: { menuItem: { select: { requiresPreparation: true } } } },
      payments: { select: { id: true, method: true, paidAt: true }, take: 1 },
    },
    take: 100,
  });
  return orders.map(({ payments, ...order }) => ({ ...order, payment: payments[0] ?? null }));
}

/**
 * Item-based session bill. Totals are computed from every NON-CANCELLED order
 * item in the session (served OR still preparing) — serving never removes an
 * item from the financial total unless the item was cancelled.
 */
export async function getSessionBill(tableSessionId: string, restaurantId: string) {
  const orders = await prisma.order.findMany({
    where: {
      tableSessionId,
      restaurantId,
      status: { notIn: ["REJECTED"] },
    },
    include: { orderItems: { orderBy: { createdAt: "asc" }, include: { menuItem: { select: { requiresPreparation: true } } } } },
    orderBy: { createdAt: "asc" },
  });

  const subtotal = orders.reduce(
    (sum, order) =>
      sum +
      order.orderItems
        .filter((i) => i.status !== "CANCELLED")
        .reduce((s, i) => s + roundMoneyNumber(Number(i.subtotal)), 0),
    0
  );
  const roundedSubtotal = roundMoneyNumber(subtotal);

  const [restaurant, tableSession] = await Promise.all([
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { isTaxEnabled: true, taxRate: true, isServiceChargeEnabled: true, serviceChargeRate: true },
    }),
    prisma.tableSession.findFirst({
      where: { id: tableSessionId, restaurantId },
      select: { applyTax: true, applyServiceCharge: true },
    }),
  ]);
  const taxAmount = roundMoneyNumber(
    restaurant?.isTaxEnabled && tableSession?.applyTax ? (roundedSubtotal * Number(restaurant.taxRate)) / 100 : 0
  );
  const serviceChargeAmount = roundMoneyNumber(
    restaurant?.isServiceChargeEnabled && tableSession?.applyServiceCharge
      ? (roundedSubtotal * Number(restaurant.serviceChargeRate)) / 100
      : 0
  );
  return { orders, subtotal: roundedSubtotal, taxAmount, serviceChargeAmount, total: roundMoneyNumber(roundedSubtotal + taxAmount + serviceChargeAmount) };
}

/**
 * Confirm settlement, then close one table session and write its payment to
 * the revenue ledger. Unfinished orders are rejected inside the same locked
 * transaction so customer and waiter ordering cannot race checkout.
 */
export async function closeSessionWithPayment(sessionId: string, restaurantId: string, confirmPayment = false, method: PaymentMethod = "CASH") {
  if (!confirmPayment) return { ok: false as const, error: "Confirm that the outstanding bill has been paid before checkout." };
  const result = await prisma.$transaction(async (tx) => {
    const ref = await tx.tableSession.findFirst({ where: { id: sessionId, restaurantId }, select: { tableId: true } });
    if (!ref) return { ok: false as const, error: "Session not found" };

    // Match waiter-order lock order (table, then session). Customer ordering
    // locks the session itself, so checkout waits for any in-flight submission.
    await tx.$queryRaw`SELECT id FROM "Table" WHERE id = ${ref.tableId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "TableSession" WHERE id = ${sessionId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;

    const session = await tx.tableSession.findFirst({
      where: { id: sessionId, restaurantId },
      select: { id: true, tableId: true, status: true, closedAt: true, applyTax: true, applyServiceCharge: true },
    });
    if (!session) return { ok: false as const, error: "Session not found" };
    if (session.status === "CLOSED") {
      const payment = await tx.payment.findUnique({ where: { tableSessionId: sessionId }, select: { amount: true } });
      return { ok: true as const, total: Number(payment?.amount ?? 0), alreadyClosed: true };
    }

    const orders = await tx.order.findMany({
      where: { restaurantId, tableSessionId: sessionId, status: { not: "REJECTED" } },
      select: { status: true, orderItems: { select: { status: true, subtotal: true } } },
    });
    if (!isSessionCheckoutEligible(orders)) {
      return {
        ok: false as const,
        error: "Table cannot be reset because it has unfinished orders or an outstanding balance. Complete the orders and settle the bill before checkout.",
      };
    }

    const restaurant = await tx.restaurant.findUnique({
      where: { id: restaurantId },
      select: { isTaxEnabled: true, taxRate: true, isServiceChargeEnabled: true, serviceChargeRate: true },
    });
    const subtotal = roundMoneyNumber(orders.reduce((sum, order) =>
      sum + order.orderItems.filter((item) => item.status !== "CANCELLED").reduce((items, item) => items + Number(item.subtotal), 0), 0));
    const taxAmount = restaurant?.isTaxEnabled && session.applyTax ? roundMoneyNumber(subtotal * Number(restaurant.taxRate) / 100) : 0;
    const serviceChargeAmount = restaurant?.isServiceChargeEnabled && session.applyServiceCharge
      ? roundMoneyNumber(subtotal * Number(restaurant.serviceChargeRate) / 100) : 0;
    const total = roundMoneyNumber(subtotal + taxAmount + serviceChargeAmount);
    const closedAt = new Date();

    await tx.tableSession.update({ where: { id: sessionId }, data: { status: "CLOSED", closedAt } });
    if (total > 0) {
      await tx.payment.create({
        data: { restaurantId, type: "ORDER", tableSessionId: sessionId, amount: total, method, paidAt: closedAt, businessDate: businessDateOf(closedAt) },
      });
    }
    return { ok: true as const, total, alreadyClosed: false };
  }, { isolationLevel: "Serializable" });
  return result;
}

/** Close active sessions on one selected table after explicit payment confirmation. */
export async function closeTableSessionsWithPayment(tableId: string, restaurantId: string, confirmPayment = false, method: PaymentMethod = "CASH") {
  if (!confirmPayment) return { closed: 0, total: 0, error: "Confirm that the outstanding bill has been paid before checkout." };
  const activeSessions = await prisma.tableSession.findMany({
    where: { tableId, restaurantId, status: "ACTIVE" },
    select: { id: true },
  });

  let total = 0;
  for (const session of activeSessions) {
    const result = await closeSessionWithPayment(session.id, restaurantId, confirmPayment, method);
    if (!result.ok) return { closed: 0, total: 0, error: result.error };
    total += result.total;
  }
  return { closed: activeSessions.length, total: roundMoneyNumber(total) };
}

// ─── Admin queries ────────────────────────────────────────────────────────────

/** Server-side physical cleanup of expired history rows (COMPLETED/REJECTED). */
export async function cleanupExpiredOrderHistory(restaurantId?: string) {
  const cutoff = retentionCutoff();
  const where: Prisma.OrderWhereInput = {
    statusChangedAt: { lt: cutoff },
    status: { in: ["COMPLETED", "REJECTED"] },
  };
  if (restaurantId) where.restaurantId = restaurantId;

  // TableSession is intentionally NOT auto-deleted here: closing a session is
  // an explicit, money-related action. Only the completed/rejected orders that
  // have passed their retention are removed, keeping active sessions intact.
  const result = await prisma.order.deleteMany({ where });
  return result.count;
}

export async function getDashboardStats(restaurantId: string) {
  const today = startOfBusinessDay();

  const [todayOrders, pendingCount, preparingItems, activeTables, totalTables, todaySessions] = await Promise.all([
    prisma.order.count({
      where: { restaurantId, createdAt: { gte: today } },
    }),
    prisma.order.count({
      where: {
        restaurantId,
        status: "PENDING",
        OR: [{ tableSession: { status: "ACTIVE" } }, { tableSessionId: null, source: "REMOTE_CUSTOMER" }],
      },
    }),
    prisma.orderItem.count({
      where: {
        status: "PREPARING",
        order: {
          restaurantId,
          status: { in: ["ACCEPTED", "PREPARING", "READY"] },
          OR: [{ tableSession: { status: "ACTIVE" } }, { tableSessionId: null, source: "REMOTE_CUSTOMER" }],
        },
      },
    }),
    prisma.tableSession.count({ where: { restaurantId, status: "ACTIVE" } }),
    prisma.table.count({ where: { restaurantId, isActive: true } }),
    prisma.tableSession.count({
      where: { restaurantId, startedAt: { gte: today } },
    }),
  ]);

  const [servedToday, orderPaymentsToday] = await Promise.all([
    prisma.orderItem.count({ where: { createdAt: { gte: today }, status: "SERVED", order: { restaurantId, status: { not: "REJECTED" } } } }),
    prisma.payment.aggregate({ where: { restaurantId, type: "ORDER", businessDate: today }, _sum: { amount: true } }),
  ]);
  const itemSalesToday = Number(orderPaymentsToday._sum.amount ?? 0);

  // Booking payments are collected separately from table orders (rooms, pool,
  // memberships). Completed/paid bookings count towards today's revenue too.
  const bookingPaymentsToday = await prisma.payment.aggregate({
    where: { restaurantId, type: "BOOKING", businessDate: today },
    _sum: { amount: true },
  });
  const bookingSalesToday = Number(bookingPaymentsToday._sum.amount ?? 0);
  const todaySales = itemSalesToday + bookingSalesToday;

  return {
    todayOrders,
    pendingCount,
    preparingItems,
    servedToday,
    activeTables,
    totalTables,
    todaySessions,
    todaySales,
    // Real revenue split for the dashboard's two-segment bar.
    itemSalesToday,
    bookingSalesToday,
  };
}

// ─── Booking queries ──────────────────────────────────────────────────────────

export interface BookableSlot {
  startMinutes: number;
  endMinutes: number;
  startLabel: string;
  endLabel: string;
  /** Venues occupied by PENDING/ACCEPTED bookings overlapping this slot. */
  bookedVenues: number;
  venueCount: number;
  remainingVenues: number;
  bookedGuests: number;
  maxGuests: number;
  isFull: boolean;
  isPast: boolean;
}

export interface SlotAvailability {
  slots: BookableSlot[];
  summary: {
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
  };
}

/** Active services visible on the customer app (bookable + info-only). */
export async function getBookableServices(restaurantId: string) {
  return prisma.bookableService.findMany({
    where: { restaurantId, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      plans: {
        where: { isActive: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      },
    },
  });
}

/** Full service list for admin management (inactive included). */
export async function getAdminBookableServices(restaurantId: string) {
  return prisma.bookableService.findMany({
    where: { restaurantId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      plans: { orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
      _count: { select: { bookings: true } },
    },
  });
}

export async function getBookableServiceById(serviceId: string, restaurantId: string) {
  return prisma.bookableService.findFirst({
    where: { id: serviceId, restaurantId },
    include: {
      plans: {
        where: { isActive: true },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      },
    },
  });
}

/**
 * Every preset slot for a service on a calendar day, with its exact occupancy.
 * Rooms are full-day: a single slot is returned when booked for a night.
 * Full and past slots are returned too so customers can see how busy the day is
 * and exactly when a service fills up, rather than guessing from missing slots.
 */
export async function getBookableSlots(
  serviceId: string,
  restaurantId: string,
  bookingDate: string
): Promise<SlotAvailability | null> {
  const [service, restaurant] = await Promise.all([
    prisma.bookableService.findFirst({
      where: { id: serviceId, restaurantId, isActive: true },
    }),
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { accountType: true },
    }),
  ]);
  if (!service) return null;
  // Information-only services are shown for display but have no slots.
  if (!service.isBookable) return null;

  // Include prior reservations because a multi-day stay may overlap this date.
  const existing = await prisma.booking.findMany({
    where: {
      serviceId,
      status: { in: ["PENDING", "ACCEPTED"] },
      bookingDate: { lte: bookingDate },
    },
    select: { bookingDate: true, startMinutes: true, durationMinutes: true, guests: true },
  });

  return computeSlotOccupancy({
    service,
    bookings: existing,
    bookingDate,
    accountType: restaurant?.accountType ?? null,
  });
}

/**
 * Check a customer-picked start/end range against the service's bookable hours
 * and remaining venue capacity. The customer form accepts any custom times, so
 * this is the single place that decides whether that range is actually bookable
 * and returns a calm, user-facing message when it is not.
 */
export async function checkBookingTimeAvailable(input: {
  restaurantId: string;
  serviceId: string;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests?: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const service = await prisma.bookableService.findFirst({
    where: { id: input.serviceId, restaurantId: input.restaurantId, isActive: true },
    select: {
      type: true,
      isBookable: true,
      capacity: true,
      openingMinutes: true,
      closingMinutes: true,
      venueCount: true,
      slotDurationMinutes: true,
      minimumAdvanceMinutes: true,
      maximumAdvanceDays: true,
      bookingCutoffMinutes: true,
      bufferMinutes: true,
    },
  });
  if (!service) return { ok: false, error: "This service is not available for booking." };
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

  const openLabel = minutesToLabel(service.openingMinutes);
  const closeLabel = minutesToLabel(service.closingMinutes);
  const endMinutes = input.startMinutes + input.durationMinutes;

  if (
    !Number.isFinite(input.startMinutes) ||
    !Number.isFinite(endMinutes) ||
    input.durationMinutes <= 0 ||
    (input.durationMinutes < 1440 &&
      (input.startMinutes < service.openingMinutes || endMinutes > service.closingMinutes))
  ) {
    return {
      ok: false,
      error: `That time slot is not available. Please choose a custom time within the available slots (${openLabel}–${closeLabel}).`,
    };
  }

  const existing = await prisma.booking.findMany({
    where: {
      serviceId: input.serviceId,
      status: { in: ["PENDING", "ACCEPTED"] },
      bookingDate: { lte: input.bookingDate },
    },
    select: { bookingDate: true, startMinutes: true, durationMinutes: true, guests: true },
  });

  return checkRangeCapacity({
    service,
    bookings: existing,
    bookingDate: input.bookingDate,
    startMinutes: input.startMinutes,
    durationMinutes: input.durationMinutes,
    guests: input.guests ?? 1,
  });
}

/** Create a booking with race-safe capacity check inside a transaction. */
export async function createBooking(input: {
  restaurantId: string;
  serviceId: string;
  tableSessionId?: string | null;
  customerId?: string | null;
  source?: "CUSTOMER" | "REMOTE_CUSTOMER" | "ADMIN";
  contactName: string;
  contactPhone: string;
  note?: string | null;
  bookingDate: string;
  startMinutes: number;
  durationMinutes: number;
  guests?: number;
  planId?: string | null;
  idempotencyKey?: string | null;
  selectedResourceId?: string | null;
  seatNumbers?: string[];
}): Promise<{ ok: true; bookingId: string } | { ok: false; error: string }> {
  const service = await prisma.bookableService.findFirst({
    where: { id: input.serviceId, restaurantId: input.restaurantId, isActive: true },
    include: { plans: true },
  });
  if (!service) return { ok: false, error: "Service not found or unavailable" };
  if (!service.isBookable) {
    return { ok: false, error: "This service is information-only and cannot be booked online" };
  }
  if (input.idempotencyKey) {
    const existing = await prisma.booking.findFirst({
      where: { restaurantId: input.restaurantId, idempotencyKey: input.idempotencyKey },
      select: { id: true },
    });
    if (existing) return { ok: true, bookingId: existing.id };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: input.restaurantId },
    select: {
      language: true,
      bookingsEnabled: true,
      plan: true,
      featureOverrides: true,
      limitOverrides: true,
      starNumber: true,
    },
  });
  const access = restaurant ? await getEffectiveAccess(restaurant) : null;
  const bookingNotificationLink =
    restaurant && access && isBookingOnlyMode(access, restaurant.bookingsEnabled)
      ? "/bookings-admin/bookings"
      : "/admin/bookings";

  let plan = null;
  if (input.planId) {
    plan = service.plans.find((p) => p.id === input.planId && p.isActive) ?? null;
    if (!plan) return { ok: false, error: "Selected plan is not available" };
  }

  // The plan is authoritative for duration and amount when one is selected.
  const durationMinutes = plan ? plan.durationMinutes : input.durationMinutes;
  const amount = plan ? plan.price : service.price;

  // Only explicit membership plans may span multiple days.
  if (!plan && durationMinutes > 1440) {
    return { ok: false, error: "Invalid slot" };
  }
  if (durationMinutes <= 0 || input.startMinutes < 0 || input.startMinutes >= 1440) {
    return { ok: false, error: "Invalid slot" };
  }
  const windowError = bookingWindowError({
    bookingDate: input.bookingDate,
    startMinutes: input.startMinutes,
    minimumAdvanceMinutes: service.minimumAdvanceMinutes + service.bookingCutoffMinutes,
    maximumAdvanceDays: service.maximumAdvanceDays,
  });
  if (windowError) return { ok: false, error: windowError };
  // Hourly / same-day services must fit inside the day. Multi-day membership
  // plans intentionally extend past the day boundary.
  if (durationMinutes <= 1440 && input.startMinutes + durationMinutes > 1440) {
    return { ok: false, error: "Invalid slot" };
  }
  // Custom start/end times must fall inside the service's bookable hours.
  // A full-day membership is exempt because it intentionally spans the day.
  if (
    durationMinutes < 1440 &&
    (input.startMinutes < service.openingMinutes ||
      input.startMinutes + durationMinutes > service.closingMinutes)
  ) {
    return {
      ok: false,
      error: `That time slot is not available. Please choose a custom time within the available slots (${minutesToLabel(service.openingMinutes)}–${minutesToLabel(service.closingMinutes)}).`,
    };
  }

  return prisma.$transaction(async (tx) => {
    // Serialize all reservations for this service. Multi-day reservations that
    // start on different dates can still overlap, so a per-day lock is unsafe.
    // $executeRaw, not $queryRaw: pg_advisory_xact_lock returns void and Prisma
    // cannot deserialize a void column from a raw SELECT.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking:${input.serviceId}`}))`;

    const transactionWindowError = bookingWindowError({ bookingDate: input.bookingDate, startMinutes: input.startMinutes });
    if (transactionWindowError) return { ok: false as const, error: transactionWindowError };

    {
      const existing = await tx.booking.findMany({
        where: {
          serviceId: input.serviceId,
          status: { in: ["PENDING", "ACCEPTED"] },
          bookingDate: { lte: input.bookingDate },
        },
        select: { bookingDate: true, startMinutes: true, durationMinutes: true, guests: true },
      });
      const capacityCheck = checkRangeCapacity({
        service,
        bookings: existing,
        bookingDate: input.bookingDate,
        startMinutes: input.startMinutes,
        durationMinutes,
        guests: input.guests ?? 1,
      });
      if (!capacityCheck.ok) return { ok: false as const, error: capacityCheck.error };
    }

    const booking = await tx.booking.create({
      data: {
        restaurantId: input.restaurantId,
        serviceId: input.serviceId,
        serviceName: service.name,
        tableSessionId: input.tableSessionId ?? null,
        customerId: input.customerId ?? null,
        source: input.source ?? "CUSTOMER",
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        note: input.note ?? null,
        bookingDate: input.bookingDate,
        startMinutes: input.startMinutes,
        durationMinutes,
        guests: input.guests ?? 1,
        planId: plan?.id ?? null,
        planName: plan?.name ?? null,
        amount,
        idempotencyKey: input.idempotencyKey?.trim() || null,
        selectedResourceId: input.selectedResourceId ?? null,
        seatNumbers: input.seatNumbers ?? [],
      },
      select: { id: true },
    });

    const lang = restaurant?.language ?? "EN";
    await createNotification(
      {
        restaurantId: input.restaurantId,
        type: "NEW_BOOKING",
        title: newBookingTitle(lang, input.contactName),
        message: newBookingMessage(
          lang,
          service.name,
          input.bookingDate,
          input.startMinutes,
          durationMinutes,
          input.guests,
          plan?.name
        ),
        link: bookingNotificationLink,
      },
      tx
    );

    return { ok: true as const, bookingId: booking.id };
  });
}

/**
 * Owner actions on a booking, with tenant isolation.
 *
 * Cancelled/rejected bookings record no revenue. Completing a booking records
 * the full amount by default; when a booking ends early the admin can choose
 * `chargeMode: "EARLY_DISCOUNT"` with `usedMinutes`, which discounts half of
 * the unused-time amount (see `quoteEarlyFinishDiscount`).
 */
export async function updateBookingStatus(
  bookingId: string,
  restaurantId: string,
  status: BookingStatus,
  options?: {
    chargeMode?: "FULL" | "EARLY_DISCOUNT";
    usedMinutes?: number;
    earlyCheckout?: boolean;
    actorId?: string;
    cancellationReason?: string;
  }
): Promise<{ ok: true; quote?: EarlyFinishQuote } | { ok: false; error: string }> {
  const allowed: Record<BookingStatus, BookingStatus[]> = {
    PENDING: ["ACCEPTED", "REJECTED", "CANCELLED"],
    ACCEPTED: ["CHECKED_IN", "IN_PROGRESS", "REJECTED", "COMPLETED", "CANCELLED", "NO_SHOW"],
    CHECKED_IN: ["IN_PROGRESS", "EARLY_CHECKOUT", "COMPLETED", "CANCELLED", "NO_SHOW"],
    IN_PROGRESS: ["EARLY_CHECKOUT", "COMPLETED", "CANCELLED", "NO_SHOW"],
    EARLY_CHECKOUT: [],
    NO_SHOW: [],
    REJECTED: [],
    COMPLETED: [],
    CANCELLED: [],
  };
  const existing = await prisma.booking.findFirst({
    where: { id: bookingId, restaurantId },
    select: {
      id: true,
      status: true,
      amount: true,
      bookingDate: true,
      startMinutes: true,
      durationMinutes: true,
    },
  });
  if (!existing) return { ok: false, error: "Booking not found" };
  if (existing.status === status) return { ok: false, error: "Booking is already in that status" };
  if (!allowed[existing.status].includes(status)) {
    return { ok: false, error: "Cannot move a booking to that status" };
  }

  if (status === "COMPLETED") {
    const now = new Date();
    const elapsedMinutes = bookingElapsedMinutes(existing.bookingDate, existing.startMinutes, now);
    const completionError = bookingCompletionError({
      bookingDate: existing.bookingDate,
      startMinutes: existing.startMinutes,
      durationMinutes: existing.durationMinutes,
      now,
      earlyCheckout: options?.earlyCheckout,
    });
    if (completionError) return { ok: false, error: completionError };
    const total = Number(existing.amount ?? 0);
    let quote: EarlyFinishQuote | null = null;
    if (options?.chargeMode === "EARLY_DISCOUNT") {
      quote = quoteEarlyFinishDiscount({
        totalAmount: total,
        durationMinutes: existing.durationMinutes,
        // The server clock is authoritative; never trust client supplied usage.
        usedMinutes: Math.min(existing.durationMinutes, Math.max(0, elapsedMinutes)),
      });
      if (!quote) {
        return { ok: false, error: "No early-finish discount applies to this booking." };
      }
    }
    const payable = quote ? quote.payableAmount : total;
    const paidAt = new Date();
    await prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: bookingId },
        data: {
          status,
          paidAt,
          chargedAmount: total > 0 ? payable : null,
          discountAmount: quote?.discountAmount ?? null,
          discountPercent: quote?.discountPercent ?? null,
        },
      });
      // A completed booking represents money collected at the counter; only
      // bookings with a priced plan/service contribute to revenue. Cancelled and
      // rejected bookings never create a Payment record.
      if (payable > 0) {
        await tx.payment.upsert({
          where: { bookingId },
          update: { amount: payable, paidAt, businessDate: businessDateOf(paidAt) },
          create: {
            restaurantId,
            type: "BOOKING",
            bookingId,
            amount: payable,
            paidAt,
            businessDate: businessDateOf(paidAt),
          },
        });
      }
    });
    return { ok: true, ...(quote ? { quote } : {}) };
  }

  if (status === "EARLY_CHECKOUT") {
    const now = new Date();
    const elapsedMinutes = bookingElapsedMinutes(existing.bookingDate, existing.startMinutes, now);
    if (elapsedMinutes <= 0) {
      return { ok: false, error: "Early checkout is available after the booking has started." };
    }
    await prisma.booking.update({
      where: { id: bookingId },
      data: {
        status: "EARLY_CHECKOUT",
        earlyCheckoutAt: now,
        earlyCheckoutBy: options?.actorId ?? null,
      },
    });
    return { ok: true };
  }

  if (status === "NO_SHOW") {
    await prisma.booking.update({
      where: { id: bookingId },
      data: { status: "NO_SHOW", noShowAt: new Date() },
    });
    return { ok: true };
  }

  if (status === "CANCELLED") {
    await prisma.booking.update({
      where: { id: bookingId },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelledBy: options?.actorId ?? null,
        cancelledReason: options?.cancellationReason?.trim() || null,
      },
    });
    return { ok: true };
  }

  await prisma.booking.update({ where: { id: bookingId }, data: { status } });
  return { ok: true };
}

export async function getAdminBookings(restaurantId: string, bookingDate?: string) {
  return prisma.booking.findMany({
    where: { restaurantId, ...(bookingDate ? { bookingDate } : {}) },
    orderBy: [{ bookingDate: "desc" }, { startMinutes: "asc" }, { createdAt: "asc" }],
    include: {
      service: { select: { name: true, type: true } },
      customer: { select: { name: true, phone: true } },
    },
    take: 500,
  });
}

/** Accepted bookings that haven't been marked paid/completed yet (all dates). */
export async function getAwaitingPaymentBookings(restaurantId: string) {
  return prisma.booking.findMany({
    where: { restaurantId, status: "ACCEPTED" },
    orderBy: [{ bookingDate: "asc" }, { startMinutes: "asc" }, { createdAt: "asc" }],
    include: {
      service: { select: { name: true, type: true } },
      customer: { select: { name: true, phone: true } },
    },
    take: 500,
  });
}

/** Bookings for the phone number presented by a customer. */
export async function getCustomerBookings(restaurantId: string, contactPhone: string) {
  return prisma.booking.findMany({
    where: { restaurantId, contactPhone },
    orderBy: [{ bookingDate: "desc" }, { startMinutes: "asc" }],
    include: { service: { select: { name: true, type: true } } },
    take: 20,
  });
}
