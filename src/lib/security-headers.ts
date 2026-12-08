/**
 * HTTP security headers for every route (wired in next.config.ts). Pure so it's
 * unit-tested. CSP has no nonces on purpose: Partial Prerendering / cacheComponents
 * static shells can't carry a per-request nonce (see Next's CSP guide), so inline
 * scripts are allowed while everything else is locked to 'self' + Supabase.
 */

export type Header = { key: string; value: string };

/** Origin of the Supabase project (the browser login client talks to it), or null. */
export function supabaseOrigin(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy(o: { dev: boolean; supabaseUrl?: string }): string {
  const sb = supabaseOrigin(o.supabaseUrl);
  const connect = ["'self'", ...(sb ? [sb, sb.replace(/^http/, "ws")] : [])];
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${o.dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    ...(o.dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

export function securityHeaders(o: { dev: boolean; supabaseUrl?: string }): Header[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(o) },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()",
    },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    ...(o.dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
  ];
}
