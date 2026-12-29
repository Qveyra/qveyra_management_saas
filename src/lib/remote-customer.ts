import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";

function hashSecret(value: string) {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? "development-customer-verification";
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export async function verifyRemoteCustomer(slug: string, verificationToken: string) {
  if (!slug || !verificationToken) return null;
  const restaurant = await prisma.restaurant.findFirst({
    where: { slug, isActive: true },
    select: { id: true },
  });
  if (!restaurant) return null;
  const verification = await prisma.customerVerification.findFirst({
    where: {
      restaurantId: restaurant.id,
      verifiedTokenHash: hashSecret(verificationToken),
      verificationExpiresAt: { gt: new Date() },
    },
  });
  if (!verification?.verifiedCustomerId) return null;
  const customer = await prisma.businessCustomer.findFirst({
    where: {
      id: verification.verifiedCustomerId,
      restaurantId: restaurant.id,
      phone: verification.phone,
      isActive: true,
    },
  });
  if (!customer) return null;
  return { restaurantId: restaurant.id, customer };
}
