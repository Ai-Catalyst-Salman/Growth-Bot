"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/settings-schema";

/** Runs a server action, tracks pending state and a status message, refreshes server data on success. */
export function useServerAction() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  function run<T>(fn: () => Promise<ActionResult<T>>, onOk?: (r: Extract<ActionResult<T>, { ok: true }>) => void) {
    setStatus(null);
    startTransition(async () => {
      try {
        const res = await fn();
        if (res.ok) {
          if (res.message) setStatus({ kind: "ok", text: res.message });
          onOk?.(res);
          router.refresh();
        } else {
          setStatus({ kind: "error", text: res.error });
        }
      } catch {
        setStatus({ kind: "error", text: "Request failed — check your connection and try again" });
      }
    });
  }

  return { pending, status, setStatus, run };
}
