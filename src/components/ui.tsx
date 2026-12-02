import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

export function cn(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

export const BRAND_NAME = "Growth Head Brain OS";

/** Gradient logo mark: a small node graph, standing in for "knowledge brain". */
export function LogoMark({ size = "md" }: { size?: "md" | "lg" }) {
  const box = size === "lg" ? "h-12 w-12 rounded-2xl" : "h-9 w-9 rounded-xl";
  const icon = size === "lg" ? 24 : 18;
  return (
    <div
      className={cn(
        "bg-brand-gradient relative flex shrink-0 items-center justify-center shadow-[0_0_24px_-4px_rgba(124,58,237,0.65)] ring-1 ring-white/15",
        box,
      )}
    >
      <svg width={icon} height={icon} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M6 7l6 5 6-5M6 17l6-5 6 5" stroke="white" strokeOpacity="0.7" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="12" cy="12" r="2.6" fill="white" />
        <circle cx="6" cy="7" r="1.8" fill="white" />
        <circle cx="18" cy="7" r="1.8" fill="white" />
        <circle cx="6" cy="17" r="1.8" fill="white" />
        <circle cx="18" cy="17" r="1.8" fill="white" />
      </svg>
    </div>
  );
}

export function Card({ children, className, active }: { children: ReactNode; className?: string; active?: boolean }) {
  return (
    <section
      data-active={active ? "true" : undefined}
      className={cn(
        "glass glow-behind rounded-2xl p-5 transition duration-200 hover:-translate-y-px hover:border-border-strong hover:shadow-[0_12px_32px_-12px_rgba(0,0,0,0.7)]",
        active && "border-accent/30",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function CardHeader({ title, description, right }: { title: ReactNode; description?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {right}
    </div>
  );
}

/** Monospace pill for technical values: API keys, model names, vector dimensions, provider ids. */
export function Chip({ children, tone = "default", className }: { children: ReactNode; tone?: "default" | "accent"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-md px-1.5 py-0.5 font-mono text-[11px] leading-4 ring-1 ring-inset",
        tone === "accent" ? "bg-accent/10 text-violet-200 ring-accent/30" : "bg-white/[0.04] text-muted ring-border",
        className,
      )}
    >
      {children}
    </span>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant };

/** Button look, reusable on links (e.g. quick actions) so they match real buttons exactly. */
export function buttonStyles(variant: ButtonVariant = "primary", className?: string) {
  return cn(
    "inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition duration-150 outline-none focus-visible:ring-2 focus-visible:ring-accent-2/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-45",
    variant === "primary" &&
      "bg-brand-gradient text-white shadow-[0_0_0_1px_rgba(255,255,255,0.08)_inset,0_6px_20px_-6px_rgba(124,58,237,0.7)] hover:brightness-110 hover:shadow-[0_0_0_1px_rgba(255,255,255,0.12)_inset,0_8px_28px_-6px_rgba(6,182,212,0.55)] disabled:hover:brightness-100",
    variant === "secondary" && "border border-border bg-white/[0.03] hover:border-border-strong hover:bg-white/[0.06]",
    variant === "ghost" && "text-muted hover:bg-white/[0.05] hover:text-foreground",
    variant === "danger" && "border border-red-500/40 text-red-400 hover:bg-red-500/10",
    className,
  );
}

export function Button({ variant = "primary", className, ...props }: ButtonProps) {
  return <button {...props} className={buttonStyles(variant, className)} />;
}

const fieldClass =
  "w-full rounded-lg border border-border bg-black/30 px-3 py-2 text-sm outline-none transition placeholder:text-muted/60 hover:border-border-strong focus:border-accent/70 focus:ring-2 focus:ring-accent-2/25 disabled:opacity-55";

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn(fieldClass, props.className)} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(fieldClass, "font-mono", props.className)} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cn(fieldClass, props.className)} />;
}

export function Field({ label, help, htmlFor, children }: { label: ReactNode; help?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-foreground/90">
        {label}
      </label>
      {children}
      {help && <p className="text-xs text-muted">{help}</p>}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className={cn("flex cursor-pointer items-start justify-between gap-4", disabled && "cursor-not-allowed opacity-60")}>
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {description && <span className="block text-xs text-muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative mt-0.5 h-6 w-11 shrink-0 rounded-full ring-1 ring-inset transition outline-none focus-visible:ring-2 focus-visible:ring-accent-2/60",
          checked ? "bg-brand-gradient shadow-[0_0_14px_-2px_rgba(124,58,237,0.7)] ring-white/10" : "bg-white/[0.08] ring-border",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition",
            checked && "translate-x-5",
          )}
        />
      </button>
    </label>
  );
}

/** Connection-test result, plus a muted "· off" when the integration is switched off. */
export function StatusBadge({ status, off }: { status: "ok" | "error" | "untested"; off?: boolean }) {
  const map = {
    ok: ["connected", "bg-emerald-400/10 text-emerald-300 ring-emerald-400/35", "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"],
    error: ["failed", "bg-red-400/10 text-red-300 ring-red-400/40", "bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.9)]"],
    untested: ["not tested", "bg-amber-400/10 text-amber-300 ring-amber-400/35", "bg-amber-400"],
  } as const;
  const [label, cls, dot] = map[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium tracking-wide uppercase ring-1 ring-inset",
        cls,
        off && "opacity-80",
      )}
      title={off ? "Switched off — not used at runtime" : undefined}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
      {label}
      {off && <span className="text-muted">· off</span>}
    </span>
  );
}

export function Notice({ kind, children }: { kind: "ok" | "error" | "info"; children: ReactNode }) {
  return (
    <p
      role={kind === "error" ? "alert" : "status"}
      className={cn(
        "rounded-lg px-3 py-2 text-sm ring-1 ring-inset",
        kind === "ok" && "bg-emerald-400/10 text-emerald-300 ring-emerald-400/25",
        kind === "error" && "bg-red-400/10 text-red-300 ring-red-400/30",
        kind === "info" && "bg-accent/10 text-foreground ring-accent/25",
      )}
    >
      {children}
    </p>
  );
}
