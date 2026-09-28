import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decideAutopilotForLeague } from "@/lib/autopilot/decideAutopilotForLeague";
import { executeAutopilotForLeague } from "@/lib/autopilot/executeAutopilotForLeague";

export const maxDuration = 60;

// The web-dashboard equivalent of app/api/extension/espn-autopilot-connect
// — that route is the ONLY other place autopilot_enabled ever gets set to
// true, and it's extension-only (needs chrome.cookies to capture espn_s2/
// SWID for a brand-new connection). This route is for the already-
// connected case: the league row already has those credentials stored
// (required by leagues_platform_fields's own check constraint), so
// turning Auto-Pilot on here needs nothing from the browser at all — just
// an explicit, informed click, same disclosure text as the extension's
// AutopilotConnectPage. Real gap this closes: a user who just subscribed
// had literally no way to finish enabling Auto-Pilot without switching to
// the extension, even though nothing about that step actually needs it.
//
// Deliberately NOT gated on hasActiveAutopilot — same reasoning as the
// extension's flow: enabling is free either way, automated execution is
// the paid part, checked separately at the moment something is about to
// act. A non-entitled user flipping this on just means the cron will see
// it and skip with skipped_not_entitled, same as today.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league, error } = await admin
    .from("leagues")
    .update({ autopilot_enabled: true })
    .eq("id", id)
    .eq("user_id", authed.userId)
    .eq("platform", "espn")
    .select("*")
    .single();
  if (error || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }

  // Same reasoning as the extension flow's identical call: Auto-Pilot
  // otherwise only runs on the once/day cron sweep, so a team turned on
  // mid-day would sit untouched until the next cycle even though it's
  // already enabled — fire once, right now, instead. Never throws (see
  // both functions' own doc comments), so this can't turn a successful
  // enable into a failed response. onlyPendingIds scopes execute to
  // exactly what this decide call just queued — see
  // executeAutopilotForLeague.ts's own comment on why a blanket "ignore
  // the hold window" is unsafe.
  const decideResult = await decideAutopilotForLeague(league, admin);
  await executeAutopilotForLeague(league, admin, { onlyPendingIds: decideResult.decidedPendingIds ?? [] });

  return NextResponse.json({ ok: true });
}
