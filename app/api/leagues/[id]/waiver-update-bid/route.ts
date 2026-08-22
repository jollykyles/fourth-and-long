import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { postEspnUpdateBidTransaction } from "@/lib/espn/write";
import { logEspnAction } from "@/lib/audit/logEspnAction";

// Raises or lowers the bid on a still-pending FAAB claim — sibling to
// .../waiver-cancel, same auth/paywall/fresh-data/audit-log shape, but
// hits the different confirmed endpoint (postEspnUpdateBidTransaction)
// rather than resubmitting a new claim.
interface WaiverUpdateBidRequest {
  transactionId: string;
  bidAmount: number;
}

function isWaiverUpdateBidRequest(body: unknown): body is WaiverUpdateBidRequest {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return typeof b.transactionId === "string" && typeof b.bidAmount === "number" && b.bidAmount >= 0;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const entitled = await hasActiveAutopilot(authed.userId);
  if (!entitled) return NextResponse.json({ error: "autopilot_required" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isWaiverUpdateBidRequest(body)) {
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
    // Always fresh — confirms the claim is still actually pending, same
    // discipline as waiver-cancel.
    const fresh = await getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth);
    const stillPending = fresh.pendingTransactions.some((t) => t.id === body.transactionId);
    if (!stillPending) {
      return NextResponse.json({ error: "That claim isn't pending anymore — reload and try again." }, { status: 409 });
    }

    try {
      const result = await postEspnUpdateBidTransaction(
        league.espn_league_id,
        seasonYear,
        league.espn_team_id,
        body.transactionId,
        body.bidAmount,
        auth
      );
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "waiver_update_bid",
        requestPayload: { transactionId: body.transactionId, bidAmount: body.bidAmount },
        resultStatus: "success",
        responsePayload: result,
      });
      return NextResponse.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "ESPN rejected this bid update.";
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action: "waiver_update_bid",
        requestPayload: { transactionId: body.transactionId, bidAmount: body.bidAmount },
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
