import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicEnv, serviceRoleKey } from "@/lib/env";

let client: SupabaseClient | null = null;

/**
 * Service-role client. Bypasses RLS — use ONLY in server code after the
 * caller has been authorized (see requireAdmin) or for trusted server jobs.
 */
export function createAdminClient(): SupabaseClient {
  if (client) return client;
  client = createClient(publicEnv().url, serviceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}
