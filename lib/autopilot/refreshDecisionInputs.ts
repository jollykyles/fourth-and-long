import "server-only";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { syncPlayers } from "@/lib/players/sync";
import { refreshWeeklySignals } from "@/lib/signals/refresh";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";

// Feeds the decision engines' "verdict" trigger (lib/autopilot/
// lineupDecisions.ts's sit/start check) and every other signal
// computeTeamDecisions.ts reads. Shared by every cron route that calls
// decideAutopilotForLeague — app/api/cron/autopilot-decide/route.ts (the
// once-daily full decide pass) and app/api/cron/autopilot-lineup-recheck/
// route.ts (the hourly-on-game-days lineup-only safety pass, added after a
// real gap was found: the single morning decide/execute pass could leave a
// player started well past a late-breaking OUT/inactive that only posts
// shortly before kickoff). Extracted here rather than left duplicated
// between the two routes.
//
// Cheap to call repeatedly: refreshWeeklySignals/generateWeeklyRecommendations
// are keyed by (signal_hash, news_fingerprint) — a signal that hasn't
// actually changed since the last call is a cache hit, not a fresh Claude
// call, so running this hourly on game days costs real money only when
// something genuinely changed, which is exactly when it should.
//
// Best-effort: a failure in any one step must never abort the actual
// decide sweep that follows, which is why each step is caught
// independently rather than let to throw.
//
// generateWeeklyRecommendations now covers every fantasy-relevant player
// with a resolved espn_player_id (lib/players/syncEspnIdentity.ts), not
// just this run's Auto-Pilot rosters — that identity mapping is kept
// fresh by app/api/cron/refresh-player-intelligence/route.ts, deliberately
// NOT re-synced here too (it took ~16s in testing; this route's own
// budget is already tight without adding it).
export async function refreshDecisionInputs(routeName: string): Promise<void> {
  let nflState;
  try {
    nflState = await getNflState();
  } catch (err) {
    console.error(`${routeName}: couldn't resolve current NFL week`, err);
    return;
  }

  try {
    await syncPlayers();
  } catch (err) {
    console.error(`${routeName}: players sync failed`, err);
  }

  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  // Mirrors lib/signals/closeCallFlags.ts's own choice: nothing meaningful
  // to refresh outside an active preseason/regular-season week.
  if (seasonType !== "PRE" && seasonType !== "REG") return;

  try {
    await refreshWeeklySignals({
      seasonYear: Number(nflState.season),
      seasonType,
      week: nflState.week,
      // Real target/red-zone-usage stats (lib/signals/usageStats.ts) —
      // the SAME Sportradar env vars preseasonStats.ts already uses for
      // its own, separate schedule/statistics endpoint family (confirmed
      // live: unlike the injuries product, this trial key does have real
      // access to it). Genuinely optional here: refreshWeeklySignals
      // degrades gracefully to skipping usage stats if either is unset.
      sportradarApiKey: process.env.SPORTRADAR_API_KEY,
      sportradarAccessLevel: process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined,
    });
  } catch (err) {
    console.error(`${routeName}: signals refresh failed`, err);
  }

  try {
    await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType });
  } catch (err) {
    console.error(`${routeName}: recommendation generation failed`, err);
  }
}
