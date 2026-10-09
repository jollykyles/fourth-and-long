import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getEspnFreeAgents } from "@/lib/espn/freeAgents";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { getNflState } from "@/lib/sleeper/client";

// Skill positions only — D/ST and K are never a real "stash while hurt,
// use once healthy" play in fantasy, so there's no reason to spend two
// more free-agent fetches checking them.
const STASH_CHECK_POSITIONS: Array<{ slotId: number; label: string }> = [
  { slotId: 0, label: "QB" },
  { slotId: 2, label: "RB" },
  { slotId: 4, label: "WR" },
  { slotId: 6, label: "TE" },
];

export interface StashCandidateItem {
  espnPlayerId: number;
  name: string;
  position: string;
  team: string | null;
  draftBoardRank: number | null;
  returnEstimate: string | null;
  reasoning: string;
}

// Cross-references the global, player-level stash_candidates table
// (lib/stash/computeStashCandidates.ts — "is this player worth stashing
// at all") against THIS league's actual free-agent pool — whether a
// stash-worthy player is actually available to add is a real per-league
// question that table deliberately doesn't try to answer itself.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const admin = createAdminClient();
  const { data: league, error } = await admin.from("leagues").select("*").eq("id", id).eq("user_id", authed.userId).single();
  if (error || !league) return NextResponse.json({ error: "League not found." }, { status: 404 });
  if (league.platform !== "espn") return NextResponse.json({ items: [] }, { headers: { "Cache-Control": "no-store" } });

  try {
    const nflState = await getNflState();
    const { data: stashRows } = await admin
      .from("stash_candidates")
      .select("sleeper_player_id, return_estimate, reasoning, draft_board_rank")
      .eq("season", nflState.season)
      .eq("is_stash_worthy", true);
    if (!stashRows || stashRows.length === 0) {
      return NextResponse.json({ items: [] }, { headers: { "Cache-Control": "no-store" } });
    }

    const { data: playerRows } = await admin
      .from("players")
      .select("sleeper_player_id, espn_player_id")
      .in(
        "sleeper_player_id",
        stashRows.map((r) => r.sleeper_player_id)
      )
      .not("espn_player_id", "is", null);
    const stashByEspnId = new Map(
      (playerRows ?? [])
        .map((p) => {
          const stash = stashRows.find((r) => r.sleeper_player_id === p.sleeper_player_id);
          return stash && p.espn_player_id !== null ? ([p.espn_player_id, stash] as const) : null;
        })
        .filter((x): x is readonly [number, (typeof stashRows)[number]] => x !== null)
    );
    if (stashByEspnId.size === 0) {
      return NextResponse.json({ items: [] }, { headers: { "Cache-Control": "no-store" } });
    }

    const auth = { espnS2: decryptSecret(league.espn_s2_encrypted), swid: decryptSecret(league.espn_swid_encrypted) };
    const seasonYear = Number(league.season);
    const detailed = await getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth);

    const items: StashCandidateItem[] = [];
    for (const { slotId } of STASH_CHECK_POSITIONS) {
      const freeAgents = await getEspnFreeAgents(league.espn_league_id, seasonYear, detailed.scoringPeriodId, slotId, auth);
      for (const fa of freeAgents) {
        const stash = stashByEspnId.get(fa.espnPlayerId);
        if (!stash) continue;
        items.push({
          espnPlayerId: fa.espnPlayerId,
          name: fa.name,
          position: fa.position,
          team: fa.team,
          draftBoardRank: stash.draft_board_rank,
          returnEstimate: stash.return_estimate,
          reasoning: stash.reasoning,
        });
      }
    }
    items.sort((a, b) => (a.draftBoardRank ?? Infinity) - (b.draftBoardRank ?? Infinity));

    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't load stash candidates." }, { status: 500 });
  }
}
