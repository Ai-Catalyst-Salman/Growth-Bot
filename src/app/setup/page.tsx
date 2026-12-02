import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { missingEnv } from "@/lib/env";
import { Card } from "@/components/ui";

export default function SetupPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-xl">
        <Suspense fallback={<Card>Checking configuration…</Card>}>
          <SetupStatus />
        </Suspense>
      </div>
    </main>
  );
}

async function SetupStatus() {
  await connection(); // read env at request time, not build time
  const missing = missingEnv();

  if (missing.length === 0) {
    return (
      <Card>
        <h1 className="text-lg font-semibold">Configuration found ✓</h1>
        <p className="mt-2 text-sm text-muted">All bootstrap values are set.</p>
        <Link href="/login" className="text-brand-gradient mt-4 inline-block text-sm font-medium hover:brightness-125">
          Go to sign in →
        </Link>
      </Card>
    );
  }

  return (
    <Card>
      <h1 className="text-lg font-semibold">Setup required</h1>
      <p className="mt-2 text-sm text-muted">
        Fill these in <code className="font-mono">.env.local</code> (project root), save, then restart{" "}
        <code className="font-mono">npm run dev</code>:
      </p>
      <ul className="mt-4 space-y-1.5">
        {missing.map((name) => (
          <li key={name} className="rounded-md bg-red-400/10 px-3 py-1.5 font-mono text-sm text-red-300 ring-1 ring-inset ring-red-400/30">
            {name}
          </li>
        ))}
      </ul>
      <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-sm text-muted">
        <li>Supabase Dashboard → Project Settings → API → copy Project URL, anon key and service_role key.</li>
        <li>Run <code className="font-mono">supabase/schema.sql</code> in the Supabase SQL Editor.</li>
        <li>Create your user in Authentication → Users, then add it to <code className="font-mono">public.admins</code>.</li>
      </ol>
    </Card>
  );
}
