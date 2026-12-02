import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for secrets stored in Supabase.
 *
 * Format: v1:<iv b64url>:<auth tag b64url>:<ciphertext b64url>
 *  - 12-byte random IV per encryption
 *  - 16-byte auth tag (tamper detection)
 *  - optional AAD binds a ciphertext to its row (e.g. "integration:<uuid>"),
 *    so a ciphertext copied into another row will fail to decrypt.
 */

const VERSION = "v1";
const ALGO = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

let cachedKey: Buffer | null = null;

function loadKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error("APP_ENCRYPTION_KEY is not set. Generate one (see .env.example).");
  }
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    key = Buffer.from(raw, "base64");
  }
  if (key.length !== 32) {
    throw new Error(
      `APP_ENCRYPTION_KEY must decode to exactly 32 bytes (got ${key.length}). Use 64 hex chars or base64 of 32 random bytes.`,
    );
  }
  cachedKey = key;
  return key;
}

export function encryptString(plaintext: string, aad?: string): string {
  const key = loadKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: TAG_BYTES });
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
}

export function decryptString(payload: string, aad?: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Unsupported ciphertext format");
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Malformed ciphertext");
  }
  const decipher = createDecipheriv(ALGO, loadKey(), iv, { authTagLength: TAG_BYTES });
  if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // Never echo ciphertext or key material in errors.
    throw new Error("Decryption failed (wrong APP_ENCRYPTION_KEY or tampered data)");
  }
}

export function encryptJson(value: unknown, aad?: string): string {
  return encryptString(JSON.stringify(value), aad);
}

export function decryptJson<T>(payload: string, aad?: string): T {
  return JSON.parse(decryptString(payload, aad)) as T;
}

/** "xoxb-1234...abcd" → "xoxb••••••••abcd". Short secrets are fully masked. */
export function maskSecret(secret: string): string {
  const s = secret.trim();
  if (s.length <= 10) return "•".repeat(Math.max(s.length, 6));
  return `${s.slice(0, 4)}${"•".repeat(8)}${s.slice(-4)}`;
}
