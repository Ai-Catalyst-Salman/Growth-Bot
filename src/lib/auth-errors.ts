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
