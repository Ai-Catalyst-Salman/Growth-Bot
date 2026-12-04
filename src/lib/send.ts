export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Client fetch for the admin JSON API: same-origin, throws the server's safe error message on failure. */
export async function send<T = unknown>(url: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = (await res.json().catch(() => null)) as { ok: boolean; message?: string; error?: string; data?: T } | null;
  if (!res.ok || !out?.ok) throw new ApiError(out?.error ?? `Request failed (HTTP ${res.status})`, res.status);
  return out;
}
