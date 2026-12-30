import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";
import { hasValidPhoneLength, normalizePhone, toDialablePhone } from "@/lib/phone";
import { hashCustomerSecret } from "@/lib/customer-otp";
import { isRestaurantOperational } from "@/lib/plans";
import {
  findRegisteredCustomer,
  isOtpDeliveryConfigured,
  issueCustomerVerification,
} from "@/lib/customer-identity";

const requestSchema = z.object({
  slug: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(7).max(30),
});

async function sendTwilioOtp(phone: string, code: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) return false;
  const body = new URLSearchParams({ To: phone, From: from, Body: `Your Qveyra verification code is ${code}. It expires in 10 minutes.` });
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  return response.ok;
}

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`customer-otp-request:${clientIp(req)}`, 12, 10 * 60_000))) {
      return apiError("Too many verification attempts. Try again later.", 429);
    }
    const parsed = await readJson(req, requestSchema);
    if (!parsed.ok) return parsed.response;
    const phone = normalizePhone(parsed.data.phone);
    if (!hasValidPhoneLength(phone)) {
      return apiError("Enter a valid mobile number.", 400);
    }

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

    if (!(await rateLimitAsync(`customer-otp-phone:${restaurant.id}:${phone}`, 5, 10 * 60_000))) {
      return apiError("Too many verification attempts for this number. Try again later.", 429);
    }

    // Resolve the registered customer by digits, allowing local numbers to
    // match the same number registered with a country prefix.
    const customer = await findRegisteredCustomer(restaurant.id, phone);

    // No SMS provider configured: verify by registered-number lookup so the
    // customer QR works out of the box. The owner controls who is registered.
    if (!isOtpDeliveryConfigured()) {
      if (!customer) {
        return NextResponse.json({
          ok: true,
          mode: "lookup",
          registered: false,
          message: "That mobile number is not registered with this business yet.",
        });
      }
      const issued = await issueCustomerVerification({
        restaurantId: restaurant.id,
        customerId: customer.id,
        phone,
      });
      return NextResponse.json({
        ok: true,
        mode: "lookup",
        registered: true,
        verificationToken: issued.token,
        customerName: customer.name,
        customerPhone: customer.phone,
        customerAddress: customer.address,
        expiresAt: issued.expiresAt.toISOString(),
      });
    }

    const now = new Date();
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    // Invalidate older codes for this number so a stale challenge can never be
    // used to bypass the 5-attempt limit on the newest code.
    await prisma.customerVerification.updateMany({
      where: { restaurantId: restaurant.id, phone, codeExpiresAt: { gt: now } },
      data: { codeExpiresAt: now },
    });
    await prisma.customerVerification.create({
      data: {
        restaurantId: restaurant.id,
        phone,
        codeHash: hashCustomerSecret(code),
        codeExpiresAt: new Date(now.getTime() + 10 * 60_000),
        attempts: 0,
      },
    });

    if (customer) {
      const delivered = await sendTwilioOtp(toDialablePhone(customer.phone), code);
      if (!delivered && process.env.NODE_ENV !== "production") {
        return NextResponse.json({ ok: true, mode: "otp", delivery: "development", developmentCode: code });
      }
      if (!delivered) return apiError("Verification delivery is unavailable.", 503);
    }

    // Deliberately identical for registered, inactive, and unknown numbers.
    return NextResponse.json({ ok: true, mode: "otp" });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/identity/request" });
  }
}
