import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getEspnLeagueDirectory } from "@/lib/espn/client";
import { getEspnLeagueActivity, CONFIRMED_MESSAGE_TYPE_LABELS } from "@/lib/espn/activity";

// League-wide "who did what" — every team's adds/drops/processed waiver
// claims, not just this user's own (that's already covered by
// .../autopilot-activity, which reads OUR OWN audit_log). Free, no
// entitlement check — this is a read of ESPN's own public-to-the-league
// data, same free/paid split as everything else non-executing on this
// route family.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const days = Math.min(Math.max(Number(searchParams.get("days") ?? 14), 1), 90);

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
    return NextResponse.json({ error: "League activity isn't supported for Sleeper leagues yet." }, { status: 400 });
  }

  try {
    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    const seasonYear = Number(league.season);
    const endDateMs = Date.now();
    const startDateMs = endDateMs - days * 24 * 60 * 60 * 1000;

    const [{ teamNames, playerNames }, activity] = await Promise.all([
      getEspnLeagueDirectory(league.espn_league_id, seasonYear, auth),
      getEspnLeagueActivity(league.espn_league_id, seasonYear, auth, { startDateMs, endDateMs }),
    ]);

    const entries = activity.map((e) => ({
      ...e,
      playerName: e.espnPlayerId !== null ? (playerNames.get(e.espnPlayerId) ?? `Player #${e.espnPlayerId}`) : null,
      toTeamName: e.toTeamId !== null ? (teamNames.get(e.toTeamId) ?? `Team #${e.toTeamId}`) : null,
      fromTeamName: e.fromTeamId !== null ? (teamNames.get(e.fromTeamId) ?? `Team #${e.fromTeamId}`) : null,
    }));

    return NextResponse.json(
      { entries, confirmedTypes: CONFIRMED_MESSAGE_TYPE_LABELS },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load league activity." },
      { status: 500 }
    );
  }
}
