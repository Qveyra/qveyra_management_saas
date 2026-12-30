import { prisma } from "@/lib/prisma";
import { hashCustomerSecret } from "@/lib/customer-otp";
import { phonesMatch } from "@/lib/phone";

export async function verifyRemoteCustomer(slug: string, verificationToken: string) {
  if (!slug || !verificationToken) return null;
  const restaurant = await prisma.restaurant.findFirst({
    where: { slug, isActive: true },
    select: { id: true },
  });
  if (!restaurant) return null;
  const now = new Date();
  const verification = await prisma.customerVerification.findFirst({
    where: {
      restaurantId: restaurant.id,
      verifiedTokenHash: hashCustomerSecret(verificationToken),
      verificationExpiresAt: { gt: now },
      // A verified challenge has its one-time code consumed.
      codeExpiresAt: { lte: now },
    },
  });
  if (!verification?.verifiedCustomerId) return null;
  const customer = await prisma.businessCustomer.findFirst({
    where: {
      id: verification.verifiedCustomerId,
      restaurantId: restaurant.id,
      isActive: true,
    },
  });
  if (!customer || !phonesMatch(verification.phone, customer.phone)) return null;
  return { restaurantId: restaurant.id, customer, expiresAt: verification.verificationExpiresAt };
}
