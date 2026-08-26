import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { postEspnLineupTransaction, postEspnWaiverTransaction, postEspnFreeAgentTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { IR_SLOT_ID, getEspnTeamRoster } from "@/lib/espn/client";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { logEspnAction } from "@/lib/audit/logEspnAction";
import { computeTeamDecisions } from "@/lib/autopilot/computeTeamDecisions";
import { computeFaabBid, type FaabAggressiveness } from "@/lib/autopilot/faabBid";
import { getNflState } from "@/lib/sleeper/client";
import { SLEEPER_TO_SCHEMA_SEASON_TYPE } from "@/lib/signals/closeCallFlags";
import { syncPlayers } from "@/lib/players/sync";
import { refreshWeeklySignals } from "@/lib/signals/refresh";
import { generateWeeklyRecommendations } from "@/lib/recommendations/generate";
import { refreshPlayerNews } from "@/lib/signals/newsFingerprint";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { mapWithConcurrency } from "@/lib/concurrency";

// Vercel's default function timeout (10s on Hobby) is well under what this
// route now actually takes — confirmed live: syncing the ~12k-player cache
// alone took ~11s in testing, before signals/recommendations/the per-league
// sweep even start. 60 is the Hobby-plan ceiling; a genuinely larger sweep
// (many leagues, many close calls needing a Claude call) could still exceed
// even this and needs revisiting if that happens, but this closes the gap
// between what the route now does and what Vercel was ever told to allow it.
export const maxDuration = 60;

interface ManagedLeagueRow {
  id: string;
  espn_league_id: string;
  espn_team_id: number;
  season: string;
  espn_s2_encrypted: string;
  espn_swid_encrypted: string;
}

// Runs once per cron invocation, before generateWeeklyRecommendations, so
// today's news can actually influence today's recommendations rather than
// only tomorrow's — the per-league execution loop later in this route
// fetches each roster again anyway (fresh, right before writing), so this
// isn't reusable from there without introducing exactly the one-day-lag bug
// this exists to avoid. Pure reads with no side effects on any specific
// league, unlike the execution loop below (which has real write side
// effects and must stay sequential) — these run concurrently.
//
// Resolves each roster player to BOTH its espnPlayerId (player_news_events
// is ESPN-native, see that table's own migration comment) and a
// sleeper_player_id (the transitional bridge into the still-sleeper-id-
// keyed recommendations pipeline — see lib/signals/newsFingerprint.ts's own
// comment on why this pairing is computed here rather than in that file). A
// failure fetching any one league's roster just means that league's players
// get no news coverage this run, not a broken cron.
async function refreshNewsForManagedRosters(
  leagues: ManagedLeagueRow[],
  admin: ReturnType<typeof createAdminClient>
): Promise<Map<string, number>> {
  const sleeperToEspn = new Map<string, number>();
  if (leagues.length === 0) return sleeperToEspn;

  const perLeagueRosters = await mapWithConcurrency(leagues, 5, async (league) => {
    try {
      const auth = {
        espnS2: decryptSecret(league.espn_s2_encrypted),
        swid: decryptSecret(league.espn_swid_encrypted),
      };
      return await getEspnTeamRoster(league.espn_league_id, Number(league.season), league.espn_team_id, auth);
    } catch (err) {
      console.error("autopilot-run: roster pre-fetch failed for league", league.id, err);
      return [];
    }
  });
  const allPlayers = perLeagueRosters.flat();
  if (allPlayers.length === 0) return sleeperToEspn;

  // Same name+team matching lib/autopilot/computeTeamDecisions.ts already
  // does per-league — reused here, not reimplemented.
  const teams = [...new Set(allPlayers.map((p) => p.team).filter((t): t is string => !!t))];
  const { data: candidates } = await admin
    .from("players")
    .select("sleeper_player_id, full_name, nfl_team")
    .in("nfl_team", teams.length > 0 ? teams : [""]);
  const nameTeamIndex = buildNameTeamIndex(
    Object.fromEntries((candidates ?? []).map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }]))
  );
  for (const p of allPlayers) {
    const sleeperPlayerId =
      p.position === "D/ST" ? (p.team ?? null) : p.team ? lookupByNameTeam(nameTeamIndex, p.name, p.team) : null;
    if (sleeperPlayerId) sleeperToEspn.set(sleeperPlayerId, p.espnPlayerId);
  }

  try {
    await refreshPlayerNews([...new Set(allPlayers.map((p) => p.espnPlayerId))]);
  } catch (err) {
    console.error("autopilot-run: news refresh failed", err);
  }

  return sleeperToEspn;
}

// Feeds the decision engines' "verdict" trigger (lib/autopilot/
// lineupDecisions.ts's sit/start check) and the sleeper_player_id matching
// every decision depends on. Confirmed via a real production check: neither
// of these ever had a schedule anywhere — not in vercel.json, not a GitHub
// Action, nothing — despite their own route comments already flagging this
// as an open question ("whatever external caller POSTs x-cron-secret
// today"). That question was never actually answered; the recommendations
// table has been empty in production the whole time, meaning the "sit"
// trigger has never once fired live. Chained here (direct function calls,
// not a self-fetch — see lib/recommendations/generate.ts's comment on why)
// so the whole pipeline runs inside the one cron slot this project already
// has, in the right order, every day this route fires. Best-effort: a
// failure in any one step must never abort the actual autopilot sweep below
// it, which is why each is caught independently rather than let to throw.
async function refreshDecisionInputs(newsPlayerMap: Map<string, number>): Promise<void> {
  let nflState;
  try {
    nflState = await getNflState();
  } catch (err) {
    console.error("autopilot-run: couldn't resolve current NFL week", err);
    return;
  }

  try {
    await syncPlayers();
  } catch (err) {
    console.error("autopilot-run: players sync failed", err);
  }

  const seasonType = SLEEPER_TO_SCHEMA_SEASON_TYPE[nflState.season_type];
  // Mirrors lib/signals/closeCallFlags.ts's own choice: nothing meaningful
  // to refresh outside an active preseason/regular-season week.
  if (seasonType !== "PRE" && seasonType !== "REG") return;

  const apiKey = process.env.SPORTRADAR_API_KEY;
  const accessLevel = process.env.SPORTRADAR_ACCESS_LEVEL as "trial" | "production" | undefined;
  if (apiKey && accessLevel) {
    try {
      await refreshWeeklySignals({
        seasonYear: Number(nflState.season),
        seasonType,
        week: nflState.week,
        sportradarApiKey: apiKey,
        sportradarAccessLevel: accessLevel,
      });
    } catch (err) {
      console.error("autopilot-run: signals refresh failed", err);
    }
  } else {
    console.error("autopilot-run: Sportradar env vars not configured, skipping signals refresh");
  }

  try {
    await generateWeeklyRecommendations({ season: nflState.season, week: nflState.week, seasonType, newsPlayerMap });
  } catch (err) {
    console.error("autopilot-run: recommendation generation failed", err);
  }
}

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

// Sweeps every autopilot_enabled league, re-checks entitlement, and
// EXECUTES whatever lib/autopilot/computeTeamDecisions.ts decides (the
// same computation app/api/leagues/[id]/suggestions/route.ts uses to show
// free, non-executing suggestions to every connected ESPN league — this
// route is the paid half of that split, not a separate brain). Waiver
// claims auto-execute for both rotating-priority and FAAB leagues — a
// FAAB claim's bid amount is sized by lib/autopilot/faabBid.ts, using the
// league's own leagues.faab_bid_aggressiveness setting, and only proceeds
// when the remaining budget is actually known (falls back to an advisory
// log entry otherwise — see the FAAB branch below).
//
// hasActiveAutopilot now checks real Stripe-backed subscriptions rows
// (see that file's own comment) — a league only reaches the ESPN fetch
// below once its owner has actually paid (or has an admin grant).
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

  // Queried once, reused both for the news pre-pass (read-only, concurrent)
  // and the execution loop below (sequential, real writes) — avoids a
  // second identical query.
  const newsPlayerMap = await refreshNewsForManagedRosters(leagues ?? [], admin);
  await refreshDecisionInputs(newsPlayerMap);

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
      const { detailed, lineupDecisions, waiverDecisions } = await computeTeamDecisions({
        admin,
        leagueRowId: league.id,
        settingsSyncedAt: league.settings_synced_at,
        existingTeamName: league.team_name,
        espnLeagueId: league.espn_league_id,
        seasonYear: Number(league.season),
        espnTeamId: league.espn_team_id,
        auth,
      });

      let executed = 0;
      for (const decision of lineupDecisions) {
        const items: EspnLineupMoveItem[] =
          decision.kind === "swap"
            ? [
                { playerId: decision.starterEspnPlayerId, fromLineupSlotId: decision.starterLineupSlotId, toLineupSlotId: decision.benchLineupSlotId },
                { playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: decision.starterLineupSlotId },
              ]
            : decision.kind === "fill"
              ? [{ playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: decision.emptySlotLineupId }]
              : [{ playerId: decision.benchEspnPlayerId, fromLineupSlotId: decision.benchLineupSlotId, toLineupSlotId: IR_SLOT_ID }];
        const action =
          decision.kind === "swap" ? "autopilot_lineup_swap" : decision.kind === "fill" ? "autopilot_lineup_fill" : "autopilot_lineup_ir";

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

      // Confirmed via a real captured mTransactions2 response (the
      // league's own "Transaction Counter" page): acquisitionLimit is the
      // season-cumulative cap, matchupAcquisitionLimit the per-week one,
      // both -1 ("no limit") normalized to null by lib/espn/client.ts.
      // Blindly claiming past either would just get rejected by ESPN, but
      // checking here means a skipped claim is logged as a deliberate
      // advisory rather than surfacing as a confusing ESPN error.
      const seasonLimit = detailed.settings.acquisitionLimit;
      const seasonUsed = detailed.transactionCounter?.acquisitions ?? 0;
      const seasonRemaining = seasonLimit === null ? Infinity : Math.max(0, seasonLimit - seasonUsed);
      const weeklyLimit = detailed.settings.matchupAcquisitionLimit;
      const weeklyUsed = detailed.transactionCounter?.matchupAcquisitionTotals[String(detailed.scoringPeriodId)] ?? 0;
      const weeklyRemaining = weeklyLimit === null ? Infinity : Math.max(0, weeklyLimit - weeklyUsed);
      const acquisitionsRemaining = Math.min(seasonRemaining, weeklyRemaining);

      // Confirmed via a real captured pending FAAB claim: acquisitionBudget
      // is the league-wide total, acquisitionBudgetSpent only reflects
      // ESPN-processed spend — it was never confirmed whether a still-
      // PENDING bid already counts against it, so this subtracts this
      // team's own pending FAAB bid amounts too. Worst case if ESPN's own
      // acquisitionBudgetSpent already includes them, this under-counts
      // remaining budget (bids smaller than they could be) rather than
      // over-committing past what's actually left — the safe direction to
      // be wrong in for spending real budget autonomously.
      const pendingFaabSpend = detailed.pendingTransactions.reduce((sum, t) => sum + (t.bidAmount ?? 0), 0);
      let faabBudgetRemaining =
        detailed.settings.acquisitionBudget === null
          ? null
          : Math.max(0, detailed.settings.acquisitionBudget - (detailed.transactionCounter?.acquisitionBudgetSpent ?? 0) - pendingFaabSpend);

      let waiversExecuted = 0;
      for (const decision of waiverDecisions) {
        const isFaab = detailed.settings.waiverType === "faab";
        if (waiversExecuted >= acquisitionsRemaining) {
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action: "autopilot_waiver_advisory",
            requestPayload: { ...decision },
            resultStatus: "success",
            responsePayload: {
              note: "Skipped — league's acquisition limit reached.",
              seasonRemaining,
              weeklyRemaining,
            },
          });
          continue;
        }
        // Only meaningful when isFaab — computed even for a rotating-
        // priority league for simplicity, just unused there.
        let faabBidAmount: number | null = null;
        if (isFaab) {
          if (faabBudgetRemaining === null || faabBudgetRemaining <= 0) {
            await logEspnAction({
              userId: league.user_id,
              actor: "autopilot",
              leagueId: league.id,
              espnLeagueId: league.espn_league_id,
              espnTeamId: league.espn_team_id,
              action: "autopilot_waiver_advisory",
              requestPayload: { ...decision },
              resultStatus: "success",
              responsePayload: {
                note:
                  faabBudgetRemaining === null
                    ? "FAAB league — remaining budget unknown, needs manual review."
                    : "FAAB league — no budget remaining this claim would fit.",
              },
            });
            continue;
          }
          // dropRank null (the drop candidate isn't ranked at all) is
          // treated as the largest possible rank improvement, same
          // direction as the rest of this project's "unranked is worse
          // than any ranked player" convention.
          const rankGap = decision.dropRank === null ? Infinity : Math.max(0, decision.dropRank - decision.addRank);
          const aggressiveness: FaabAggressiveness = league.faab_bid_aggressiveness === "aggressive" ? "aggressive" : "conservative";
          faabBidAmount = computeFaabBid(Number.isFinite(rankGap) ? rankGap : 999, faabBudgetRemaining, aggressiveness);
        }
        try {
          // Confirmed via two different real captures: a genuinely
          // uncontested player (status "FREEAGENT") and one actually
          // restricted by waivers (status "WAIVERS") need two different
          // transaction types — see lib/espn/write.ts's
          // postEspnFreeAgentTransaction vs postEspnWaiverTransaction.
          const result =
            decision.addStatus === "FREEAGENT"
              ? await postEspnFreeAgentTransaction(
                  league.espn_league_id,
                  Number(league.season),
                  league.espn_team_id,
                  detailed.scoringPeriodId,
                  decision.addEspnPlayerId,
                  decision.dropEspnPlayerId,
                  auth
                )
              : // faabBidAmount is null for a rotating-priority league (the
                // confirmed bidAmount: null case) and a real dollar amount
                // for FAAB, computed above.
                await postEspnWaiverTransaction(
                  league.espn_league_id,
                  Number(league.season),
                  league.espn_team_id,
                  detailed.scoringPeriodId,
                  decision.addEspnPlayerId,
                  decision.dropEspnPlayerId,
                  faabBidAmount,
                  auth
                );
          // Unlike a ROSTER swap, a WAIVER claim going pending is the
          // normal, expected outcome (a genuine queued claim processed on
          // the league's scheduled day) — not an error condition. A
          // FREEAGENT claim is confirmed to always execute instantly, so
          // this success branch covers both cases correctly either way.
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action: "autopilot_waiver_claim",
            requestPayload: { ...decision, faabBidAmount },
            resultStatus: "success",
            responsePayload: result,
          });
          waiversExecuted++;
          if (isFaab && faabBidAmount !== null && faabBudgetRemaining !== null) {
            faabBudgetRemaining -= faabBidAmount;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : "ESPN rejected this claim.";
          await logEspnAction({
            userId: league.user_id,
            actor: "autopilot",
            leagueId: league.id,
            espnLeagueId: league.espn_league_id,
            espnTeamId: league.espn_team_id,
            action: "autopilot_waiver_claim",
            requestPayload: { ...decision },
            resultStatus: "error",
            errorMessage: message,
          });
        }
      }

      if (lineupDecisions.length === 0 && waiverDecisions.length === 0) {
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

      results.push({
        leagueId: league.id,
        status: `swept_lineup_${executed}_of_${lineupDecisions.length}_waivers_${waiversExecuted}_of_${waiverDecisions.length}`,
      });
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
