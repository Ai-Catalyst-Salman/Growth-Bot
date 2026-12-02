/**
 * Bootstrap environment. These four values are the ONLY things that live in
 * .env.local — everything else is managed from the Admin UI.
 */

const PLACEHOLDER = /your-project-ref|your-anon|your-service-role|^$/;

/** Names of bootstrap env vars that are missing or still placeholders. */
export function missingEnv(): string[] {
  const vars = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    APP_ENCRYPTION_KEY: process.env.APP_ENCRYPTION_KEY,
  };
  return Object.entries(vars)
    .filter(([, v]) => PLACEHOLDER.test((v ?? "").trim()))
    .map(([k]) => k);
}

export function publicEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local");
  }
  return { url, anonKey };
}

export function serviceRoleKey() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY in .env.local");
  return key;
}
