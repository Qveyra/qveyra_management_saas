import { NextResponse } from "next/server";
import { verifyRemoteCustomer } from "@/lib/remote-customer";
import { apiError, handleRouteError } from "@/lib/api";

/** Validate a stored verification token and return the registered customer's identity. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get("slug")?.trim() ?? "";
    const token = url.searchParams.get("token")?.trim() ?? "";
    const verified = await verifyRemoteCustomer(slug, token);
    if (!verified) return apiError("Customer verification is invalid or expired.", 401);
    return NextResponse.json({
      ok: true,
      verificationToken: token,
      customerName: verified.customer.name,
      customerPhone: verified.customer.phone,
      customerAddress: verified.customer.address,
      expiresAt: verified.expiresAt,
    });
  } catch (error) {
    return handleRouteError(error, { route: "GET /api/customer/identity/me" });
  }
}
