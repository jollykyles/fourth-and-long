import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_SLOTS_BY_LABEL } from "@/lib/draftPlan/defaultSlots";

// Bearer-token-authed. Assigns (or clears, when sleeperPlayerId is null) one
// slot in the caller's draft plan. Captures the player's rank at the moment
// of assignment as baseline_rank — GET /api/extension/draft-plan compares
// that against their CURRENT rank to show whether they're trending up.
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await req.json().catch(() => null);
  const leagueId: string | undefined = body?.leagueId;
  const teamId: number | undefined = body?.teamId;
  const slotLabel: string | undefined = body?.slotLabel;
  const season: string = body?.season ? String(body.season) : String(new Date().getFullYear());
  const sleeperPlayerId: string | null = body?.sleeperPlayerId ?? null;

  if (!leagueId || typeof teamId !== "number" || !Number.isFinite(teamId) || !slotLabel) {
    return NextResponse.json({ error: "leagueId, teamId, and slotLabel are required." }, { status: 400 });
  }
  const slotDef = DEFAULT_SLOTS_BY_LABEL.get(slotLabel);
  if (!slotDef) return NextResponse.json({ error: `Unknown slot "${slotLabel}".` }, { status: 400 });

  const admin = createAdminClient();

  let baselineRank: number | null = null;
  if (sleeperPlayerId) {
    const { data: entry } = await admin
      .from("draft_board_entries")
      .select("rank")
      .eq("season", season)
      .eq("sleeper_player_id", sleeperPlayerId)
      .maybeSingle();
    baselineRank = entry?.rank ?? null;
  }

  const { error } = await admin.from("draft_plan_slots").upsert(
    {
      user_id: authed.userId,
      espn_league_id: leagueId,
      espn_team_id: teamId,
      slot_label: slotDef.slotLabel,
      slot_order: slotDef.slotOrder,
      eligible_positions: slotDef.eligiblePositions,
      sleeper_player_id: sleeperPlayerId,
      baseline_rank: sleeperPlayerId ? baselineRank : null,
      assigned_at: sleeperPlayerId ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,espn_league_id,espn_team_id,slot_label" }
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
