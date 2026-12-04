"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui";

const items = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/knowledge", label: "Knowledge base" },
  { href: "/admin/persona", label: "Persona & guardrails" },
  { href: "/admin/updates", label: "Live updates" },
  { href: "/admin/playground", label: "Test playground" },
  { href: "/admin/settings", label: "Settings & Integrations" },
] as const;

const soon = ["Slack logs"];

export function AdminNav() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-visible">
      {items.map((item) => {
        const active = item.href === "/admin" ? pathname === "/admin" : pathname.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "relative shrink-0 rounded-lg px-3 py-2 text-sm transition",
              active
                ? "bg-gradient-to-r from-accent/15 to-accent-2/5 font-medium text-foreground ring-1 ring-inset ring-accent/20"
                : "text-muted hover:bg-white/[0.04] hover:text-foreground",
            )}
          >
            {active && (
              <span
                aria-hidden="true"
                className="bg-brand-gradient absolute inset-x-2 -bottom-px h-0.5 rounded-full shadow-[0_0_10px_rgba(6,182,212,0.8)] md:inset-x-auto md:inset-y-1.5 md:-left-3 md:h-auto md:w-1 md:bg-gradient-to-b md:from-[#7c3aed] md:to-[#06b6d4]"
              />
            )}
            {item.label}
          </Link>
        );
      })}
      <p className="mt-5 hidden px-3 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-muted/60 md:block">Coming next</p>
      {soon.map((label) => (
        <span key={label} className="hidden cursor-default rounded-lg px-3 py-1.5 text-sm text-muted/60 md:block">
          {label}
        </span>
      ))}
    </nav>
  );
}
