import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { computeCloseCallFlags } from "@/lib/signals/closeCallFlags";

interface RequestPlayer {
  // Provide directly when already known (Sleeper — its own roster API
  // already returns the real sleeper_player_id, no matching needed). Omit
  // for ESPN, where it gets resolved by name+team the same way
  // app/api/leagues/[id]/roster/route.ts already does for the web dashboard.
  sleeperPlayerId?: string;
  name: string;
  team: string | null;
  position: string;
}

// Bearer-token-authed (the extension's background service worker, not a
// browser session — see lib/auth/resolveAuthedUser.ts). This is the FREE
// tier response: isCloseCall comes from the zero-cost ambiguity heuristic,
// no Claude call involved. The paid reasoning text is a separate call to
// /api/recommendations/[playerId].
export async function POST(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const body = await req.json().catch(() => null);
  const players: RequestPlayer[] | undefined = body?.players;
  if (!Array.isArray(players)) {
    return NextResponse.json({ error: "players array is required." }, { status: 400 });
  }

  const needsMatching = players.filter((p) => !p.sleeperPlayerId);
  const nameTeamIndex = new Map<string, string>();
  if (needsMatching.length > 0) {
    const admin = createAdminClient();
    const names = needsMatching.map((p) => p.name);
    const { data: candidates } = await admin
      .from("players")
      .select("sleeper_player_id, full_name, nfl_team")
      .in("full_name", names.length > 0 ? names : [""]);
    const index = buildNameTeamIndex(
      Object.fromEntries(
        (candidates ?? []).map((c) => [c.sleeper_player_id, { full_name: c.full_name, team: c.nfl_team }])
      )
    );
    for (const p of needsMatching) {
      // Same D/ST special case as the web dashboard's roster route — ESPN's
      // "Patriots D/ST" and our cache's "New England Patriots" never match
      // by name, but Sleeper's defense player_id IS the team abbreviation.
      const resolved =
        p.position === "D/ST" ? (p.team ?? null) : p.team ? lookupByNameTeam(index, p.name, p.team) : null;
      if (resolved) nameTeamIndex.set(`${p.name}|${p.team}`, resolved);
    }
  }

  const resolvedPlayers = players.map((p) => ({
    ...p,
    sleeperPlayerId: p.sleeperPlayerId ?? nameTeamIndex.get(`${p.name}|${p.team}`) ?? null,
  }));

  const { closeCallIds, signalsSeason, signalsWeek } = await computeCloseCallFlags(resolvedPlayers);

  const results = resolvedPlayers.map((p) => ({
    name: p.name,
    team: p.team,
    sleeperPlayerId: p.sleeperPlayerId,
    isCloseCall: p.sleeperPlayerId ? closeCallIds.has(p.sleeperPlayerId) : false,
  }));

  return NextResponse.json({ results, signalsSeason, signalsWeek });
}
