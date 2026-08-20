import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptSecret } from "@/lib/crypto/secretBox";

interface ConnectBody {
  leagueId?: string;
  teamId?: number;
  season?: string;
  leagueName?: string;
  espnS2?: string;
  swid?: string;
}

// Extension-only: espn_s2/SWID arrive already captured via chrome.cookies
// (see extension/entrypoints/background.ts), not typed in by the user —
// reachable only after app/(app)/extension/autopilot-connect has shown the
// specific consent disclosure and the user accepted it.
//
// Signed-in only, deliberately not subscription-gated: connecting a team is
// free for anyone with a Fourth & Long account — it's the actual automated
// *execution* that's the paid Auto-Pilot tier, checked separately (via
// lib/subscriptions/hasActiveAutopilot.ts) at the point something is about
// to act on these credentials, once that execution engine exists. Until
// then this just means "credentials are on file," nothing runs on them yet.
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
  const row = {
    user_id: authed.userId,
    platform: "espn" as const,
    league_name: body.leagueName,
    season: body.season,
    espn_league_id: body.leagueId,
    espn_team_id: body.teamId,
    espn_s2_encrypted: encryptSecret(body.espnS2),
    espn_swid_encrypted: encryptSecret(body.swid),
    autopilot_enabled: true,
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

  const result = existing
    ? await admin.from("leagues").update(row).eq("id", existing.id).select("id").single()
    : await admin.from("leagues").insert(row).select("id").single();

  if (result.error) return NextResponse.json({ error: result.error.message }, { status: 500 });
  return NextResponse.json({ id: result.data.id });
}
