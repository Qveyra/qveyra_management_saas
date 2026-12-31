import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { rescheduleBooking } from "@/lib/db";
import { apiError, handleRouteError, readJson } from "@/lib/api";

const rescheduleSchema = z.object({
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startMinutes: z.coerce.number().int().min(0).max(1439),
  durationMinutes: z.coerce.number().int().min(15).max(525600),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endMinutes: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  guests: z.coerce.number().int().min(1).max(500).optional(),
  selectedResourceId: z.string().nullable().optional(),
  seatNumbers: z.array(z.string().trim().min(1).max(20)).max(100).optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

async function getRestaurantId(): Promise<string | null> {
  const session = await auth();
  return (session?.user as { restaurantId?: string | null })?.restaurantId ?? null;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/bookings/[id]");
  if (denied) return denied;

  const { id } = await params;
  const booking = await prisma.booking.findFirst({
    where: { id, restaurantId },
    include: {
      service: { select: { id: true, name: true, type: true, bookingModel: true } },
      customer: { select: { id: true, name: true, phone: true, email: true, address: true } },
      selectedResource: { select: { id: true, name: true } },
      payment: { select: { id: true, amount: true, method: true, paidAt: true } },
    },
  });
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });
  return NextResponse.json(booking);
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/bookings/[id]");
  if (denied) return denied;

  const { id } = await params;
  try {
    const parsed = await readJson(req, rescheduleSchema);
    if (!parsed.ok) return parsed.response;

    const result = await rescheduleBooking({
      bookingId: id,
      restaurantId,
      ...parsed.data,
    });
    if (!result.ok) return apiError(result.error, 409);

    const updated = await prisma.booking.findFirst({
      where: { id, restaurantId },
      include: {
        service: { select: { name: true, type: true, bookingModel: true } },
        customer: { select: { id: true, name: true, phone: true } },
        selectedResource: { select: { id: true, name: true } },
        payment: { select: { id: true, amount: true, method: true, paidAt: true } },
      },
    });
    return NextResponse.json(updated);
  } catch (error) {
    return handleRouteError(error, { route: "PATCH /api/admin/bookings/[id]" });
  }
}
