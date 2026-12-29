import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiError, handleRouteError, readJson } from "@/lib/api";
import { clientIp, rateLimitAsync } from "@/lib/rate-limit";

const verifySchema = z.object({
  slug: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(7).max(30),
  code: z.string().regex(/^\d{6}$/),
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

export async function POST(req: Request) {
  try {
    if (!(await rateLimitAsync(`customer-otp-verify:${clientIp(req)}`, 10, 10 * 60_000))) {
      return apiError("Too many verification attempts. Try again later.", 429);
    }
    const parsed = await readJson(req, verifySchema);
    if (!parsed.ok) return parsed.response;
    const phone = normalizePhone(parsed.data.phone);
    const restaurant = await prisma.restaurant.findFirst({
      where: { slug: parsed.data.slug, isActive: true },
      select: { id: true },
    });
    if (!restaurant) return apiError("Business is unavailable.", 404);

    const challenge = await prisma.customerVerification.findFirst({
      where: { restaurantId: restaurant.id, phone, codeExpiresAt: { gt: new Date() }, attempts: { lt: 5 } },
      orderBy: { createdAt: "desc" },
    });
    if (!challenge) return apiError("Invalid or expired verification code.", 400);

    const supplied = Buffer.from(hashSecret(parsed.data.code));
    const expected = Buffer.from(challenge.codeHash);
    const matches = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
    if (!matches) {
      await prisma.customerVerification.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      return apiError("Invalid or expired verification code.", 400);
    }

    const customer = await prisma.businessCustomer.findFirst({
      where: { id: challenge.verifiedCustomerId ?? undefined, restaurantId: restaurant.id, phone, isActive: true },
    });
    // The request step cannot be used to infer a customer. Resolve it again only after code success.
    const resolvedCustomer = customer ?? await prisma.businessCustomer.findFirst({
      where: { restaurantId: restaurant.id, phone, isActive: true },
      select: { id: true, name: true },
    });
    if (!resolvedCustomer) {
      return apiError("Your mobile number is not registered with this business. Please contact the business to register as a customer.", 403);
    }

    const token = crypto.randomBytes(32).toString("base64url");
    await prisma.customerVerification.update({
      where: { id: challenge.id },
      data: {
        verifiedCustomerId: resolvedCustomer.id,
        verifiedTokenHash: hashSecret(token),
        verifiedAt: new Date(),
        verificationExpiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });
    return NextResponse.json({ ok: true, verificationToken: token, customerName: resolvedCustomer.name });
  } catch (error) {
    return handleRouteError(error, { route: "POST /api/customer/identity/verify" });
  }
}
