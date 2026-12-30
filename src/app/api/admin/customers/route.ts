import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";
import { z } from "zod";
import { phonesMatch } from "@/lib/phone";

async function scope(): Promise<{ restaurantId: string; error?: never } | { restaurantId?: never; error: NextResponse }> {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null } | undefined)?.restaurantId;
  if (!restaurantId) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const restaurant = await prisma.restaurant.findUnique({ where: { id: restaurantId }, select: { plan: true, featureOverrides: true, limitOverrides: true, starNumber: true, bookingsEnabled: true, accountType: true } });
  if (!restaurant) return { error: NextResponse.json({ error: "Business not found" }, { status: 404 }) };
  // Customer records are available to every business so the registered-customer
  // QR and walk-in attribution work for all account types.
  return { restaurantId };
}

function normalizePhone(value: string) {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  return `${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

async function hasDuplicatePhone(restaurantId: string, phone: string, exceptId?: string) {
  const digits = phone.replace(/\D/g, "");
  const tail = digits.length > 10 ? digits.slice(-10) : digits;
  const candidates = await prisma.businessCustomer.findMany({
    where: {
      restaurantId,
      ...(exceptId ? { id: { not: exceptId } } : {}),
      phone: { endsWith: tail },
    },
    select: { phone: true },
    take: 100,
  });
  return candidates.some((candidate) => phonesMatch(phone, candidate.phone));
}

const customerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(5).max(30),
  email: z.union([z.string().trim().email().max(254), z.literal("")]).optional(),
  address: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
  isActive: z.boolean().optional(),
});

export async function GET(request: Request) {
  const authScope = await scope();
  if (authScope.error) return authScope.error;
  const { searchParams } = new URL(request.url);
  const customerId = searchParams.get("id")?.trim();
  if (customerId) {
    const customer = await prisma.businessCustomer.findFirst({
      where: { id: customerId, restaurantId: authScope.restaurantId },
      include: {
        orders: {
          orderBy: { createdAt: "desc" },
          take: 50,
          include: { orderItems: true },
        },
        bookings: {
          orderBy: { createdAt: "desc" },
          take: 50,
          include: { service: { select: { name: true, type: true } } },
        },
      },
    });
    if (!customer) return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    return NextResponse.json(customer);
  }
  const search = searchParams.get("q")?.trim() ?? "";
  const customers = await prisma.businessCustomer.findMany({
    where: { restaurantId: authScope.restaurantId, ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" as const } }, { phone: { contains: normalizePhone(search) } }] } : {}) },
    orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: { _count: { select: { orders: true, bookings: true } } },
  });
  return NextResponse.json(customers);
}

export async function POST(request: Request) {
  const authScope = await scope();
  if (authScope.error) return authScope.error;
  const parsed = customerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a name and valid mobile number" }, { status: 400 });
  const phone = normalizePhone(parsed.data.phone);
  if (phone.replace(/\D/g, "").length < 7) return NextResponse.json({ error: "Enter a valid mobile number" }, { status: 400 });
  if (await hasDuplicatePhone(authScope.restaurantId!, phone)) {
    return NextResponse.json({ error: "That mobile number is already registered for this business" }, { status: 409 });
  }
  try {
    const customer = await prisma.businessCustomer.create({ data: { restaurantId: authScope.restaurantId!, name: parsed.data.name, phone, email: parsed.data.email || null, address: parsed.data.address || null, notes: parsed.data.notes || null }, include: { _count: { select: { orders: true, bookings: true } } } });
    return NextResponse.json(customer, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return NextResponse.json({ error: "That mobile number is already registered for this business" }, { status: 409 });
    throw error;
  }
}

export async function PATCH(request: Request) {
  const authScope = await scope();
  if (authScope.error) return authScope.error;
  const body = await request.json().catch(() => null);
  const id = z.string().min(1).safeParse(body?.id);
  const parsed = customerSchema.safeParse(body?.customer);
  if (!id.success || !parsed.success) return NextResponse.json({ error: "Invalid customer details" }, { status: 400 });
  const phone = normalizePhone(parsed.data.phone);
  if (phone.replace(/\D/g, "").length < 7) return NextResponse.json({ error: "Enter a valid mobile number" }, { status: 400 });
  if (await hasDuplicatePhone(authScope.restaurantId!, phone, id.data)) {
    return NextResponse.json({ error: "That mobile number is already registered for this business" }, { status: 409 });
  }
  try {
    const result = await prisma.businessCustomer.updateMany({ where: { id: id.data, restaurantId: authScope.restaurantId }, data: { name: parsed.data.name, phone, email: parsed.data.email || null, address: parsed.data.address || null, notes: parsed.data.notes || null, ...(parsed.data.isActive === undefined ? {} : { isActive: parsed.data.isActive }) } });
    if (!result.count) return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    const customer = await prisma.businessCustomer.findFirst({ where: { id: id.data, restaurantId: authScope.restaurantId }, include: { _count: { select: { orders: true, bookings: true } } } });
    return NextResponse.json(customer);
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return NextResponse.json({ error: "That mobile number is already registered for this business" }, { status: 409 });
    throw error;
  }
}
