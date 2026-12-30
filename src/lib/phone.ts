/**
 * Shared mobile-number normalization for registered customers, OTP challenges
 * and optional table-session contact details.
 *
 * Digits are the identity; a leading "+" is preserved for display/E.164.
 * `phonesMatch` additionally accepts a local 10-digit number when the stored
 * number is the same 10-digit number with a country prefix (e.g. +97798...).
 */

export function normalizePhone(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  const digits = trimmed.replace(/\D/g, "");
  return `${trimmed.startsWith("+") ? "+" : ""}${digits}`;
}

export function hasValidPhoneLength(phone: string): boolean {
  return phone.replace(/\D/g, "").length >= 7 && phone.replace(/\D/g, "").length <= 15;
}

export function phonesMatch(candidate: string | null | undefined, stored: string | null | undefined): boolean {
  const a = normalizePhone(candidate).replace(/\D/g, "");
  const b = normalizePhone(stored).replace(/\D/g, "");
  if (!a || !b) return false;
  if (a === b) return true;
  // Local 10-digit number vs stored country-prefixed number (+977 98... etc.).
  if (a.length === 10 && b.length > 10 && b.endsWith(a)) return true;
  if (b.length === 10 && a.length > 10 && a.endsWith(b)) return true;
  return false;
}

/**
 * Convert a stored local number into E.164 form for SMS providers. Numbers
 * already written with a leading "+" are returned unchanged. A bare 10-digit
 * number uses DEFAULT_PHONE_COUNTRY_CODE (defaults to Nepal, +977).
 */
export function toDialablePhone(
  value: string | null | undefined,
  defaultCountryCode = process.env.DEFAULT_PHONE_COUNTRY_CODE ?? "+977"
): string {
  const normalized = normalizePhone(value);
  if (normalized.startsWith("+")) return normalized;
  const digits = normalized.replace(/\D/g, "");
  const countryCode = defaultCountryCode.startsWith("+") ? defaultCountryCode : `+${defaultCountryCode}`;
  return digits.length === 10 ? `${countryCode}${digits}` : normalized;
}
