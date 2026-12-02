import { Suspense, type ReactNode } from "react";
import { requireAdminOrOutage } from "@/lib/auth";
import { BRAND_NAME, LogoMark } from "@/components/ui";
import { AdminNav } from "./admin-nav";
import { signOut } from "./auth-actions";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col border-b border-border bg-surface-solid/70 backdrop-blur-xl md:sticky md:top-0 md:h-screen md:w-64 md:border-r md:border-b-0">
        <div className="flex items-center gap-3 px-5 py-5">
          <LogoMark />
          <div className="min-w-0 leading-tight">
            <p className="truncate text-sm font-semibold tracking-tight">{BRAND_NAME}</p>
            <p className="font-mono text-[11px] text-muted">admin · rag console</p>
          </div>
        </div>
        <AdminNav />
        <div className="mt-auto hidden border-t border-border px-5 py-4 md:block">
          <Suspense fallback={<p className="text-xs text-muted">…</p>}>
            <SignedInAs />
          </Suspense>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">
        <div className="mx-auto max-w-5xl">{children}</div>
      </main>
    </div>
  );
}

async function SignedInAs() {
  const admin = await requireAdminOrOutage();
  if (admin === "unavailable") return <p className="text-xs text-amber-300/90">Sign-in service unreachable</p>;
  return (
    <form action={signOut} className="space-y-2">
      <p className="truncate font-mono text-[11px] text-muted" title={admin.email ?? undefined}>
        {admin.email}
      </p>
      <button type="submit" className="text-brand-gradient text-xs font-medium hover:brightness-125">
        Sign out
      </button>
    </form>
  );
}
