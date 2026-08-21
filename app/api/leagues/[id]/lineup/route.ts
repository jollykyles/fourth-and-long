import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { decryptSecret } from "@/lib/crypto/secretBox";
import { hasActiveAutopilot } from "@/lib/subscriptions/hasActiveAutopilot";
import { getEspnTeamRosterDetailed, IR_SLOT_ID } from "@/lib/espn/client";
import { postEspnLineupTransaction, type EspnLineupMoveItem } from "@/lib/espn/write";
import { logEspnAction } from "@/lib/audit/logEspnAction";

// Executes a real ESPN lineup swap/fill from the web dashboard — separate
// from GET .../roster (which stays read-only) to keep that route's already
// substantial Sleeper/ESPN branching, name-matching, and close-call-flag
// logic from also carrying mutation blast radius.
//
// The client sends INTENT (which two players), never slot ids. This route
// always resolves current slot ids itself from a fresh ESPN fetch, made on
// every request — a dashboard tab can sit open far longer than the
// browser extension typically does (which polls every 20s), so a stale
// client-supplied slot id is a real possibility here in a way it mostly
// isn't there. Resolving fresh server-side means a stale client literally
// can't construct a wrong transaction, because it never gets a vote on
// slot ids at all.
type LineupRequest =
  | { kind: "swap"; starterEspnPlayerId: number; benchEspnPlayerId: number }
  | { kind: "fill"; emptySlotLineupId: number; benchEspnPlayerId: number }
  | { kind: "moveToIR"; benchEspnPlayerId: number }
  // ESPN's own recommendation (lib/espn/recommendations.ts) already comes
  // back as a ready-to-send items array, sometimes bundling several moves
  // in one transaction (confirmed: a real capture had 3) — unlike the
  // other kinds, the client supplies fromLineupSlotId/toLineupSlotId
  // directly (it got them from ESPN moments earlier), but this route
  // still re-validates each fromLineupSlotId against a fresh fetch before
  // sending anything, same "server resolves what's actually true right
  // now" discipline as every other kind here.
  | { kind: "espnRecommendation"; items: Array<{ espnPlayerId: number; fromLineupSlotId: number; toLineupSlotId: number }> };

function isLineupRequest(body: unknown): body is LineupRequest {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  if (b.kind === "swap") return typeof b.starterEspnPlayerId === "number" && typeof b.benchEspnPlayerId === "number";
  if (b.kind === "fill") return typeof b.emptySlotLineupId === "number" && typeof b.benchEspnPlayerId === "number";
  if (b.kind === "moveToIR") return typeof b.benchEspnPlayerId === "number";
  if (b.kind === "espnRecommendation") {
    return (
      Array.isArray(b.items) &&
      b.items.length > 0 &&
      b.items.every(
        (i) =>
          typeof i === "object" &&
          i !== null &&
          typeof (i as Record<string, unknown>).espnPlayerId === "number" &&
          typeof (i as Record<string, unknown>).fromLineupSlotId === "number" &&
          typeof (i as Record<string, unknown>).toLineupSlotId === "number"
      )
    );
  }
  return false;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  // Hard, server-side gate — nothing below this runs, no ESPN call, no
  // audit row, until this passes. Stricter than the extension's equivalent
  // check can ever be: that one is necessarily re-verified client-side
  // because the extension's write goes straight from the browser to ESPN,
  // bypassing this backend entirely. This route IS the backend, so there's
  // no client-side path that could ever bypass this.
  const entitled = await hasActiveAutopilot(authed.userId);
  if (!entitled) return NextResponse.json({ error: "autopilot_required" }, { status: 403 });

  const body = (await req.json().catch(() => null)) as unknown;
  if (!isLineupRequest(body)) {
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
    return NextResponse.json({ error: "Lineup changes aren't supported for Sleeper leagues yet." }, { status: 400 });
  }

  const auth = {
    espnS2: decryptSecret(league.espn_s2_encrypted),
    swid: decryptSecret(league.espn_swid_encrypted),
  };
  const seasonYear = Number(league.season);

  try {
    // Always fresh — never trust anything cached from an earlier page load,
    // this request's own auth check included (entitlement could have
    // changed since the page loaded; a fresh roster fetch is also the only
    // way to know the current slot ids at all).
    const fresh = await getEspnTeamRosterDetailed(league.espn_league_id, seasonYear, league.espn_team_id, auth);

    let items: EspnLineupMoveItem[];
    if (body.kind === "swap") {
      const starter = fresh.players.find((p) => p.espnPlayerId === body.starterEspnPlayerId);
      const bench = fresh.players.find((p) => p.espnPlayerId === body.benchEspnPlayerId);
      if (!starter || !bench) {
        return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
      }
      if (!starter.isStarter || bench.isStarter) {
        return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
      }
      items = [
        { playerId: starter.espnPlayerId, fromLineupSlotId: starter.lineupSlotId, toLineupSlotId: bench.lineupSlotId },
        { playerId: bench.espnPlayerId, fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: starter.lineupSlotId },
      ];
    } else if (body.kind === "fill") {
      const bench = fresh.players.find((p) => p.espnPlayerId === body.benchEspnPlayerId);
      if (!bench || bench.isStarter) {
        return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
      }
      const stillEmpty = fresh.emptyStarterSlots.some((s) => s.lineupSlotId === body.emptySlotLineupId);
      if (!stillEmpty) {
        return NextResponse.json({ error: "That slot isn't empty anymore." }, { status: 409 });
      }
      items = [{ playerId: bench.espnPlayerId, fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: body.emptySlotLineupId }];
    } else if (body.kind === "moveToIR") {
      // Confirmed via a real captured move-to-IR/back-to-bench/back-to-IR
      // sequence — a plain LINEUP item, same as swap/fill, just targeting
      // IR_SLOT_ID (see lib/espn/client.ts).
      const bench = fresh.players.find((p) => p.espnPlayerId === body.benchEspnPlayerId);
      if (!bench || bench.isStarter || bench.lineupSlotId === IR_SLOT_ID) {
        return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
      }
      items = [{ playerId: bench.espnPlayerId, fromLineupSlotId: bench.lineupSlotId, toLineupSlotId: IR_SLOT_ID }];
    } else {
      const resolved: EspnLineupMoveItem[] = [];
      for (const requested of body.items) {
        const player = fresh.players.find((p) => p.espnPlayerId === requested.espnPlayerId);
        if (!player || player.lineupSlotId !== requested.fromLineupSlotId) {
          return NextResponse.json({ error: "Your roster changed — reload and try again." }, { status: 409 });
        }
        resolved.push({ playerId: player.espnPlayerId, fromLineupSlotId: player.lineupSlotId, toLineupSlotId: requested.toLineupSlotId });
      }
      items = resolved;
    }

    const action =
      body.kind === "swap"
        ? "lineup_swap"
        : body.kind === "fill"
          ? "lineup_fill"
          : body.kind === "moveToIR"
            ? "lineup_move_to_ir"
            : "lineup_espn_recommendation";
    try {
      const result = await postEspnLineupTransaction(
        league.espn_league_id,
        seasonYear,
        league.espn_team_id,
        fresh.scoringPeriodId,
        items,
        auth
      );
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action,
        requestPayload: { items },
        resultStatus: "success",
        responsePayload: result,
      });
      // isPending true means ESPN queued this instead of applying it — not
      // documented as possible for a ROSTER transaction (see
      // lib/espn/write.ts's postEspnCancelTransaction comment), but not
      // proven impossible either, so this stays honest about it rather
      // than always claiming ok:true regardless. Nothing changed on the
      // roster yet in that case, same as the extension's identical check.
      return NextResponse.json({ ok: !result.isPending, isPending: result.isPending, items: result.items });
    } catch (err) {
      const message = err instanceof Error ? err.message : "ESPN rejected this move.";
      await logEspnAction({
        userId: authed.userId,
        actor: "user",
        leagueId: league.id,
        espnLeagueId: league.espn_league_id,
        espnTeamId: league.espn_team_id,
        action,
        requestPayload: { items },
        resultStatus: "error",
        errorMessage: message,
      });
      // 502, not 500 — distinguishes "we authenticated you and your request
      // was valid, but the upstream ESPN call itself failed" from a
      // client-request problem, which matters when reading logs later
      // (especially while the platformVersion/header-spoofing approach in
      // lib/espn/write.ts is still unproven against a live ROSTER-type
      // transaction — see the implementation plan).
      return NextResponse.json({ error: message }, { status: 502 });
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Couldn't load your roster." },
      { status: 500 }
    );
  }
}
