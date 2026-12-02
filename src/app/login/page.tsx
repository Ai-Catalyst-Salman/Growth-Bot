import { Suspense } from "react";
import { BRAND_NAME, LogoMark } from "@/components/ui";
import { LoginForm } from "./login-form";

export default function LoginPage() {
  return (
    <main className="relative flex flex-1 items-center justify-center px-4 py-16">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 h-[640px] w-[760px] -translate-x-1/2 -translate-y-1/2 bg-[radial-gradient(closest-side,rgba(124,58,237,0.2),rgba(6,182,212,0.06)_50%,transparent_100%)]"
      />
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark size="lg" />
          <h1 className="mt-4 text-xl font-semibold tracking-tight">{BRAND_NAME}</h1>
          <p className="mt-1 font-mono text-xs text-muted">admin sign in · retrieval console</p>
        </div>
        <Suspense fallback={<div className="glass h-64 rounded-2xl" />}>
          <LoginForm />
        </Suspense>
      </div>
    </main>
  );
}
