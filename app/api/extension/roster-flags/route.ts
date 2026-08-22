import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildNameTeamIndex, lookupByNameTeam } from "@/lib/players/nameMatch";
import { computeCloseCallFlags } from "@/lib/signals/closeCallFlags";

interface RequestPlayer {
  // Sleeper: provide this directly — its own roster API already returns
  // the real sleeper_player_id, and its player-dictionary endpoint is a
  // ~19MB download not worth fetching client-side just for a name, so name
  // isn't required here at all (the response below fills it in from our
  // own cached players table).
  sleeperPlayerId?: string;
  // ESPN: omit sleeperPlayerId: these get resolved by name+team, same as
  // app/api/leagues/[id]/roster/route.ts does for the web dashboard.
  name?: string;
  team?: string | null;
  position?: string;
}

interface ResultPlayer {
  sleeperPlayerId: string | null;
  name: string | null;
  position: string | null;
  team: string | null;
  isCloseCall: boolean;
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

  const admin = createAdminClient();

  // Step 1: resolve every player to a sleeper_player_id. Already known for
  // Sleeper; matched by name+team (or team-only for D/ST) for ESPN.
  const needsMatching = players.filter((p) => !p.sleeperPlayerId && p.name);
  const nameTeamIndex = new Map<string, string>();
  if (needsMatching.length > 0) {
    // Filter candidates by TEAM, not by literal full_name — confirmed via a
    // real repro that ESPN's raw fullName ("Kenneth Walker III", "Travis
    // Etienne Jr.") often carries a suffix our cached Sleeper full_name
    // ("Kenneth Walker", "Travis Etienne") doesn't. An exact `.in("full_name",
    // ...)` prefilter silently returns zero rows for that player before
    // normalizeName (which already strips suffixes) ever runs, nulling out
    // the whole row — not just failing to match, but wiping the ESPN-
    // supplied name/position/team the caller already had. Teams are a
    // small, controlled vocabulary ESPN and Sleeper already agree on
    // everywhere else in this codebase, so filtering by team is both safe
    // and cheap, and it lets lookupByNameTeam's real normalization run
    // against the correct candidate pool.
    const teams = [...new Set(needsMatching.map((p) => p.team).filter((t): t is string => !!t))];
    const { data: candidates } = await admin
      .from("players")
      .select("sleeper_player_id, full_name, nfl_team")
      .in("nfl_team", teams.length > 0 ? teams : [""]);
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
        p.position === "D/ST" ? (p.team ?? null) : p.team ? lookupByNameTeam(index, p.name!, p.team) : null;
      if (resolved) nameTeamIndex.set(`${p.name}|${p.team}`, resolved);
    }
  }

  const resolvedIds = players.map(
    (p) => p.sleeperPlayerId ?? (p.name ? nameTeamIndex.get(`${p.name}|${p.team}`) : undefined) ?? null
  );

  // Step 2: look up canonical display details (name/position/team) for
  // every resolved id from our own cache — the caller never needs its own
  // copy of player data, Sleeper's or otherwise.
  const uniqueIds = [...new Set(resolvedIds.filter((id): id is string => id !== null))];
  const detailsById = new Map<string, { full_name: string | null; position: string | null; nfl_team: string | null }>();
  if (uniqueIds.length > 0) {
    const { data: details } = await admin
      .from("players")
      .select("sleeper_player_id, full_name, position, nfl_team")
      .in("sleeper_player_id", uniqueIds);
    for (const d of details ?? []) {
      detailsById.set(d.sleeper_player_id, { full_name: d.full_name, position: d.position, nfl_team: d.nfl_team });
    }
  }

  const { closeCallIds, signalsSeason, signalsWeek, signalsSeasonType } = await computeCloseCallFlags(
    resolvedIds.map((id) => ({ sleeperPlayerId: id, position: id ? (detailsById.get(id)?.position ?? null) : null }))
  );

  const results: ResultPlayer[] = resolvedIds.map((id) => {
    const details = id ? detailsById.get(id) : undefined;
    return {
      sleeperPlayerId: id,
      name: details?.full_name ?? null,
      position: details?.position ?? null,
      team: details?.nfl_team ?? null,
      isCloseCall: id ? closeCallIds.has(id) : false,
    };
  });

  return NextResponse.json({ results, signalsSeason, signalsWeek, signalsSeasonType });
}
