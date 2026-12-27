import bcrypt from "bcryptjs";
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const SCRYPT_PREFIX = "scrypt$";

function scryptAsync(password: string, salt: Buffer, keyLen: number, opts: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keyLen, opts, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
}

/**
 * Hash a password for storage.
 *
 * Prefers Argon2id when the Node runtime exposes crypto.argon2 (Node 24+).
 * Falls back to scrypt (built-in, strong) so the app works on Node 20/22 too.
 * New hashes never use bcrypt.
 */
export async function hashPassword(plain: string): Promise<string> {
  // Prefer Argon2id via Node's built-in crypto when available.
  try {
    const cryptoAny = await import("node:crypto") as unknown as Record<string, unknown>;
    const argon2 = cryptoAny.argon2 as undefined | ((algorithm: string, options: Record<string, unknown>) => Promise<Buffer>);
    if (typeof argon2 === "function") {
      const nonce = randomBytes(16);
      const derived = await argon2("argon2id", {
        message: Buffer.from(plain, "utf8"),
        nonce,
        parallelism: 1,
        tagLength: 32,
        memory: 19456, // 19 MiB
        passes: 2,
      });
      // Encode as a standard-ish PHC-like string for our own verification.
      return `$argon2id$v=19$m=19456,t=2,p=1$${nonce.toString("base64")}$${Buffer.from(derived).toString("base64")}`;
    }
  } catch {
    // fall through to scrypt
  }

  const N = 16384;
  const r = 8;
  const p = 1;
  const keyLen = 64;
  const salt = randomBytes(16);
  const derived = await scryptAsync(plain, salt, keyLen, { N, r, p });
  return `${SCRYPT_PREFIX}${N}$${r}$${p}$${keyLen}$${salt.toString("base64")}$${derived.toString("base64")}`;
}

/** Verify a password against a stored hash. Supports Argon2id/scrypt and legacy bcrypt. */
export async function verifyPassword(plain: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;

  // Legacy bcrypt hashes ($2a$/$2b$/$2y$)
  if (/^\$2[aby]\$/.test(storedHash)) {
    return bcrypt.compare(plain, storedHash);
  }

  // Our Argon2id format: $argon2id$v=19$m=19456,t=2,p=1$<nonceB64>$<hashB64>
  if (storedHash.startsWith("$argon2id$")) {
    try {
      const parts = storedHash.split("$");
      // ["", "argon2id", "v=19", "m=19456,t=2,p=1", "<nonce>", "<hash>"]
      if (parts.length !== 6) return false;
      const params = parts[3];
      const nonceB64 = parts[4];
      const hashB64 = parts[5];
      const m = Number(/m=(\d+)/.exec(params)?.[1] ?? 19456);
      const t = Number(/t=(\d+)/.exec(params)?.[1] ?? 2);
      const p = Number(/p=(\d+)/.exec(params)?.[1] ?? 1);
      const nonce = Buffer.from(nonceB64, "base64");
      const expected = Buffer.from(hashB64, "base64");

      const cryptoAny = await import("node:crypto") as unknown as Record<string, unknown>;
      const argon2 = cryptoAny.argon2 as undefined | ((algorithm: string, options: Record<string, unknown>) => Promise<Buffer>);
      if (typeof argon2 === "function") {
        const actual = Buffer.from(
          await argon2("argon2id", {
            message: Buffer.from(plain, "utf8"),
            nonce,
            parallelism: p,
            tagLength: expected.length,
            memory: m,
            passes: t,
          })
        );
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      }

      // Runtime can't verify argon2id; fail closed.
      return false;
    } catch {
      return false;
    }
  }

  // scrypt format: scrypt$N$r$p$keyLen$saltB64$hashB64
  if (storedHash.startsWith(SCRYPT_PREFIX)) {
    try {
      const parts = storedHash.split("$");
      if (parts.length !== 7) return false;
      const [, n, r, p, keyLen, saltB64, hashB64] = parts;
      const N = Number(n);
      const rr = Number(r);
      const pp = Number(p);
      const kl = Number(keyLen);
      if (![N, rr, pp, kl].every((v) => Number.isFinite(v) && v > 0)) return false;
      const salt = Buffer.from(saltB64, "base64");
      const expected = Buffer.from(hashB64, "base64");
      const actual = await scryptAsync(plain, salt, kl, { N, r: rr, p: pp });
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  return false;
}

/** True when a hash should be upgraded after a successful login. */
export function needsPasswordRehash(storedHash: string): boolean {
  if (!storedHash) return false;
  // Upgrade legacy bcrypt always.
  if (/^\$2[aby]\$/.test(storedHash)) return true;
  // Upgrade scrypt to argon2id only when argon2id is available on this runtime.
  // (We can't know synchronously; treat scrypt as acceptable.)
  return false;
}
