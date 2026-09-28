import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { computeTeamDecisions } from "@/lib/autopilot/computeTeamDecisions";
import type { LineupDecision } from "@/lib/autopilot/lineupDecisions";
import type { WaiverDecision } from "@/lib/autopilot/waiverDecisions";
import type { AutopilotLeagueRow, AutopilotRunResult } from "@/lib/autopilot/types";

// How long a decision sits reviewable before executeAutopilotForLeague.ts
// is allowed to act on it — see that file's own comment, and the plan's
// reasoning: hours away from any real NFL lock regardless of DST, but short
// enough that decide-time signals (injury status, snap share) are very
// unlikely to go stale before execute time.
export const DECIDE_HOLD_HOURS = 2;

const KIND_BY_LINEUP_DECISION: Record<LineupDecision["kind"], "lineup_swap" | "lineup_fill" | "lineup_ir"> = {
  swap: "lineup_swap",
  fill: "lineup_fill",
  moveToIR: "lineup_ir",
};

// One league's real Auto-Pilot "decide" pass — computes via
// lib/autopilot/computeTeamDecisions.ts (now protected-player-aware, see
// supabase/migrations/0027_autopilot_protected_players.sql) and persists
// each decision as a pending row instead of executing it. Nothing touches
// ESPN here beyond the read-only fetches computeTeamDecisions itself makes,
// and no audit_log entries are written for individual decisions — nothing
// has actually happened yet; that only gets logged by
// executeAutopilotForLeague.ts once a decision actually runs (or is skipped
// as cancelled). The one exception is the "found nothing to do" sweep
// marker, which is already true the moment decide finishes and won't
// change by execute time, so it's logged here — same as
// runAutopilotForLeague.ts (this function's single-phase predecessor) used
// to log it.
//
// Split out of runAutopilotForLeague.ts alongside executeAutopilotForLeague.ts
// so the daily cron sweep (app/api/cron/autopilot-decide/route.ts) can
// decide well ahead of when app/api/cron/autopilot-run/route.ts executes,
// giving a user who checks in during that window a real chance to see
// what's about to happen and cancel it — see the "Protected players + a
// real decide/hold/review/execute window" plan for the full design.
//
// options exist for a second real caller, app/api/cron/autopilot-
// lineup-recheck/route.ts (added after a real gap was found: the single
// morning decide/execute pass could leave a player started well past a
// late-breaking OUT/inactive that only posts shortly before kickoff) —
// computeWaivers: false skips the waiver side entirely (not time-sensitive
// the same way, and re-running it hourly would just cost real ESPN API
// calls for no benefit); holdHours: 0 means that pass's decisions are
// immediately eligible for execute, since that caller executes right away
// anyway (ignoreHoldWindow: true) but this keeps them pickup-able by the
// next scheduled execute too, if that immediate call somehow fails;
// urgentLineupOnly: true restricts the swap trigger to hard, factual
// signals only (see lineupDecisions.ts's own param comment) — necessary
// because that caller executes immediately with no review window, and a
// softer judgment-call swap could otherwise silently re-fire something a
// user explicitly cancelled during an earlier review window.
export async function decideAutopilotForLeague(
  league: AutopilotLeagueRow,
  admin: ReturnType<typeof createAdminClient>,
  options: { computeWaivers?: boolean; holdHours?: number; urgentLineupOnly?: boolean } = {}
): Promise<AutopilotRunResult> {
  try {
    const entitled = await hasActiveAutopilot(league.user_id);
    if (!entitled) {
      return { leagueId: league.id, status: "skipped_not_entitled" };
    }

    const auth = {
      espnS2: decryptSecret(league.espn_s2_encrypted),
      swid: decryptSecret(league.espn_swid_encrypted),
    };
    const { detailed, lineupDecisions, waiverDecisions } = await computeTeamDecisions({
      admin,
      leagueRowId: league.id,
      settingsSyncedAt: league.settings_synced_at,
      existingTeamName: league.team_name,
      espnLeagueId: league.espn_league_id,
      seasonYear: Number(league.season),
      espnTeamId: league.espn_team_id,
      auth,
      computeWaivers: options.computeWaivers ?? true,
      urgentLineupOnly: options.urgentLineupOnly ?? false,
    });

    const holdHours = options.holdHours ?? DECIDE_HOLD_HOURS;
    const executeAfter = new Date(Date.now() + holdHours * 60 * 60 * 1000).toISOString();
    const rows: Array<{
      league_id: string;
      user_id: string;
      kind: string;
      decision_payload: LineupDecision | WaiverDecision;
      reason: string;
      execute_after: string;
    }> = [
      ...lineupDecisions.map((decision) => ({
        league_id: league.id,
        user_id: league.user_id,
        kind: KIND_BY_LINEUP_DECISION[decision.kind],
        decision_payload: decision,
        reason: decision.reason,
        execute_after: executeAfter,
      })),
      ...waiverDecisions.map((decision) => ({
        league_id: league.id,
        user_id: league.user_id,
        kind: "waiver_claim",
        decision_payload: decision,
        reason: decision.reason,
        execute_after: executeAfter,
      })),
    ];

    let decidedPendingIds: string[] = [];
    if (rows.length > 0) {
      const { data: inserted, error } = await admin.from("autopilot_pending_decisions").insert(rows).select("id");
      if (error) throw new Error(`Couldn't queue pending decisions: ${error.message}`);
      decidedPendingIds = (inserted ?? []).map((r) => r.id);
    } else {
      await logEspnAction({
        userId: league.user_id,
        actor: "autopilot",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "autopilot_sweep",
        requestPayload: { scoringPeriodId: detailed.scoringPeriodId },
        resultStatus: "success",
        responsePayload: { playerCount: detailed.players.length, decisions: 0 },
      });
    }

    return { leagueId: league.id, status: `decided_lineup_${lineupDecisions.length}_waivers_${waiverDecisions.length}`, decidedPendingIds };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error.";
    await logEspnAction({
      userId: league.user_id,
      actor: "autopilot",
      leagueId: league.id,
      espnLeagueId: league.espn_league_id,
      espnTeamId: league.espn_team_id,
      action: "autopilot_sweep",
      requestPayload: {},
      resultStatus: "error",
      errorMessage: message,
    }).catch(() => {});
    return { leagueId: league.id, status: "error", detail: message };
  }
}
