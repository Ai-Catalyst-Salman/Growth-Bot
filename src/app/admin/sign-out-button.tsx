"use client";

import { useRef } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui";
import { signOut } from "./auth-actions";

/**
 * Sign out with a confirmation step. Native <dialog> + showModal(): focus moves into the dialog
 * (Cancel first, the safe default), Tab stays inside, Esc / backdrop click cancel, and focus returns
 * to the trigger. The server action only runs from the Confirm form.
 */
export function SignOutButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => dialog.current?.close();

  return (
    <>
      <button
        type="button"
        onClick={() => dialog.current?.showModal()}
        aria-haspopup="dialog"
        className="text-brand-gradient rounded text-xs font-medium outline-none hover:brightness-125 focus-visible:ring-2 focus-visible:ring-accent-2/60"
      >
        Sign out
      </button>

      <dialog
        ref={dialog}
        aria-labelledby="sign-out-title"
        aria-describedby="sign-out-desc"
        onClick={(e) => e.target === e.currentTarget && close()}
        className="m-auto w-[min(92vw,24rem)] rounded-2xl border border-border-strong bg-surface-solid p-0 text-foreground shadow-[0_24px_64px_-16px_rgba(0,0,0,0.8)] backdrop:bg-black/60 backdrop:backdrop-blur-sm"
      >
        <div className="p-5">
          <h2 id="sign-out-title" className="text-base font-semibold tracking-tight">
            Sign out?
          </h2>
          <p id="sign-out-desc" className="mt-1 text-sm text-muted">
            You&apos;ll need to sign in again to use the admin console.
          </p>
          <form action={signOut} className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={close} autoFocus>
              Cancel
            </Button>
            <ConfirmButton />
          </form>
        </div>
      </dialog>
    </>
  );
}

function ConfirmButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="danger" disabled={pending} aria-busy={pending}>
      {pending ? "Signing out…" : "Confirm sign out"}
    </Button>
  );
}
