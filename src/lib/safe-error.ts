import { scrubSecrets } from "./secrets.ts";

/**
 * Error → message that is safe to return to the browser. Postgres/PostgREST/
 * network internals are logged server-side (secrets scrubbed) and replaced by a
 * fixed message; anything else is scrubbed and capped.
 */

/** Postgres/PostgREST/network internals: never shown in the browser. */
const INTERNAL_ERROR =
  /\b(read|write|insert|update|delete|lookup) failed\b|relation |column |violates|duplicate key|PGRST|syntax error|permission denied|JWT|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|at .+\(.+:\d+:\d+\)/i;

export function safeErrorMessage(err: unknown, tag: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (!(err instanceof Error) || INTERNAL_ERROR.test(raw)) {
    console.error(`[${tag}]`, scrubSecrets(raw).slice(0, 500));
    return "Something went wrong — check the server log";
  }
  return scrubSecrets(raw).slice(0, 300);
}

/** Error text already stored in a table (e.g. raw_inputs.error) → safe to display. Pure: no logging. */
export function safeStoredError(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  return INTERNAL_ERROR.test(raw) ? "Internal error — details are in the server log" : scrubSecrets(raw).slice(0, 300);
}

/** Supabase/Postgres error object → safe message (details only in the server log). */
export function safeDbMessage(error: { message: string; code?: string }, tag: string): string {
  if (error.code === "23505") return "That name is already in use";
  console.error(`[${tag}] database error:`, scrubSecrets(error.message).slice(0, 500));
  return "Database error — check the server log";
}
