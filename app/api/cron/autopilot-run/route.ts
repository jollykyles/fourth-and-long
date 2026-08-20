import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { syncLeagueSettingsIfStale } from "@/lib/espn/syncLeagueSettings";
import { postEspnLineupTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { computeLineupDecisions, type DecisionRosterPlayer } from "@/lib/autopilot/lineupDecisions";

// Vercel's native Cron Jobs (see vercel.json) issue a GET with
// `Authorization: Bearer $CRON_SECRET` auto-attached — unlike the other
// cron routes in this codebase (signals/refresh, recommendations/generate),
// which predate vercel.json existing at all and are triggered by whatever
// external caller POSTs `x-cron-secret` today. Accepting both here so this
// route works identically whether fired by Vercel's scheduler or a manual
// curl during testing.
function isAuthorizedCronRequest(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const bearer = req.headers.get("authorization");
  if (bearer === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret") === secret;
}

// Phase 2: sweeps every autopilot_enabled league, re-checks entitlement,
// pulls a fresh roster, computes lineup decisions (lib/autopilot/
// lineupDecisions.ts — same-position bench comparison gated on a "sit"
// verdict or OUT/INJURY_RESERVE status, never just "any better rank"),
// and executes each one for real. Waiver claims (Phase 3) aren't wired up
// yet — this only ever touches ROSTER-type lineup transactions.
//
// hasActiveAutopilot fails closed in production today regardless of what
// runs here — AUTOPILOT_PLAN_VARIANT_ID is unset until real billing exists
// (see that file's own comment), so every league in this sweep is currently
// skipped as unentitled in production. Only AUTOPILOT_DEV_BYPASS=true in
// local dev makes a league actually reach the ESPN fetch below.
export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const admin = createAdminClient();
  const { data: leagues, error } = await admin
    .from("leagues")
    .select("*")
    .eq("autopilot_enabled", true)
    .eq("platform", "espn");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const results: Array<{ leagueId: string; status: string; detail?: string }> = [];

  for (const league of leagues ?? []) {
    try {
      const entitled = await hasActiveAutopilot(league.user_id);
      if (!entitled) {
        results.push({ leagueId: league.id, status: "skipped_not_entitled" });
        continue;
      }

      const auth = {
        espnS2: decryptSecret(league.espn_s2_encrypted),
        swid: decryptSecret(league.espn_swid_encrypted),
      };
      const detailed = await getEspnTeamRosterDetailed(
        league.espn_league_id,
        Number(league.season),
        league.espn_team_id,
        auth
      );

      await syncLeagueSettingsIfStale(admin, league.id, league.settings_synced_at, detailed.settings);

      const seasonStr = String(league.season);

      // Match each ESPN roster player to our global sleeper_player_id by
      // name+team — identical approach to app/api/leagues/[id]/roster/
      // route.ts (including the D/ST special-case: ESPN's "Patriots D/ST"
      // vs Sleeper's "New England Patriots" can't be name-matched, but
      // Sleeper's defense player_id is just the team abbreviation).
      const names = detailed.players.map((p) => p.name);
      const { data: candidates } = await admin
        .from("players")
        .select("sleeper_player_id, full_name, nfl_team")
        .in("full_name", names.length > 0 ? names : [""]);
      const nameTeamIndex = buildNameTeamIndex(
        Object.fromEntries(
          (candidates ?? []).map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }])
        )
      );
      const roster: DecisionRosterPlayer[] = detailed.players.map((p) => ({
        espnPlayerId: p.espnPlayerId,
        sleeperPlayerId:
          p.position === "D/ST" ? (p.team ?? null) : p.team ? lookupByNameTeam(nameTeamIndex, p.name, p.team) : null,
        position: p.position,
        lineupSlotId: p.lineupSlotId,
        isStarter: p.isStarter,
        injuryStatus: p.injuryStatus,
      }));

      const [{ data: recommendationRows }, { data: draftBoardRows }] = await Promise.all([
        admin
          .from("recommendations")
          .select("sleeper_player_id, verdict")
          .eq("season", seasonStr)
          .eq("week", detailed.scoringPeriodId),
        admin.from("draft_board_entries").select("sleeper_player_id, position, rank").eq("season", seasonStr),
      ]);

      const decisions = computeLineupDecisions(
        roster,
        detailed.emptyStarterSlots,
        (recommendationRows ?? []).map((r) => ({
          sleeperPlayerId: r.sleeper_player_id,
          verdict: r.verdict as "start" | "sit" | "flex-toss-up" | null,
        })),
        (draftBoardRows ?? []).map((r) => ({
          sleeperPlayerId: r.sleeper_player_id,
          position: r.position,
          rank: r.rank,
        }))
      );

      if (decisions.length === 0) {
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
        results.push({ leagueId: league.id, status: "swept_no_action" });
        continue;
      }

      let executed = 0;
      for (const decision of decisions) {
        const items: EspnLineupMoveItem[] =
          decision.kind === "swap"
            ? [
                {
                  playerId: decision.starterEspnPlayerId,
                  fromLineupSlotId: decision.starterLineupSlotId,
                  toLineupSlotId: decision.benchLineupSlotId,
                },
                {
                  playerId: decision.benchEspnPlayerId,
                  fromLineupSlotId: decision.benchLineupSlotId,
                  toLineupSlotId: decision.starterLineupSlotId,
                },
              ]
            : [
                {
                  playerId: decision.benchEspnPlayerId,
                  fromLineupSlotId: decision.benchLineupSlotId,
                  toLineupSlotId: decision.emptySlotLineupId,
                },
              ];
        const action = decision.kind === "swap" ? "autopilot_lineup_swap" : "autopilot_lineup_fill";

        try {
          const result = await postEspnLineupTransaction(
            league.espn_league_id,
            Number(league.season),
            league.espn_team_id,
            detailed.scoringPeriodId,
            items,
            auth
          );
          // See lib/espn/write.ts's postEspnCancelTransaction comment — a
          // ROSTER transaction going pending isn't confirmed possible, but
          // isn't proven impossible either. Logged honestly either way
          // rather than assuming success.
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action,
            requestPayload: { items, reason: decision.reason },
            resultStatus: result.isPending ? "error" : "success",
            responsePayload: result,
            ...(result.isPending ? { errorMessage: "ESPN queued this instead of applying it (isPending)." } : {}),
          });
          if (!result.isPending) executed++;
        } catch (err) {
          const message = err instanceof Error ? err.message : "ESPN rejected this move.";
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action,
            requestPayload: { items, reason: decision.reason },
            resultStatus: "error",
            errorMessage: message,
          });
        }
      }

      results.push({ leagueId: league.id, status: `swept_${executed}_of_${decisions.length}_executed` });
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
      results.push({ leagueId: league.id, status: "error", detail: message });
    }
  }

  return NextResponse.json({ sweptLeagues: results.length, results });
}
