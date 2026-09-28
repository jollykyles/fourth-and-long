import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/crypto/secretBox";
import { decideAutopilotForLeague } from "@/lib/autopilot/decideAutopilotForLeague";
import { executeAutopilotForLeague } from "@/lib/autopilot/executeAutopilotForLeague";

interface ConnectBody {
  leagueId?: string;
  teamId?: number;
  season?: string;
  leagueName?: string;
  espnS2?: string;
  swid?: string;
  // Optional, defaults true — see the two real callers below.
  autopilotEnabled?: boolean;
}

// Extension-only: espn_s2/SWID arrive already captured via chrome.cookies
// (see extension/entrypoints/background.ts's connectEspnTeam), not typed
// in by the user. Two real callers hit this:
//   1. app/(app)/extension/autopilot-connect (externally_connectable
//      fourth-and-long:autopilot-enable message) — shown the specific
//      Auto-Pilot consent disclosure first, omits autopilotEnabled
//      (defaults true).
//   2. ConnectTeamPrompt.tsx (internal backend:connectTeam message) — the
//      plain "connect this team, free" first-run flow, no Auto-Pilot
//      disclosure involved, passes autopilotEnabled: false explicitly.
//
// Signed-in only, deliberately not subscription-gated: connecting a team is
// free for anyone with a Fourth & Long account — it's the actual automated
// *execution* that's the paid Auto-Pilot tier, checked separately (via
// lib/subscriptions/hasActiveAutopilot.ts) at the point something is about
// to act on these credentials.
//
// Deliberately separate from POST /api/leagues (the existing manual-paste
// connect flow) rather than reusing it — this one's credentials arrive
// pre-captured from the extension instead of user-typed, which is worth
// keeping as two distinct, independently auditable code paths even though
// neither is subscription-gated now.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json().catch(() => null)) as ConnectBody | null;
  if (
    !body?.leagueId ||
    body.teamId === undefined ||
    !body.season ||
    !body.leagueName ||
    !body.espnS2 ||
    !body.swid
  ) {
    return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  }

  const admin = createAdminClient();
  const row: Record<string, unknown> = {
    user_id: authed.userId,
    platform: "espn" as const,
    league_name: body.leagueName,
    season: body.season,
    espn_league_id: body.leagueId,
    espn_team_id: body.teamId,
    espn_s2_encrypted: encryptSecret(body.espnS2),
    espn_swid_encrypted: encryptSecret(body.swid),
  };

  // Bearer auth has no cookie session for RLS to key off (see
  // resolveAuthedUser.ts) — the admin client bypasses RLS entirely, so
  // every clause below is scoped to authed.userId explicitly instead of
  // relying on a database-level policy to do it.
  const { data: existing } = await admin
    .from("leagues")
    .select("id")
    .eq("user_id", authed.userId)
    .eq("platform", "espn")
    .eq("season", body.season)
    .eq("espn_league_id", body.leagueId)
    .eq("espn_team_id", body.teamId)
    .maybeSingle();

  // Never silently downgrade an already-autopilot-enabled team back to
  // off just because the plain "connect this team" flow's default
  // (autopilotEnabled: false) happened to fire again for it — that flow
  // is only ever supposed to run for a team with no row yet at all (see
  // ConnectTeamPrompt.tsx's own gate), so this is a defensive backstop,
  // not the expected path. A brand-new row, or an explicit true, always
  // sets the field normally.
  if (!existing || body.autopilotEnabled !== false) {
    row.autopilot_enabled = body.autopilotEnabled ?? true;
  }

  const selectColumns =
    "id, user_id, espn_league_id, espn_team_id, season, espn_s2_encrypted, espn_swid_encrypted, settings_synced_at, team_name, faab_bid_aggressiveness, autopilot_enabled";
  const result = existing
    ? await admin.from("leagues").update(row).eq("id", existing.id).select(selectColumns).single()
    : await admin.from("leagues").insert(row).select(selectColumns).single();

  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 500 });

  // Auto-Pilot's real decision engine otherwise only ever runs once/day via
  // the two-phase cron sweep (app/api/cron/autopilot-decide, then
  // app/api/cron/autopilot-run ~2h later) — a team connected mid-day would
  // sit untouched until the next scheduled decide/execute cycle even
  // though it's already paid-for and enabled. Fires once, right here, the
  // moment this request is the one that actually turned autopilot_enabled
  // on — never for the free-connect (autopilotEnabled: false) path.
  // onlyPendingIds (this decide call's own freshly-queued rows) because
  // there's no one to hold a review window for — the user is actively on
  // the page turning this on right now, so this decides and executes in
  // the same request rather than leaving the hold window's real purpose
  // (letting a user who checks in later cancel something they didn't
  // expect) apply to an action they just took themselves. Scoped to exact
  // ids, not a blanket "ignore the hold window" — see
  // executeAutopilotForLeague.ts's own comment on the real bug that
  // shape had. Awaited inline rather than fire-and-forget: a single
  // league's pass is well within a normal request's time budget (the
  // cron's own 60s ceiling concern is about looping over every autopilot
  // league, not just one), and neither function ever throws (see their own
  // doc comments) so this can't turn a successful connect into a failed
  // response.
  if (result.data.autopilot_enabled) {
    const decideResult = await decideAutopilotForLeague(result.data, admin);
    await executeAutopilotForLeague(result.data, admin, { onlyPendingIds: decideResult.decidedPendingIds ?? [] });
  }

  return NextResponse.json({ id: result.data.id });
}
