import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { ACTIVE_BOOKING_STATUSES } from "@/lib/db";
import { readJson } from "@/lib/api";

const createResourceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  capacity: z.coerce.number().int().min(1).max(500).default(2),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().optional(),
});

const patchResourceSchema = z.object({
  resourceId: z.string().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  capacity: z.coerce.number().int().min(1).max(500).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.coerce.number().int().optional(),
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
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/booking-services");
  if (denied) return denied;

  const { id } = await params;
  const service = await prisma.bookableService.findFirst({
    where: { id, restaurantId },
    select: { id: true },
  });
  if (!service) return NextResponse.json({ error: "Service not found" }, { status: 404 });

  const resources = await prisma.bookingResource.findMany({
    where: { serviceId: id, restaurantId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: { _count: { select: { bookings: true } } },
  });
  return NextResponse.json(resources);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/booking-services");
  if (denied) return denied;

  const { id } = await params;
  const service = await prisma.bookableService.findFirst({
    where: { id, restaurantId },
    select: { id: true },
  });
  if (!service) return NextResponse.json({ error: "Service not found" }, { status: 404 });

  const parsed = await readJson(req, createResourceSchema);
  if (!parsed.ok) return parsed.response;

  const duplicate = await prisma.bookingResource.findFirst({
    where: { serviceId: id, name: parsed.data.name },
    select: { id: true },
  });
  if (duplicate) {
    return NextResponse.json({ error: `"${parsed.data.name}" already exists on this service.` }, { status: 409 });
  }

  const count = await prisma.bookingResource.count({ where: { serviceId: id } });
  const resource = await prisma.bookingResource.create({
    data: {
      restaurantId,
      serviceId: id,
      name: parsed.data.name,
      capacity: parsed.data.capacity,
      isActive: parsed.data.isActive,
      sortOrder: parsed.data.sortOrder ?? count,
    },
  });
  return NextResponse.json(resource, { status: 201 });
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/booking-services");
  if (denied) return denied;

  const { id } = await params;
  const parsed = await readJson(req, patchResourceSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await prisma.bookingResource.findFirst({
    where: { id: parsed.data.resourceId, serviceId: id, restaurantId },
  });
  if (!existing) return NextResponse.json({ error: "Resource not found" }, { status: 404 });

  if (parsed.data.name && parsed.data.name !== existing.name) {
    const duplicate = await prisma.bookingResource.findFirst({
      where: { serviceId: id, name: parsed.data.name, id: { not: existing.id } },
      select: { id: true },
    });
    if (duplicate) {
      return NextResponse.json({ error: `"${parsed.data.name}" already exists on this service.` }, { status: 409 });
    }
  }

  const updated = await prisma.bookingResource.update({
    where: { id: existing.id },
    data: {
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.capacity !== undefined ? { capacity: parsed.data.capacity } : {}),
      ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
    },
  });
  return NextResponse.json(updated);
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await enforceAdminApiFeature(restaurantId, "/api/admin/booking-services");
  if (denied) return denied;

  const { id } = await params;
  const resourceId = new URL(req.url).searchParams.get("resourceId");
  if (!resourceId) return NextResponse.json({ error: "resourceId is required" }, { status: 400 });

  const existing = await prisma.bookingResource.findFirst({
    where: { id: resourceId, serviceId: id, restaurantId },
  });
  if (!existing) return NextResponse.json({ error: "Resource not found" }, { status: 404 });

  const activeBookings = await prisma.booking.count({
    where: { selectedResourceId: resourceId, status: { in: ACTIVE_BOOKING_STATUSES } },
  });
  if (activeBookings > 0) {
    return NextResponse.json(
      { error: "This resource has active bookings. Disable it or reschedule those bookings first." },
      { status: 400 }
    );
  }

  await prisma.bookingResource.delete({ where: { id: resourceId } });
  return NextResponse.json({ success: true });
}
