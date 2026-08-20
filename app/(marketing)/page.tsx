import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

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
    <main className="mx-auto flex max-w-2xl flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      <h1 className="text-4xl font-semibold tracking-tight">
        Know <em>why</em>, not just who.
      </h1>
      <p className="max-w-md text-zinc-500">
        Connect your Sleeper league. Get start/sit calls grounded in real
        practice reports and snap trends — reasoning that can change from
        Wednesday to Friday as the week's news comes in, not a static
        projection.
      </p>
      <Link
        href="/leagues/connect"
        className="rounded-md bg-zinc-900 px-5 py-2.5 text-sm font-medium text-white dark:bg-white dark:text-zinc-900"
      >
        Connect your league
      </Link>
    </main>
  );
}
