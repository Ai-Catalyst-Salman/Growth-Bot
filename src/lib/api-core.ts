import "server-only";
import { ZodError } from "zod";
import { ServiceUnavailableError } from "./auth-errors.ts";
import { UserError } from "./knowledge/pipeline.ts";
import type { ActionResult } from "./settings-schema.ts";

/**
 * Hardened wrapper for admin JSON route handlers (pure + injectable for tests;
 * src/lib/api.ts binds the real getAdmin). Order: same-origin → admin → handler.
 * Errors: UserError/ZodError → 400 with a safe message; anything else → 500
 * "Internal error" (details only in the server log, with secrets redacted).
 */

export type RouteAdmin = { id: string; email: string | null };
type Ctx = { params: Promise<Record<string, string>> };
type Handler = (req: Request, ctx: { admin: RouteAdmin; params: Record<string, string> }) => Promise<Response>;

export function json(data: ActionResult<unknown>, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false; // "null" or malformed
  }
  const hosts = [req.headers.get("host"), req.headers.get("x-forwarded-host")?.split(",")[0]?.trim()].filter(Boolean);
  return hosts.includes(originHost);
}

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{10,}/g, // Google API keys
  /gsk_[0-9A-Za-z]{10,}/g, // Groq
  /xox[abprs]-[0-9A-Za-z-]+/g, // Slack
  /eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]+\.[0-9A-Za-z_-]+/g, // JWTs
  /(\w+:\/\/[^:/\s]+:)[^@\s]+@/g, // passwords in connection strings
];

export function redactSecrets(s: string): string {
  let out = s.slice(0, 1000);
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m, keep?: string) => (typeof keep === "string" ? `${keep}[redacted]@` : "[redacted]"));
  return out;
}

export function createAdminRoute(getAdmin: () => Promise<RouteAdmin | null>) {
  return function adminRoute(handler: Handler) {
    return async (req: Request, ctx: Ctx): Promise<Response> => {
      if (!isSameOrigin(req)) return json({ ok: false, error: "Cross-site request blocked" }, 403);
      try {
        const admin = await getAdmin();
        if (!admin) return json({ ok: false, error: "Not authorized" }, 401);
        const params = (await ctx?.params) ?? {};
        return await handler(req, { admin, params });
      } catch (err) {
        if (err instanceof UserError) return json({ ok: false, error: err.message }, 400);
        if (err instanceof ServiceUnavailableError) return json({ ok: false, error: err.message }, 503);
        if (err instanceof ZodError) return json({ ok: false, error: err.issues[0]?.message ?? "Invalid input" }, 400);
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        console.error("[api]", req.method, new URL(req.url).pathname, redactSecrets(detail));
        return json({ ok: false, error: "Internal error" }, 500);
      }
    };
  };
}
