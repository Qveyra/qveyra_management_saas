import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { updateBookingStatus } from "@/lib/db";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";
import { apiError, handleRouteError, readJson } from "@/lib/api";

const statusSchema = z.object({
  status: z.enum(["ACCEPTED", "CHECKED_IN", "IN_PROGRESS", "EARLY_CHECKOUT", "NO_SHOW", "REJECTED", "CANCELLED", "COMPLETED"]),
  // Optional early-finish billing choice and payment method when completing a booking.
  chargeMode: z.enum(["FULL", "EARLY_DISCOUNT"]).optional(),
  usedMinutes: z.number().int().min(0).max(1440).optional(),
  earlyCheckout: z.boolean().optional(),
  paymentMethod: z.enum(["CASH", "CARD", "ONLINE", "OTHER"]).optional(),
  cancellationReason: z.string().trim().max(500).optional(),
}).superRefine((value, ctx) => {
  if (value.chargeMode === "EARLY_DISCOUNT" && value.usedMinutes === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["usedMinutes"],
      message: "usedMinutes is required for an early-finish discount",
    });
  }
});

async function getRestaurantId(): Promise<string | null> {
  const session = await auth();
  return (session?.user as { restaurantId?: string | null })?.restaurantId ?? null;
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  const restaurantId = await getRestaurantId();
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/bookings/[id]/status");
  if (featureDenied) return featureDenied;
  const { id } = await params;

  try {
    const parsed = await readJson(req, statusSchema);
    if (!parsed.ok) return parsed.response;

    const result = await updateBookingStatus(id, restaurantId, parsed.data.status, {
      chargeMode: parsed.data.chargeMode,
      usedMinutes: parsed.data.usedMinutes,
      earlyCheckout: parsed.data.earlyCheckout,
      paymentMethod: parsed.data.paymentMethod,
      actorId: (session?.user as { id?: string } | undefined)?.id,
      cancellationReason: parsed.data.cancellationReason,
    });
    if (!result.ok) return apiError(result.error, 400);
    return NextResponse.json({ success: true, quote: result.quote ?? null });
  } catch (error) {
    return handleRouteError(error, { route: "PATCH /api/admin/bookings/[id]/status" });
  }
}
