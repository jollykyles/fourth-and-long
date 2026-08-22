import Link from "next/link";
import { IconArrowRight } from "@/components/icons";

const PLATFORMS = [
  { href: "/leagues/connect/sleeper", name: "Sleeper", body: "Just needs your league ID — no login required." },
  { href: "/leagues/connect/espn", name: "ESPN", body: "Needs two values from your browser session (no official login for apps)." },
];

export default function ChoosePlatformPage() {
  return (
    <main className="animate-fade-up mx-auto flex max-w-xl flex-col gap-6 px-6 py-16">
      <h1 className="font-display text-2xl font-extrabold tracking-wide text-chalk">Where&apos;s your league?</h1>
      <div className="stagger-children flex flex-col gap-3">
        {PLATFORMS.map((p) => (
          <Link
            key={p.href}
            href={p.href}
            className="group flex items-center justify-between gap-3 rounded-card-lg border border-wire bg-board-raised/50 px-5 py-4 text-left transition-colors hover:border-accent hover:bg-board-raised"
          >
            <div>
              <span className="font-display text-sm font-bold tracking-wide text-chalk">{p.name}</span>
              <p className="mt-1 text-sm text-chalk-dim">{p.body}</p>
            </div>
            <IconArrowRight size={16} className="shrink-0 text-chalk-faint transition-transform group-hover:translate-x-1 group-hover:text-accent" />
          </Link>
        ))}
      </div>
    </main>
  );
}
