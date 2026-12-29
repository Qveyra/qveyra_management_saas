import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { closeSessionWithPayment } from "@/lib/db";
import { enforceAdminApiFeature } from "@/lib/admin-api-guard";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const session = await auth();
  const restaurantId = (session?.user as { restaurantId?: string | null })?.restaurantId;
  if (!restaurantId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const featureDenied = await enforceAdminApiFeature(restaurantId, "/api/admin/sessions/[sessionId]/close");
  if (featureDenied) return featureDenied;

  const { sessionId } = await params;
  const body = await req.json().catch(() => null) as { confirmPayment?: unknown; method?: unknown } | null;
  if (body?.confirmPayment !== true) {
    return NextResponse.json({ error: "Confirm that the outstanding bill has been paid before checkout." }, { status: 400 });
  }
  const method = body.method ?? "CASH";
  if (method !== "CASH" && method !== "CARD" && method !== "ONLINE" && method !== "OTHER") {
    return NextResponse.json({ error: "Choose a supported payment method." }, { status: 400 });
  }

  const result = await closeSessionWithPayment(sessionId, restaurantId, true, method);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.error === "Session not found" ? 404 : 409 });

  return NextResponse.json({ success: true });
}
