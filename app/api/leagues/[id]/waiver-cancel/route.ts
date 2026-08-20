import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { postEspnCancelTransaction } from "@/lib/espn/write";
import { logEspnAction } from "@/lib/audit/logEspnAction";

// Cancels a still-pending waiver claim — sibling to .../waiver-claim,
// same auth/paywall/fresh-data/audit-log shape. Paywalled like every other
// execute action (Swap/Fill/Add) rather than treated as free, since
// cancelling is still a real transaction that changes what ESPN will
// actually do, not a passive view.
interface WaiverCancelRequest {
  transactionId: string;
}

function isWaiverCancelRequest(body: unknown): body is WaiverCancelRequest {
  return typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).transactionId === "string";
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const entitled = await hasActiveAutopilot(authed.userId);
  if (!entitled) return NextResponse.json({ error: "autopilot_required" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isWaiverCancelRequest(body)) {
    return NextResponse.json({ error: "Malformed request." }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: league, error: leagueError } = await admin
    .from("leagues")
    .select("*")
    .eq("id", id)
    .eq("user_id", authed.userId)
    .single();
  if (leagueError || !league) {
    return NextResponse.json({ error: "League not found." }, { status: 404 });
  }
  if (league.platform !== "espn") {
    return NextResponse.json({ error: "Waiver claims aren't supported for Sleeper leagues yet." }, { status: 400 });
  }

  const auth = {
    espnS2: decryptSecret(league.espn_s2_encrypted),
    swid: decryptSecret(league.espn_swid_encrypted),
  };
  const seasonYear = Number(league.season);

  try {
    // Always fresh — confirms the claim is still actually pending (it may
    // have already processed, or been cancelled from ESPN's own site,
    // since the page loaded).
    const fresh = await getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth);
    const stillPending = fresh.pendingTransactions.some((t) => t.id === body.transactionId);
    if (!stillPending) {
      return NextResponse.json({ error: "That claim isn't pending anymore — reload and try again." }, { status: 409 });
    }

    try {
      const result = await postEspnCancelTransaction(
        league.espn_league_id,
        seasonYear,
        league.espn_team_id,
        fresh.scoringPeriodId,
        body.transactionId,
        auth
      );
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "waiver_cancel",
        requestPayload: { transactionId: body.transactionId },
        resultStatus: "success",
        responsePayload: result,
      });
      return NextResponse.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "ESPN rejected this cancellation.";
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "waiver_cancel",
        requestPayload: { transactionId: body.transactionId },
        resultStatus: "error",
        errorMessage: message,
      });
      return NextResponse.json({ error: message }, { status: 502 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load your roster." },
      { status: 500 }
    );
  }
}
