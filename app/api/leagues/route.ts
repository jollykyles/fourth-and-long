import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { encryptSecret } from "@/lib/crypto/secretBox";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";

interface CreateLeagueBody {
  platform: "sleeper" | "espn";
  leagueName: string;
  season: string;
  sleeperLeagueId?: string;
  sleeperUserId?: string;
  sleeperRosterId?: number;
  espnLeagueId?: string;
  espnTeamId?: number;
  espnS2?: string;
  espnSwid?: string;
}

// Lists the signed-in user's connected leagues — both the web dashboard
// (cookie session) and the extension's popup (bearer token, e.g. to build a
// direct "open your ESPN team" link) call this. Never returns the encrypted
// ESPN credential columns — callers only need enough to pick/link to a
// league; decryption happens server-side in the roster route. Bearer auth
// has no cookie session for RLS to key off, so this always queries via the
// admin client, explicitly scoped to the resolved user id instead.
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("leagues")
    .select(
      "id, platform, league_name, season, is_active, created_at, espn_league_id, espn_team_id, autopilot_enabled, " +
        "waiver_type, acquisition_budget, ir_slot_enabled, flex_slot_enabled, settings_synced_at, faab_bid_aggressiveness, " +
        "team_name, team_logo_url"
    )
    .eq("user_id", authed.userId)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ leagues: data });
}

// Persists a connected league for the signed-in user. Re-connecting a league
// already on file updates it in place instead of erroring on the unique
// index (app-level upsert — the partial unique indexes below can't be
// targeted by PostgREST's on_conflict param, since it doesn't support the
// WHERE clause a partial index needs).
export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = (await req.json()) as CreateLeagueBody;

  const row: Record<string, unknown> = {
    user_id: user.id,
    platform: body.platform,
    league_name: body.leagueName,
    season: body.season,
  };

  let existingQuery = supabase
    .from("leagues")
    .select("id")
    .eq("platform", body.platform)
    .eq("season", body.season);

  if (body.platform === "sleeper") {
    if (!body.sleeperLeagueId || !body.sleeperUserId || body.sleeperRosterId === undefined) {
      return NextResponse.json({ error: "Missing Sleeper fields." }, { status: 400 });
    }
    row.sleeper_league_id = body.sleeperLeagueId;
    row.sleeper_user_id = body.sleeperUserId;
    row.sleeper_roster_id = body.sleeperRosterId;
    existingQuery = existingQuery.eq("sleeper_league_id", body.sleeperLeagueId);
  } else if (body.platform === "espn") {
    if (!body.espnLeagueId || body.espnTeamId === undefined || !body.espnS2 || !body.espnSwid) {
      return NextResponse.json({ error: "Missing ESPN fields." }, { status: 400 });
    }
    row.espn_league_id = body.espnLeagueId;
    row.espn_team_id = body.espnTeamId;
    row.espn_s2_encrypted = encryptSecret(body.espnS2);
    row.espn_swid_encrypted = encryptSecret(body.espnSwid);
    existingQuery = existingQuery.eq("espn_league_id", body.espnLeagueId).eq("espn_team_id", body.espnTeamId);
  } else {
    return NextResponse.json({ error: "Unknown platform." }, { status: 400 });
  }

  const { data: existing } = await existingQuery.maybeSingle();

  const result = existing
    ? await supabase.from("leagues").update(row).eq("id", existing.id).select("id").single()
    : await supabase.from("leagues").insert(row).select("id").single();

  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 500 });
  return NextResponse.json({ id: result.data.id });
}
