import { NextResponse } from "next/server";
import { resolveAuthedUser } from "@/lib/auth/resolveAuthedUser";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_SLOTS } from "@/lib/draftPlan/defaultSlots";

interface SlotRow {
  slot_label: string;
  slot_order: number;
  eligible_positions: string[];
  sleeper_player_id: string | null;
  baseline_rank: number | null;
  assigned_at: string | null;
}

interface BoardEntry {
  rank: number;
  position: string;
  verdict: string;
  name: string;
  team: string | null;
}

// Bearer-token-authed. Returns the user's 14-slot rolling draft plan for one
// ESPN team, auto-seeding the standard slot shape on first access. Each
// slot's assigned player (if any) is enriched with their CURRENT draft-board
// rank so the caller can show trending — "improved since you planned them"
// — plus, separately, a "consider swapping" suggestion when some unassigned
// player at an eligible position currently outranks who's in the slot (or,
// for an empty slot, just the best unassigned candidate).
export async function GET(req: Request) {
  const authed = await resolveAuthedUser(req);
  if (!authed) return NextResponse.json({ error: "Not signed in." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const leagueId = searchParams.get("leagueId");
  const teamIdRaw = searchParams.get("teamId");
  const season = searchParams.get("season") ?? String(new Date().getFullYear());
  if (!leagueId || !teamIdRaw) {
    return NextResponse.json({ error: "leagueId and teamId are required." }, { status: 400 });
  }
  const teamId = Number(teamIdRaw);
  if (!Number.isFinite(teamId)) {
    return NextResponse.json({ error: "teamId must be a number." }, { status: 400 });
  }

  const admin = createAdminClient();

  const { data: existing, error: fetchErr } = await admin
    .from("draft_plan_slots")
    .select("slot_label, slot_order, eligible_positions, sleeper_player_id, baseline_rank, assigned_at")
    .eq("user_id", authed.userId)
    .eq("espn_league_id", leagueId)
    .eq("espn_team_id", teamId);
  if (fetchErr) return NextResponse.json({ error: fetchErr.message }, { status: 500 });

  let slots: SlotRow[] = existing ?? [];
  if (slots.length === 0) {
    const seedRows = DEFAULT_SLOTS.map((s) => ({
      user_id: authed.userId,
      espn_league_id: leagueId,
      espn_team_id: teamId,
      slot_label: s.slotLabel,
      slot_order: s.slotOrder,
      eligible_positions: s.eligiblePositions,
      sleeper_player_id: null,
      baseline_rank: null,
      assigned_at: null,
    }));
    const { data: seeded, error: seedErr } = await admin
      .from("draft_plan_slots")
      .insert(seedRows)
      .select("slot_label, slot_order, eligible_positions, sleeper_player_id, baseline_rank, assigned_at");
    if (seedErr) return NextResponse.json({ error: seedErr.message }, { status: 500 });
    slots = seeded ?? [];
  }
  slots.sort((a, b) => a.slot_order - b.slot_order);

  const { data: boardRows, error: boardErr } = await admin
    .from("draft_board_entries")
    .select("sleeper_player_id, position, rank, verdict, players(full_name, nfl_team)")
    .eq("season", season);
  if (boardErr) return NextResponse.json({ error: boardErr.message }, { status: 500 });

  const board = new Map<string, BoardEntry>();
  for (const r of boardRows ?? []) {
    const player = Array.isArray(r.players) ? r.players[0] : r.players;
    board.set(r.sleeper_player_id, {
      rank: r.rank,
      position: r.position,
      verdict: r.verdict,
      name: player?.full_name ?? r.sleeper_player_id,
      team: player?.nfl_team ?? null,
    });
  }

  const assignedElsewhere = new Set(slots.map((s) => s.sleeper_player_id).filter((id): id is string => id !== null));

  const result = slots.map((slot) => {
    const assignedId = slot.sleeper_player_id;
    const assignedEntry = assignedId ? board.get(assignedId) : undefined;

    let trending: "up" | "down" | null = null;
    if (assignedEntry && slot.baseline_rank !== null) {
      if (assignedEntry.rank < slot.baseline_rank) trending = "up";
      else if (assignedEntry.rank > slot.baseline_rank) trending = "down";
    }

    // Best not-already-planned candidate eligible for this slot, better
    // ranked than whoever's currently in it (an unranked/missing assigned
    // player — e.g. fell off the board entirely — counts as beatable by
    // anyone).
    const assignedRank = assignedEntry?.rank ?? Number.POSITIVE_INFINITY;
    let suggestion: (BoardEntry & { sleeperPlayerId: string }) | null = null;
    for (const [id, entry] of board) {
      if (id === assignedId) continue;
      if (assignedElsewhere.has(id)) continue;
      if (!slot.eligible_positions.includes(entry.position)) continue;
      if (entry.rank >= assignedRank) continue;
      if (!suggestion || entry.rank < suggestion.rank) suggestion = { ...entry, sleeperPlayerId: id };
    }

    return {
      slotLabel: slot.slot_label,
      slotOrder: slot.slot_order,
      eligiblePositions: slot.eligible_positions,
      player: assignedId
        ? {
            sleeperPlayerId: assignedId,
            name: assignedEntry?.name ?? assignedId,
            team: assignedEntry?.team ?? null,
            position: assignedEntry?.position ?? null,
            currentRank: assignedEntry?.rank ?? null,
            verdict: assignedEntry?.verdict ?? null,
          }
        : null,
      baselineRank: slot.baseline_rank,
      trending,
      suggestion,
    };
  });

  return NextResponse.json({ slots: result, season });
}
