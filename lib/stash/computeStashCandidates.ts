import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllPages } from "@/lib/supabase/fetchAllPages";
import { generateStashAssessment } from "@/lib/claude/generateStashAssessment";
import { getNflState } from "@/lib/sleeper/client";

// The two real, genuinely-multi-week ESPN/Sleeper injury_status values —
// deliberately excludes plain "Out" (usually just this week, not a real
// stash situation) and "Doubtful"/"Questionable" (not even confirmed out
// yet). Confirmed live, 2026-10-09: 317 players carry some "out"-ish
// status at any given time, the overwhelming majority irrelevant bench
// players — cross-referencing against a real draft-board rank below is
// what actually narrows this to players worth spending a Claude call on.
const STASH_ELIGIBLE_STATUSES = new Set(["IR", "PUP"]);

export interface StashCandidateResult {
  candidatesConsidered: number;
  assessed: number;
  cacheHits: number;
  errors: number;
}

// Runs player-by-player, not per-league — being worth a stash is a
// property of the player, not any one league (see this feature's own
// migration comment). app/api/leagues/[id]/stash-candidates/route.ts is
// the per-league read side, cross-referencing this global table against
// one league's actual free-agent pool.
export async function computeStashCandidates(): Promise<StashCandidateResult> {
  const admin = createAdminClient();
  const nflState = await getNflState();
  const season = nflState.season;

  const { data: injuredPlayers } = await admin
    .from("players")
    .select("sleeper_player_id, full_name, position, nfl_team")
    .in("injury_status", [...STASH_ELIGIBLE_STATUSES]);
  if (!injuredPlayers || injuredPlayers.length === 0) {
    return { candidatesConsidered: 0, assessed: 0, cacheHits: 0, errors: 0 };
  }

  const draftBoardRows = await fetchAllPages<{ sleeper_player_id: string; rank: number }>((offset) =>
    admin.from("draft_board_entries").select("sleeper_player_id, rank").eq("season", season).range(offset, offset + 999)
  );
  const rankById = new Map(draftBoardRows.map((r) => [r.sleeper_player_id, r.rank]));

  // Only players who were actually notable enough to be drafted-board-
  // ranked at all — reuses the existing top-12/24-per-position cap
  // (lib/autopilot/waiverDecisions.ts's own established "unranked isn't
  // automatically worthless, but IS a reasonable floor for 'was this
  // player a real fantasy asset'" logic) instead of inventing a new,
  // separate talent threshold.
  const candidates = injuredPlayers.filter((p) => rankById.has(p.sleeper_player_id));

  let assessed = 0;
  let cacheHits = 0;
  let errors = 0;

  for (const player of candidates) {
    try {
      const { data: recentRecs } = await admin
        .from("recommendations")
        .select("verdict, reasoning_markdown, generated_at")
        .eq("sleeper_player_id", player.sleeper_player_id)
        .order("generated_at", { ascending: false })
        .limit(1);
      const latestRec = recentRecs?.[0];
      // No real reasoning to assess yet — skip rather than guess. The
      // regular recommendation pipeline will produce one soon; this
      // candidate is picked up on a later run once it does.
      if (!latestRec || !latestRec.reasoning_markdown) continue;

      const { data: existing } = await admin
        .from("stash_candidates")
        .select("based_on_recommendation_at")
        .eq("sleeper_player_id", player.sleeper_player_id)
        .eq("season", season)
        .maybeSingle();
      if (existing && existing.based_on_recommendation_at === latestRec.generated_at) {
        cacheHits++;
        continue;
      }

      const assessment = await generateStashAssessment({
        playerName: player.full_name ?? player.sleeper_player_id,
        position: player.position,
        nflTeam: player.nfl_team,
        draftBoardRank: rankById.get(player.sleeper_player_id) ?? null,
        mostRecentVerdict: latestRec.verdict ?? "unknown",
        mostRecentReasoning: latestRec.reasoning_markdown,
      });

      await admin.from("stash_candidates").upsert(
        {
          sleeper_player_id: player.sleeper_player_id,
          season,
          is_stash_worthy: assessment.isStashWorthy,
          return_estimate: assessment.returnEstimate,
          reasoning: assessment.reasoning,
          draft_board_rank: rankById.get(player.sleeper_player_id) ?? null,
          based_on_recommendation_at: latestRec.generated_at,
          model: assessment.model,
          generated_at: new Date().toISOString(),
        },
        { onConflict: "sleeper_player_id,season" }
      );
      assessed++;
    } catch (err) {
      console.error(`computeStashCandidates: failed for ${player.sleeper_player_id}`, err);
      errors++;
    }
  }

  return { candidatesConsidered: candidates.length, assessed, cacheHits, errors };
}
