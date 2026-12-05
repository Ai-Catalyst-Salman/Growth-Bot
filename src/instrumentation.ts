/** Runs once per server start. Resumes Slack grace-window replies lost in a restart (fire-and-forget). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const bootMs = Date.now();
  const [{ missingEnv }, { recoverQueued }, { createSlackDeps }] = await Promise.all([
    import("@/lib/env"),
    import("@/lib/slack/core"),
    import("@/lib/slack/deps"),
  ]);
  if (missingEnv().length) return; // not configured yet (/setup)
  void recoverQueued(createSlackDeps(), bootMs);
}
