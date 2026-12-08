/**
 * Post-login redirect target: only same-origin /admin paths. Rejects absolute
 * URLs, protocol-relative (//host), backslash tricks and control characters.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || next.length > 512) return "/admin";
  if (/[\\\u0000-\u001F\u007F]/.test(next)) return "/admin";
  if (!/^\/admin(?:[/?#]|$)/.test(next)) return "/admin";
  if (next.includes("//")) return "/admin";
  return next;
}
