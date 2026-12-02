import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { missingEnv } from "@/lib/env";
import { ServiceUnavailableError, classifyAdmin, isTransientAuthError } from "@/lib/auth-errors";

export type AdminUser = { id: string; email: string | null };

/**
 * Returns the admin user, or null if signed out / not an admin.
 * Throws ServiceUnavailableError when Supabase can't be reached (network, timeout, 5xx),
 * so callers show "try again" instead of a misleading "not authorized".
 */
export async function getAdmin(): Promise<AdminUser | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser(); // verified against Supabase Auth
  if (error) {
    if (isTransientAuthError(error)) throw new ServiceUnavailableError();
    return null;
  }
  if (!data.user) return null;
  const res = await supabase.rpc("is_admin");
  if (res.error) {
    if (isTransientAuthError({ ...res.error, name: "PostgrestError", status: res.status })) throw new ServiceUnavailableError();
    return null;
  }
  if (res.data !== true) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

/** For pages/layouts: redirects to /login when not an admin. */
export async function requireAdmin(): Promise<AdminUser> {
  if (missingEnv().length) redirect("/setup");
  const admin = await getAdmin();
  if (!admin) redirect("/login?error=not_admin");
  return admin;
}

/**
 * For pages that should stay up during a Supabase outage: like requireAdmin(), but returns
 * "unavailable" (render an outage card) instead of throwing — in production Next hides
 * server error messages, so the error boundary can't tell an outage apart.
 */
export async function requireAdminOrOutage(): Promise<AdminUser | "unavailable"> {
  if (missingEnv().length) redirect("/setup");
  const result = await classifyAdmin(getAdmin);
  if (result === null) redirect("/login?error=not_admin");
  return result;
}

/** For Server Actions: throws instead of redirecting so the caller gets a clean error. */
export async function assertAdmin(): Promise<AdminUser> {
  const admin = await getAdmin();
  if (!admin) throw new Error("Not authorized");
  return admin;
}
