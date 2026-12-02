import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { missingEnv } from "@/lib/env";

export type AdminUser = { id: string; email: string | null };

/** Returns the admin user, or null if signed out / not an admin. Never throws on auth. */
export async function getAdmin(): Promise<AdminUser | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser(); // verified against Supabase Auth
  if (error || !data.user) return null;
  const { data: isAdmin, error: rpcError } = await supabase.rpc("is_admin");
  if (rpcError || isAdmin !== true) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

/** For pages/layouts: redirects to /login when not an admin. */
export async function requireAdmin(): Promise<AdminUser> {
  if (missingEnv().length) redirect("/setup");
  const admin = await getAdmin();
  if (!admin) redirect("/login?error=not_admin");
  return admin;
}

/** For Server Actions: throws instead of redirecting so the caller gets a clean error. */
export async function assertAdmin(): Promise<AdminUser> {
  const admin = await getAdmin();
  if (!admin) throw new Error("Not authorized");
  return admin;
}
