import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BrandMark } from "@/components/AuthShell";
import { IconArrowRight, IconFootball, IconLightbulb, IconSwap, IconTrendingUp } from "@/components/icons";

const FEATURES = [
  {
    icon: IconLightbulb,
    title: "Real reasoning",
    body: "Every start/sit call is grounded in practice reports and snap trends, not a static projection — it changes as the week's real news comes in.",
  },
  {
    icon: IconTrendingUp,
    title: "Waiver intelligence",
    body: "See who's actually worth a claim, priced against your real league's waiver rules — FAAB budget or rotating priority, either way.",
  },
  {
    icon: IconSwap,
    title: "Auto-Pilot",
    body: "Opt in and it runs your lineup and waivers on its own — real ESPN transactions, real reasoning behind every move.",
  },
];

// A signed-in visitor landing here (bookmark, typing the bare domain, a
// tab left open from before) should see their team, not the pitch for
// people who haven't signed up yet — this page previously had no
// awareness of auth state at all, so revisiting it after logging in
// looked identical to never having logged in. /dashboard itself already
// branches correctly on whether any league is connected yet (see its own
// page.tsx), so this only needs to decide signed-in vs. not.
export default async function MarketingHomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) redirect("/dashboard");

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden">
      <IconFootball size={340} className="animate-float-slow pointer-events-none absolute -right-24 top-10 text-accent/[0.06] -rotate-12" aria-hidden />
      <IconFootball
        size={220}
        className="animate-float-slow pointer-events-none absolute -bottom-10 -left-16 text-accent-good/[0.06] rotate-45"
        style={{ animationDelay: "-3s" }}
        aria-hidden
      />

      <header className="relative mx-auto flex w-full max-w-5xl items-center justify-between px-6 py-6">
        <span className="flex items-center gap-2">
          <BrandMark size={22} />
          <span className="font-display text-sm font-extrabold tracking-wide text-chalk">4TH &amp; LONG</span>
        </span>
        <Link href="/auth/login" className="text-sm font-medium text-chalk-dim underline-offset-2 transition-colors hover:text-chalk hover:underline">
          Log in
        </Link>
      </header>

      <main className="relative mx-auto flex max-w-2xl flex-1 flex-col items-center justify-center gap-7 px-6 py-10 text-center">
        <span className="animate-fade-up rounded-full border border-wire bg-board-raised/60 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-accent">
          Real ESPN data · No guessing
        </span>
        <h1 className="animate-fade-up font-display text-5xl font-extrabold tracking-tight text-chalk sm:text-6xl" style={{ animationDelay: "60ms" }}>
          Know <em className="text-accent not-italic">why</em>, not just who.
        </h1>
        <p className="animate-fade-up max-w-md text-balance text-base text-chalk-dim" style={{ animationDelay: "120ms" }}>
          Connect your league. Get start/sit calls grounded in real practice reports and snap trends — reasoning
          that can change from Wednesday to Friday as the week's news comes in, not a static projection.
        </p>
        <Link
          href="/leagues/connect"
          className="animate-fade-up group flex items-center gap-2 rounded-card bg-accent px-6 py-3 text-sm font-bold text-board-deep shadow-[0_8px_24px_var(--accent-o-dim)] transition-transform hover:scale-[1.03] active:scale-[0.98]"
          style={{ animationDelay: "180ms" }}
        >
          Connect your league
          <IconArrowRight size={16} className="transition-transform group-hover:translate-x-1" />
        </Link>

        <div className="stagger-children mt-10 grid w-full grid-cols-1 gap-4 text-left sm:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-card-lg border border-wire bg-board-raised/50 p-4 backdrop-blur transition-colors hover:border-wire-strong">
              <Icon size={20} className="text-accent" />
              <div className="mt-2.5 font-display text-sm font-bold tracking-wide text-chalk">{title}</div>
              <p className="mt-1 text-xs leading-relaxed text-chalk-dim">{body}</p>
            </div>
          ))}
        </div>
      </main>

      <footer className="relative mx-auto w-full max-w-5xl px-6 py-6 text-center">
        <Link href="/privacy" className="text-xs text-chalk-faint underline-offset-2 hover:text-chalk-dim hover:underline">
          Privacy Policy
        </Link>
      </footer>
    </div>
  );
}
