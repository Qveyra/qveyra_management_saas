import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";
import { hasValidPhoneLength, normalizePhone, phonesMatch } from "@/lib/phone";
import { hashCustomerSecret, safeEqualHex } from "@/lib/customer-otp";
import { isRestaurantOperational } from "@/lib/plans";
import { CUSTOMER_VERIFICATION_TTL_MS } from "@/lib/customer-identity";

const verifySchema = z.object({
  slug: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(7).max(30),
  code: z.string().regex(/^\d{6}$/),
});

const VERIFICATION_TTL_MS = CUSTOMER_VERIFICATION_TTL_MS;

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`customer-otp-verify:${clientIp(req)}`, 15, 10 * 60_000))) {
      return apiError("Too many verification attempts. Try again later.", 429);
    }
    const parsed = await readJson(req, verifySchema);
    if (!parsed.ok) return parsed.response;
    const phone = normalizePhone(parsed.data.phone);
    if (!hasValidPhoneLength(phone)) return apiError("Enter a valid mobile number.", 400);

    const restaurant = await prisma.restaurant.findFirst({
      where: { slug: parsed.data.slug },
      select: {
        id: true,
        name: true,
        isActive: true,
        subscriptionStatus: true,
        subscriptionExpiresAt: true,
        neverExpires: true,
        autoOff: true,
      },
    });
    if (!restaurant || !isRestaurantOperational(restaurant)) return apiError("Business is unavailable.", 404);
    if (!(await rateLimitAsync(`customer-otp-verify-phone:${restaurant.id}:${phone}`, 10, 10 * 60_000))) {
      return apiError("Too many verification attempts for this number. Try again later.", 429);
    }

    const challenge = await prisma.customerVerification.findFirst({
      where: { restaurantId: restaurant.id, phone, codeExpiresAt: { gt: new Date() }, attempts: { lt: 5 } },
      orderBy: { createdAt: "desc" },
    });
    if (!challenge) return apiError("Invalid or expired verification code.", 400);

    const matches = safeEqualHex(hashCustomerSecret(parsed.data.code), challenge.codeHash);
    if (!matches) {
      await prisma.customerVerification.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      return apiError("Invalid or expired verification code.", 400);
    }

    const customers = await prisma.businessCustomer.findMany({
      where: { restaurantId: restaurant.id, isActive: true },
      take: 5000,
    });
    const resolvedCustomer = customers.find((c) => phonesMatch(phone, c.phone));
    if (!resolvedCustomer) {
      return apiError("Your mobile number is not registered with this business. Please contact the business to register as a customer.", 403);
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    // Consume the code immediately so it cannot be replayed for new tokens.
    await prisma.customerVerification.update({
      where: { id: challenge.id },
      data: {
        verifiedCustomerId: resolvedCustomer.id,
        verifiedTokenHash: hashCustomerSecret(token),
        verifiedAt: now,
        codeExpiresAt: now,
        verificationExpiresAt: new Date(now.getTime() + VERIFICATION_TTL_MS),
      },
    });
    return NextResponse.json({
      ok: true,
      verificationToken: token,
      customerName: resolvedCustomer.name,
      customerPhone: resolvedCustomer.phone,
      customerAddress: resolvedCustomer.address,
      expiresAt: new Date(now.getTime() + VERIFICATION_TTL_MS).toISOString(),
    });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/identity/verify" });
  }
}
