import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { getEspnTeamRosterDetailed } from "@/lib/espn/client";
import { postEspnWaiverTransaction } from "@/lib/espn/write";
import { logEspnAction } from "@/lib/audit/logEspnAction";

// Executes a real ESPN waiver ADD (optionally paired with a DROP) from the
// web dashboard — sibling to .../lineup/route.ts, same auth/paywall/fresh-
// data/audit-log shape, different ESPN transaction type (WAIVER, not
// ROSTER). Kept as a separate route rather than folded into the lineup one
// — a different transaction type with a genuinely different risk profile
// (a DROP releases a player immediately; see the implementation plan's
// risk note), not just a variant of the same action.
interface WaiverClaimRequest {
  addEspnPlayerId: number;
  dropEspnPlayerId?: number | null;
}

function isWaiverClaimRequest(body: unknown): body is WaiverClaimRequest {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  if (typeof b.addEspnPlayerId !== "number") return false;
  return b.dropEspnPlayerId === undefined || b.dropEspnPlayerId === null || typeof b.dropEspnPlayerId === "number";
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  // Hard, server-side gate — nothing below runs until this passes. See
  // .../lineup/route.ts's identical comment: this route IS the backend,
  // so there's no client-side path that could ever bypass it.
  const entitled = await hasActiveAutopilot(authed.userId);
  if (!entitled) return NextResponse.json({ error: "autopilot_required" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isWaiverClaimRequest(body)) {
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
  const dropEspnPlayerId = body.dropEspnPlayerId ?? null;

  try {
    // Always fresh — never trust anything cached from an earlier page
    // load, same discipline as the lineup route.
    const fresh = await getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth);

    if (dropEspnPlayerId !== null) {
      const dropTarget = fresh.players.find((p) => p.espnPlayerId === dropEspnPlayerId);
      if (!dropTarget) {
        return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
      }
    }

    const action = dropEspnPlayerId !== null ? "waiver_add_drop" : "waiver_add";
    const items = { addEspnPlayerId: body.addEspnPlayerId, dropEspnPlayerId };
    try {
      const result = await postEspnWaiverTransaction(
        league.espn_league_id,
        seasonYear,
        league.espn_team_id,
        fresh.scoringPeriodId,
        body.addEspnPlayerId,
        dropEspnPlayerId,
        auth
      );
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action,
        requestPayload: items,
        resultStatus: "success",
        responsePayload: result,
      });
      return NextResponse.json({ ok: true, isPending: result.isPending, items: result.items });
    } catch (err) {
      const message = err instanceof Error ? err.message : "ESPN rejected this claim.";
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action,
        requestPayload: items,
        resultStatus: "error",
        errorMessage: message,
      });
      // 502, not 500 — the request was valid, the upstream ESPN call
      // itself failed. Same distinction as the lineup route.
      return NextResponse.json({ error: message }, { status: 502 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load your roster." },
      { status: 500 }
    );
  }
}
