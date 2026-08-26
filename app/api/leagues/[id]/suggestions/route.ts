import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { computeTeamDecisions } from "@/lib/autopilot/computeTeamDecisions";

// Free for every connected ESPN league, no entitlement check — this is the
// "what would Auto-Pilot do" view, not Auto-Pilot itself. Runs the exact
// same lib/autopilot/computeTeamDecisions.ts the paid cron sweep executes,
// just never calls an ESPN write endpoint. The paywall lives entirely on
// the execute side (.../lineup and .../waiver-claim, both already gated by
// hasActiveAutopilot) — showing someone what they could do costs this
// product nothing but an ESPN read, and is the whole point of the free
// tier being worth using at all.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league, error } = await admin
    .from("leagues")
    .select("*")
    .eq("id", id)
    .eq("user_id", authed.userId)
    .single();
  if (error || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }
  if (league.platform !== "espn") {
    return NextResponse.json({ error: "Suggestions aren't supported for Sleeper leagues yet." }, { status: 400 });
  }

  try {
    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    const { lineupDecisions, lineupHolds, waiverDecisions, espnRecommendation, matchups } = await computeTeamDecisions({
      admin,
      leagueRowId: league.id,
      settingsSyncedAt: league.settings_synced_at,
      existingTeamName: league.team_name,
      espnLeagueId: league.espn_league_id,
      seasonYear: Number(league.season),
      espnTeamId: league.espn_team_id,
      auth,
    });
    // Live, per-user state (a suggestion should stop appearing the moment
    // it's acted on) — never safe to cache, same discipline as .../roster.
    return NextResponse.json(
      { lineupDecisions, lineupHolds, waiverDecisions, espnRecommendation, matchups },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load suggestions." },
      { status: 500 }
    );
  }
}
