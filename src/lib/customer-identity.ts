import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashCustomerSecret } from "@/lib/customer-otp";
import { normalizePhone, phonesMatch } from "@/lib/phone";

/** How long a verified customer stays signed in on the customer QR page. */
export const CUSTOMER_VERIFICATION_TTL_MS = 30 * 60_000;

/**
 * SMS delivery is optional. When Twilio credentials are present, customers
 * verify with a one-time code. Without them the QR flow still works by looking
 * the entered mobile number up in the business's registered customers — the
 * owner registers the name + number from "Our Customers", and the number is the
 * identity used on every order/booking.
 */
export function isOtpDeliveryConfigured(): boolean {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_FROM_NUMBER
  );
}

export interface RegisteredCustomer {
  id: string;
  name: string;
  phone: string;
  address: string | null;
}

/**
 * Find the active registered customer whose number matches. Accepts local
 * 10-digit numbers when the stored value has a country prefix and vice-versa.
 */
export async function findRegisteredCustomer(
  restaurantId: string,
  phone: string
): Promise<RegisteredCustomer | null> {
  const normalized = normalizePhone(phone);
  const customers = await prisma.businessCustomer.findMany({
    where: { restaurantId, isActive: true },
    select: { id: true, name: true, phone: true, address: true },
    take: 5000,
  });
  return customers.find((customer) => phonesMatch(normalized, customer.phone)) ?? null;
}

/**
 * Save a walk-in customer's name + number into the business's registered
 * customer list. Used when a table-session guest (or staff) provides both, so
 * that guest is tracked and can use the registered-customer QR later.
 * Existing registrations are never overwritten; only missing ones are created.
 */
export async function registerCustomerFromContact(input: {
  restaurantId: string;
  name?: string | null;
  phone?: string | null;
}): Promise<RegisteredCustomer | null> {
  const name = input.name?.trim();
  const rawPhone = input.phone?.trim();
  if (!name || !rawPhone) return null;
  const phone = normalizePhone(rawPhone);
  const existing = await findRegisteredCustomer(input.restaurantId, phone);
  if (existing) return existing;
  try {
    return await prisma.businessCustomer.create({
      data: {
        restaurantId: input.restaurantId,
        name,
        phone,
        notes: "Added from a table session",
      },
      select: { id: true, name: true, phone: true, address: true },
    });
  } catch {
    // Concurrent registration for the same number: use the existing record.
    return findRegisteredCustomer(input.restaurantId, phone);
  }
}

/**
 * Create a verified-customer token linked to a registered BusinessCustomer.
 * Stored hashed; only the returned plaintext token is sent to the browser.
 */
export async function issueCustomerVerification(input: {
  restaurantId: string;
  customerId: string;
  phone: string;
  now?: Date;
}): Promise<{ token: string; expiresAt: Date }> {
  const now = input.now ?? new Date();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + CUSTOMER_VERIFICATION_TTL_MS);
  await prisma.customerVerification.create({
    data: {
      restaurantId: input.restaurantId,
      phone: normalizePhone(input.phone),
      // The column is required; this flow never accepts a code. The value is
      // unreachable because the challenge is created already consumed.
      codeHash: hashCustomerSecret(token),
      verifiedCustomerId: input.customerId,
      verifiedTokenHash: hashCustomerSecret(token),
      verifiedAt: now,
      // Mark the one-time code as consumed: there is no code in this flow.
      codeExpiresAt: now,
      verificationExpiresAt: expiresAt,
    },
  });
  return { token, expiresAt };
}
