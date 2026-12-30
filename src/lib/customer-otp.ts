import crypto from "node:crypto";

/** Shared HMAC key for OTP codes and verified customer tokens. */
const OTP_SECRET_FALLBACK = "development-customer-verification";

export function hashCustomerSecret(value: string): string {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? OTP_SECRET_FALLBACK;
  return crypto.createHmac("sha256", secret).update(value).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
