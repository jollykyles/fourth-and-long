import Link from "next/link";
import { IconFootball } from "@/components/icons";

// Shared chrome for /auth/login and /auth/signup — same card, same
// wordmark, same floating brand flourish, so the two only differ in their
// actual form fields/copy instead of each re-building the whole shell.
export function AuthShell({ title, subtitle, children, footer }: { title: string; subtitle: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <main className="relative mx-auto flex min-h-[calc(100vh-1px)] max-w-sm flex-col items-center justify-center overflow-hidden px-6 py-16">
      <IconFootball
        size={220}
        className="animate-float-slow pointer-events-none absolute -right-16 -top-10 text-accent/10 -rotate-12"
        aria-hidden
      />
      <IconFootball
        size={140}
        className="animate-float-slow pointer-events-none absolute -bottom-8 -left-14 text-accent-good/10 rotate-45"
        style={{ animationDelay: "-3s" }}
        aria-hidden
      />

      <div className="animate-fade-up relative flex w-full flex-col gap-6">
        <Link href="/" className="flex items-center justify-center gap-2">
          <BrandMark size={26} />
          <span className="font-display text-lg font-extrabold tracking-wide text-chalk">4TH &amp; LONG</span>
        </Link>

        <div className="rounded-card-lg border border-wire bg-board-raised/70 p-7 shadow-[var(--shadow-raised)] backdrop-blur">
          <h1 className="font-display text-2xl font-extrabold text-chalk">{title}</h1>
          <p className="mt-1 text-sm text-chalk-dim">{subtitle}</p>
          <div className="mt-6 flex flex-col gap-3">{children}</div>
        </div>

        <p className="text-center text-sm text-chalk-dim">{footer}</p>
      </div>
    </main>
  );
}

export function BrandMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" aria-hidden="true">
      <circle cx="42" cy="64" r="26" fill="none" stroke="#F2A93B" strokeWidth="16" />
      <g stroke="#D65B4A" strokeWidth="16" strokeLinecap="round">
        <line x1="70" y1="38" x2="112" y2="90" />
        <line x1="112" y1="38" x2="70" y2="90" />
      </g>
    </svg>
  );
}

export function authInputClass() {
  return "rounded-card border border-wire bg-board px-3.5 py-2.5 text-sm text-chalk placeholder:text-chalk-faint outline-none transition-colors focus:border-accent";
}

export function authButtonClass() {
  return "rounded-card bg-accent px-4 py-2.5 text-sm font-bold text-board-deep transition-transform hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:hover:scale-100";
}
