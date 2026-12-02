/**
 * Distinguishes "the sign-in service is unreachable" (network, timeout, 5xx) from
 * "you are not signed in / not an admin", so a network blip shows "try again"
 * instead of a misleading "Not authorized".
 */

export class ServiceUnavailableError extends Error {
  constructor(message = "Couldn't reach the sign-in service — try again") {
    super(message);
    this.name = "ServiceUnavailableError";
  }
}

/** Runs an admin lookup and turns a Supabase outage into "unavailable" (other errors still throw). */
export async function classifyAdmin<T>(get: () => Promise<T | null>): Promise<T | null | "unavailable"> {
  try {
    return await get();
  } catch (err) {
    if (err instanceof ServiceUnavailableError) return "unavailable";
    throw err;
  }
}

type MaybeError = { name?: string; status?: number; code?: string } | null | undefined;

export function isTransientAuthError(err: MaybeError): boolean {
  if (!err) return false;
  if (err.name === "AuthRetryableFetchError") return true; // supabase-js: fetch failed / aborted
  return typeof err.status === "number" && (err.status === 0 || err.status >= 500);
}

const NETWORK_MESSAGE = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|network/i;

/**
 * True only for failures that look like Supabase being unreachable (network, timeout, outage).
 * Setup problems (missing tables, missing grants) and code bugs return false, so they reach the
 * error page with their real cause instead of a misleading "brief network issue".
 */
export function isOutageError(err: unknown): boolean {
  if (err instanceof ServiceUnavailableError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  return NETWORK_MESSAGE.test(err.message);
}
