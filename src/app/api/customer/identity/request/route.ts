import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

const requestSchema = z.object({
  slug: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(7).max(30),
});

function normalizePhone(value: string) {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, "");
  return `${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

function hashSecret(value: string) {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? "development-customer-verification";
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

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
    if (!(await rateLimitAsync(`customer-otp-request:${clientIp(req)}`, 5, 10 * 60_000))) {
      return apiError("Too many verification attempts. Try again later.", 429);
    }
    const parsed = await readJson(req, requestSchema);
    if (!parsed.ok) return parsed.response;
    const phone = normalizePhone(parsed.data.phone);
    if (phone.replace(/\D/g, "").length < 7) {
      return apiError("Enter a valid mobile number.", 400);
    }

    const restaurant = await prisma.restaurant.findFirst({
      where: { slug: parsed.data.slug, isActive: true },
      select: { id: true },
    });
    if (!restaurant) return apiError("Business is unavailable.", 404);

    const customer = await prisma.businessCustomer.findFirst({
      where: { restaurantId: restaurant.id, phone, isActive: true },
      select: { id: true },
    });
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    await prisma.customerVerification.create({
      data: {
        restaurantId: restaurant.id,
        phone,
        codeHash: hashSecret(code),
        codeExpiresAt: new Date(Date.now() + 10 * 60_000),
        attempts: 0,
      },
    });

    if (customer) {
      const delivered = await sendTwilioOtp(phone, code);
      if (!delivered && process.env.NODE_ENV !== "production") {
        return NextResponse.json({ ok: true, delivery: "development", developmentCode: code });
      }
      if (!delivered) return apiError("Verification delivery is unavailable.", 503);
    }

    // Deliberately identical for registered, inactive, and unknown numbers.
    return NextResponse.json({ ok: true });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/identity/request" });
  }
}
