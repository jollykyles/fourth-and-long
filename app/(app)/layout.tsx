import { Suspense } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { BrandMark } from "@/components/AuthShell";
import { AccountMenu } from "@/components/AccountMenu";
import { InstallExtensionBanner } from "@/components/InstallExtensionBanner";
import { TeamSwitcher } from "@/components/TeamSwitcher";
import { IconPlus } from "@/components/icons";

// The one persistent top bar for every signed-in page (/dashboard, /admin,
// /account, the connect flows) — proxy.ts already guarantees a real
// session reaches every route under here, so this doesn't re-check auth
// itself, just reads it. Individual pages (the dashboard especially) can
// still render their own page-specific header content below this; this bar
// only ever owns the brand mark and the account menu, so there's exactly
// one place either can appear rather than every page re-implementing both.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Defensive only — proxy.ts's redirect is the real gate and always runs
  // first in practice, so `user` should never actually be null here.
  if (!user) return <>{children}</>;

  const admin = createAdminClient();
  const { data: profile } = await admin.from("profiles").select("is_admin").eq("id", user.id).single();

  return (
    <div className="flex min-h-full flex-col">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-wire bg-board-deep/90 px-6 py-3 backdrop-blur">
        <Link href="/dashboard" className="flex items-center gap-2">
          <BrandMark size={22} />
          <span className="font-display text-sm font-extrabold tracking-wide text-chalk">4TH &amp; LONG</span>
        </Link>
        <div className="flex items-center gap-3">
          <Suspense fallback={null}>
            <TeamSwitcher />
          </Suspense>
          <Link
            href="/leagues/connect/espn"
            className="flex items-center gap-1.5 rounded-full border border-wire bg-board-raised/50 px-3 py-1.5 text-xs font-bold text-chalk transition-colors hover:border-wire-strong"
          >
            <IconPlus size={12} />
            New team
          </Link>
          <AccountMenu email={user.email ?? ""} isAdmin={!!profile?.is_admin} />
        </div>
      </header>
      <InstallExtensionBanner />
      <div className="flex flex-1 flex-col">{children}</div>
    </div>
  );
}
