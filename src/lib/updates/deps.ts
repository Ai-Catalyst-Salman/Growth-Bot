import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { UserError } from "../knowledge/pipeline.ts";
import { sortUpdates, type CreateUpdateInput, type LiveUpdate, type UpdatePriority } from "./schema.ts";

/** Real wiring (service role — callers must have checked admin first). */

const COLS = "id, title, body, priority, is_active, starts_at, expires_at, created_at, updated_at";
type Row = Omit<LiveUpdate, "priority"> & { priority: number };

const toUpdate = (r: Row): LiveUpdate => ({ ...r, priority: r.priority > 0 ? "high" : "normal" });
const toPriority = (p: UpdatePriority) => (p === "high" ? 1 : 0);

function fail(op: string, message: string): never {
  throw new Error(`Database ${op} failed: ${message}`);
}

export async function listUpdates(): Promise<LiveUpdate[]> {
  const { data, error } = await createAdminClient().from("live_updates").select(COLS).order("created_at", { ascending: false }).limit(200);
  if (error) fail("list", error.message);
  return sortUpdates((data as Row[]).map(toUpdate));
}

/** Only what the bot may see right now (same filter as the Overview count). */
export async function listActiveUpdates(): Promise<LiveUpdate[]> {
  const now = new Date().toISOString();
  const { data, error } = await createAdminClient()
    .from("live_updates")
    .select(COLS)
    .eq("is_active", true)
    .lte("starts_at", now)
    .or(`expires_at.is.null,expires_at.gt."${now}"`)
    .limit(50);
  if (error) fail("list", error.message);
  return (data as Row[]).map(toUpdate);
}

export async function createUpdate(input: CreateUpdateInput, adminId: string): Promise<string> {
  const { data, error } = await createAdminClient()
    .from("live_updates")
    .insert({ title: input.title, body: input.body, priority: toPriority(input.priority), expires_at: input.expires_at, created_by: adminId })
    .select("id")
    .single();
  if (error) fail("insert", error.message);
  return data.id as string;
}

export async function editUpdate(id: string, input: CreateUpdateInput): Promise<void> {
  const { data, error } = await createAdminClient()
    .from("live_updates")
    .update({ title: input.title, body: input.body, priority: toPriority(input.priority), expires_at: input.expires_at })
    .eq("id", id)
    .select("id");
  if (error) fail("update", error.message);
  if (!data?.length) throw new UserError("Live update not found");
}

/** Switching on is refused for expired updates — edit to set a new expiry instead. */
export async function setActive(id: string, active: boolean): Promise<void> {
  let q = createAdminClient().from("live_updates").update({ is_active: active }).eq("id", id);
  if (active) q = q.gt("expires_at", new Date().toISOString());
  const { data, error } = await q.select("id");
  if (error) fail("update", error.message);
  if (!data?.length) throw new UserError(active ? "Update not found or already expired — edit it to set a new expiry" : "Live update not found");
}

export async function deleteUpdate(id: string): Promise<void> {
  const { data, error } = await createAdminClient().from("live_updates").delete().eq("id", id).select("id");
  if (error) fail("delete", error.message);
  if (!data?.length) throw new UserError("Live update not found");
}
