/** Secret-shaped strings (pure — safe on server and client). Used to redact logs and to reject prompt fields. */
export const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{10,}/g, // Google API keys
  /gsk_[0-9A-Za-z]{10,}/g, // Groq
  /xox[abeprs]-[0-9A-Za-z-]+/g, // Slack bot/user/refresh tokens (xoxb-, xoxp-, xoxe-…)
  /xapp-[0-9A-Za-z-]{10,}/g, // Slack app-level tokens
  /sb_secret_[0-9A-Za-z_-]{10,}/g, // Supabase secret keys (new format)
  /\bBearer\s+[0-9A-Za-z._~+/-]{8,}=*/gi, // Authorization: Bearer <token>
  /nvapi-[0-9A-Za-z_-]{10,}/g, // NVIDIA NIM
  /\bsk-[0-9A-Za-z_-]{16,}/g, // OpenAI-style keys (OpenRouter sk-or-…, Together, etc.)
  /eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]+\.[0-9A-Za-z_-]+/g, // JWTs
  /(\w+:\/\/[^:/\s]+:)[^@\s]+@/g, // passwords in connection strings
];

/** `search` ignores the global flag's lastIndex, so this is stateless. */
export const looksLikeSecret = (s: string) => SECRET_PATTERNS.some((re) => s.search(re) !== -1);

/** Replaces secret-shaped substrings (keeps a connection string's scheme + user). No length cap. */
export function scrubSecrets(s: string): string {
  let out = s;
  for (const re of SECRET_PATTERNS) out = out.replace(re, (_m, keep?: string) => (typeof keep === "string" ? `${keep}[redacted]@` : "[redacted]"));
  return out;
}
