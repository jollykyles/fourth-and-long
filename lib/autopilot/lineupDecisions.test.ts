import { describe, it, expect } from "vitest";
import { computeLineupDecisions, type DecisionRosterPlayer, type DecisionEmptySlot } from "@/lib/autopilot/lineupDecisions";

// IR_SLOT_ID (lib/espn/client.ts) — duplicated as a literal here rather than
// imported, so these tests don't silently start passing/failing based on
// that constant changing for unrelated reasons; the IR tests below assert
// against this exact value on purpose.
const IR_SLOT_ID = 21;

let nextId = 1;
function player(overrides: Partial<DecisionRosterPlayer> = {}): DecisionRosterPlayer {
  const id = nextId++;
  return {
    espnPlayerId: id,
    sleeperPlayerId: `sleeper-${id}`,
    name: `Player ${id}`,
    position: "RB",
    team: null,
    lineupSlotId: 2,
    isStarter: true,
    injuryStatus: null,
    projectedPoints: null,
    droppable: true,
    onBye: false,
    gameLocked: false,
    ...overrides,
  };
}

describe("computeLineupDecisions — swap trigger", () => {
  it("proposes nothing when there's no bench option at the starter's position", () => {
    const starter = player({ isStarter: true, position: "RB" });
    const bench = player({ isStarter: false, position: "WR" });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toEqual([]);
  });

  it("proposes nothing when nothing triggers (no verdict, no injury, no bye, no lock, no projection edge)", () => {
    const starter = player({ isStarter: true, position: "RB", projectedPoints: 10 });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 11 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toEqual([]);
  });

  it("swaps a starter with a 'sit' verdict", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "sit" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "swap", starterEspnPlayerId: starter.espnPlayerId, benchEspnPlayerId: bench.espnPlayerId });
  });

  it("does NOT swap a 'sit' verdict starter for a bench option that projects even lower", () => {
    // Real, confirmed production incident: a "sit" verdict fired even
    // though the bench "replacement" projected LOWER than the starter
    // being benched — strictly backwards regardless of the verdict's own
    // qualitative reasoning. A credible "sit" needs the bench option to
    // at least not be contradicted by the one hard number both share.
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1", projectedPoints: 13.3 });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1", projectedPoints: 11.0 });
    const { decisions, holds } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "sit" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }]
    );
    expect(decisions).toHaveLength(0);
    expect(holds).toHaveLength(1);
    expect(holds[0].reason).toContain("not a credible swap");
  });

  it("swaps a starter with a 'cannot-play' verdict, same urgency as OUT/IR", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "cannot-play" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "swap", starterEspnPlayerId: starter.espnPlayerId, benchEspnPlayerId: bench.espnPlayerId });
    expect((decisions[0] as { reason: string }).reason).toMatch(/can't play/i);
  });

  it("swaps an OUT starter", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "swap" });
  });

  it("swaps an INJURY_RESERVE starter", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "INJURY_RESERVE" });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toHaveLength(1);
  });

  it("swaps a starter on bye", () => {
    const starter = player({ isStarter: true, position: "RB", onBye: true });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toHaveLength(1);
    expect((decisions[0] as { reason: string }).reason).toMatch(/bye/i);
  });

  it("does not swap a locked starter, even if they'd otherwise qualify (sit + bye)", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1", onBye: true, gameLocked: true });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "sit" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 1 }]
    );
    expect(decisions).toEqual([]);
  });

  it("swaps on a projection edge at or above the margin (2.0 pts)", () => {
    const starter = player({ isStarter: true, position: "RB", projectedPoints: 10 });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 12 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toHaveLength(1);
  });

  it("does not swap on a projection edge under the margin", () => {
    const starter = player({ isStarter: true, position: "RB", projectedPoints: 10 });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 11.9 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toEqual([]);
  });
});

// app/api/cron/autopilot-lineup-recheck/route.ts's hourly-on-game-days
// safety pass executes immediately with no review window, so it only ever
// asks for urgentOnly=true — these lock in that a judgment-call trigger
// (verdict "sit", a marginal projection edge) never fires in that mode,
// while a hard, factual trigger (cannot-play, OUT/IR, bye) always still
// does. Real-world reason this matters: a user could have explicitly
// cancelled a "sit"/projection-edge swap during the real review window,
// and this function has no memory of that — urgentOnly is what stops an
// immediate-execute caller from silently re-firing it.
describe("computeLineupDecisions — urgentOnly", () => {
  it("still swaps a 'cannot-play' verdict starter", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "cannot-play" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }],
      0,
      new Set(),
      true
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "swap" });
  });

  it("still swaps an OUT starter", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], [], 0, new Set(), true);
    expect(decisions).toHaveLength(1);
  });

  it("still swaps a starter on bye", () => {
    const starter = player({ isStarter: true, position: "RB", onBye: true });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], [], 0, new Set(), true);
    expect(decisions).toHaveLength(1);
  });

  it("does NOT swap a 'sit' verdict starter", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "sit" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }],
      0,
      new Set(),
      true
    );
    expect(decisions).toEqual([]);
  });

  it("does NOT swap on a projection edge, even well above the margin", () => {
    const starter = player({ isStarter: true, position: "RB", projectedPoints: 10 });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 20 });
    const { decisions } = computeLineupDecisions([starter, bench], [], [], [], 0, new Set(), true);
    expect(decisions).toEqual([]);
  });

  it("still fills a truly empty slot (never a judgment call)", () => {
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 5 });
    const emptySlot: DecisionEmptySlot = { lineupSlotId: 2, position: "RB" };
    const { decisions } = computeLineupDecisions([bench], [emptySlot], [], [], 0, new Set(), true);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "fill" });
  });

  it("still moves an INJURY_RESERVE bench player to IR", () => {
    const irPlayer = player({ isStarter: false, position: "RB", injuryStatus: "INJURY_RESERVE" });
    const { decisions } = computeLineupDecisions([irPlayer], [], [], [], 1, new Set(), true);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "moveToIR" });
  });
});

describe("computeLineupDecisions — bench candidate exclusions", () => {
  it("never offers a bench player with a 'sit' verdict as the replacement", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const badBench = player({ isStarter: false, position: "RB", sleeperPlayerId: "bad", projectedPoints: 20 });
    const { decisions } = computeLineupDecisions(
      [starter, badBench],
      [],
      [{ sleeperPlayerId: "bad", verdict: "sit" }],
      []
    );
    expect(decisions).toEqual([]);
  });

  it("never offers a bench player with a 'cannot-play' verdict as the replacement", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const badBench = player({ isStarter: false, position: "RB", sleeperPlayerId: "bad", projectedPoints: 20 });
    const { decisions } = computeLineupDecisions(
      [starter, badBench],
      [],
      [{ sleeperPlayerId: "bad", verdict: "cannot-play" }],
      []
    );
    expect(decisions).toEqual([]);
  });

  it("never offers an OUT/INJURY_RESERVE bench player as the replacement", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const badBench = player({ isStarter: false, position: "RB", injuryStatus: "OUT", projectedPoints: 20 });
    const { decisions } = computeLineupDecisions([starter, badBench], [], [], []);
    expect(decisions).toEqual([]);
  });

  it("never offers a bye-week bench player as the replacement", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const badBench = player({ isStarter: false, position: "RB", onBye: true, projectedPoints: 20 });
    const { decisions } = computeLineupDecisions([starter, badBench], [], [], []);
    expect(decisions).toEqual([]);
  });

  it("never offers a locked bench player as the replacement", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const badBench = player({ isStarter: false, position: "RB", gameLocked: true, projectedPoints: 20 });
    const { decisions } = computeLineupDecisions([starter, badBench], [], [], []);
    expect(decisions).toEqual([]);
  });

  it("picks the higher-projected bench option when multiple are eligible", () => {
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const worse = player({ isStarter: false, position: "RB", name: "Worse", projectedPoints: 8 });
    const better = player({ isStarter: false, position: "RB", name: "Better", projectedPoints: 15 });
    const { decisions } = computeLineupDecisions([starter, worse, better], [], [], []);
    expect(decisions).toHaveLength(1);
    expect((decisions[0] as { benchName: string }).benchName).toBe("Better");
  });

  it("one bench player can only cover one starter's gap", () => {
    const starterA = player({ isStarter: true, position: "RB", name: "StarterA", injuryStatus: "OUT" });
    const starterB = player({ isStarter: true, position: "RB", name: "StarterB", injuryStatus: "OUT" });
    const onlyBench = player({ isStarter: false, position: "RB", name: "OnlyBench", projectedPoints: 5 });
    const { decisions } = computeLineupDecisions([starterA, starterB, onlyBench], [], [], []);
    expect(decisions).toHaveLength(1);
  });
});

describe("computeLineupDecisions — empty slot fill", () => {
  it("fills an empty slot with a ranked bench player, no trigger required", () => {
    const bench = player({ isStarter: false, position: "WR", sleeperPlayerId: "b1" });
    const emptySlots: DecisionEmptySlot[] = [{ lineupSlotId: 4, position: "WR" }];
    const { decisions } = computeLineupDecisions(
      [bench],
      emptySlots,
      [],
      [{ sleeperPlayerId: "b1", position: "WR", rank: 30 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "fill", emptySlotLineupId: 4 });
  });

  it("proposes nothing for an empty slot with no eligible bench player", () => {
    const emptySlots: DecisionEmptySlot[] = [{ lineupSlotId: 4, position: "WR" }];
    const { decisions } = computeLineupDecisions([], emptySlots, [], []);
    expect(decisions).toEqual([]);
  });
});

// FLEX_SLOT_ID (lib/espn/client.ts) — duplicated as a literal, same
// reasoning as IR_SLOT_ID above.
const FLEX_SLOT_ID = 23;

describe("computeLineupDecisions — FLEX slot", () => {
  it("swaps a struggling FLEX starter for a bench WR (cross-position, not just the starter's own RB)", () => {
    const starter = player({ isStarter: true, position: "RB", lineupSlotId: FLEX_SLOT_ID, injuryStatus: "OUT" });
    const benchWR = player({ isStarter: false, position: "WR", projectedPoints: 8 });
    const { decisions } = computeLineupDecisions([starter, benchWR], [], [], []);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "swap", starterEspnPlayerId: starter.espnPlayerId, benchEspnPlayerId: benchWR.espnPlayerId });
  });

  it("does NOT widen a non-FLEX starter's candidate pool cross-position", () => {
    const starter = player({ isStarter: true, position: "RB", lineupSlotId: 2, injuryStatus: "OUT" });
    const benchWR = player({ isStarter: false, position: "WR", projectedPoints: 8 });
    const { decisions, holds } = computeLineupDecisions([starter, benchWR], [], [], []);
    expect(decisions).toEqual([]);
    expect(holds[0]?.reason).toMatch(/No RB on the bench/);
  });

  it("fills an empty FLEX slot from any eligible position (TE here)", () => {
    const benchTE = player({ isStarter: false, position: "TE", sleeperPlayerId: "b1" });
    const emptySlots: DecisionEmptySlot[] = [{ lineupSlotId: FLEX_SLOT_ID, position: "FLEX" }];
    const { decisions } = computeLineupDecisions(
      [benchTE],
      emptySlots,
      [],
      [{ sleeperPlayerId: "b1", position: "TE", rank: 20 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "fill", emptySlotLineupId: FLEX_SLOT_ID, benchEspnPlayerId: benchTE.espnPlayerId });
  });

  it("explains a FLEX hold with the RB/WR/TE-specific wording when nothing eligible exists", () => {
    const starter = player({ isStarter: true, position: "RB", lineupSlotId: FLEX_SLOT_ID });
    const benchQB = player({ isStarter: false, position: "QB" });
    const { holds } = computeLineupDecisions([starter, benchQB], [], [], []);
    expect(holds[0]?.reason).toBe("No RB/WR/TE on the bench to even compare against for this FLEX spot.");
  });
});

describe("computeLineupDecisions — moveToIR", () => {
  it("moves an INJURY_RESERVE bench player to IR when a slot is open", () => {
    const bench = player({ isStarter: false, injuryStatus: "INJURY_RESERVE" });
    const { decisions } = computeLineupDecisions([bench], [], [], [], 1);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ kind: "moveToIR", benchEspnPlayerId: bench.espnPlayerId });
  });

  it("does NOT move a plain OUT bench player to IR (only the confirmed-working INJURY_RESERVE case)", () => {
    const bench = player({ isStarter: false, injuryStatus: "OUT" });
    const { decisions } = computeLineupDecisions([bench], [], [], [], 1);
    expect(decisions).toEqual([]);
  });

  it("proposes no IR move when the league has no IR slots", () => {
    const bench = player({ isStarter: false, injuryStatus: "INJURY_RESERVE" });
    const { decisions } = computeLineupDecisions([bench], [], [], [], 0);
    expect(decisions).toEqual([]);
  });

  it("respects IR slot capacity, counting players already sitting in IR", () => {
    const alreadyInIR = player({ isStarter: false, injuryStatus: "INJURY_RESERVE", lineupSlotId: IR_SLOT_ID });
    const wantsIR = player({ isStarter: false, injuryStatus: "INJURY_RESERVE" });
    const { decisions } = computeLineupDecisions([alreadyInIR, wantsIR], [], [], [], 1);
    expect(decisions).toEqual([]);
  });

  it("does not re-propose a player already claimed by the swap loop", () => {
    // This player is both a viable swap-in replacement AND, if it weren't
    // already claimed, IR-eligible — but it can only be one decision.
    const starter = player({ isStarter: true, position: "RB", injuryStatus: "OUT" });
    const bench = player({ isStarter: false, position: "RB", injuryStatus: "INJURY_RESERVE", projectedPoints: 5 });
    // Not IR-eligible as a bench replacement (excluded by the OUT/IR filter
    // in bestBenchOption), so nothing should fire twice for it regardless —
    // this asserts the whole pass stays internally consistent rather than
    // double-booking one player across two decision kinds.
    const { decisions } = computeLineupDecisions([starter, bench], [], [], [], 1);
    const claimedIds = decisions.map((d) => (d as { benchEspnPlayerId?: number }).benchEspnPlayerId).filter(Boolean);
    expect(new Set(claimedIds).size).toBe(claimedIds.length);
  });
});

describe("computeLineupDecisions — protected players", () => {
  it("never proposes benching a protected starter, even with a clear sit verdict", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "protected-starter" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1", projectedPoints: 20 });
    const recommendations = [{ sleeperPlayerId: "protected-starter", verdict: "sit" as const }];
    const { decisions, holds } = computeLineupDecisions(
      [starter, bench],
      [],
      recommendations,
      [],
      0,
      new Set(["protected-starter"])
    );
    expect(decisions).toEqual([]);
    expect(holds[0]).toMatchObject({ espnPlayerId: starter.espnPlayerId });
    expect(holds[0].reason).toContain("protected");
  });

  it("never proposes a protected bench player as a swap-in replacement", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1", injuryStatus: "OUT" });
    const protectedBench = player({ isStarter: false, position: "RB", sleeperPlayerId: "protected-bench", projectedPoints: 20 });
    const { decisions, holds } = computeLineupDecisions(
      [starter, protectedBench],
      [],
      [],
      [],
      0,
      new Set(["protected-bench"])
    );
    expect(decisions).toEqual([]);
    // Falls through to "no bench alternative" since the only real option is protected.
    expect(holds[0]).toMatchObject({ espnPlayerId: starter.espnPlayerId });
  });

  it("never fills an empty slot with a protected bench player", () => {
    const protectedBench = player({ isStarter: false, position: "RB", sleeperPlayerId: "protected-bench", projectedPoints: 20 });
    const { decisions } = computeLineupDecisions(
      [protectedBench],
      [{ lineupSlotId: 2, position: "RB" }],
      [],
      [],
      0,
      new Set(["protected-bench"])
    );
    expect(decisions).toEqual([]);
  });

  it("never moves a protected bench player to IR", () => {
    const protectedBench = player({ isStarter: false, injuryStatus: "INJURY_RESERVE", sleeperPlayerId: "protected-bench" });
    const { decisions } = computeLineupDecisions([protectedBench], [], [], [], 1, new Set(["protected-bench"]));
    expect(decisions).toEqual([]);
  });
});

describe("computeLineupDecisions — holds (why a starter was left alone)", () => {
  it("explains a starter with no bench alternative at all", () => {
    const starter = player({ isStarter: true, position: "RB" });
    const bench = player({ isStarter: false, position: "WR" });
    const { holds } = computeLineupDecisions([starter, bench], [], [], []);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ espnPlayerId: starter.espnPlayerId, name: starter.name });
    expect(holds[0].reason).toMatch(/no rb.*bench/i);
  });

  it("explains a starter kept despite a real bench alternative that doesn't clear the bar", () => {
    const starter = player({ isStarter: true, position: "RB", projectedPoints: 10 });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 11 });
    const { decisions, holds } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toEqual([]);
    expect(holds).toHaveLength(1);
    expect(holds[0].reason).toMatch(/1\.0 pt/);
    expect(holds[0].reason).toMatch(/2-pt bar/);
  });

  it("explains a locked starter separately from an evaluated hold", () => {
    const starter = player({ isStarter: true, position: "RB", gameLocked: true });
    const bench = player({ isStarter: false, position: "RB", projectedPoints: 99 });
    const { decisions, holds } = computeLineupDecisions([starter, bench], [], [], []);
    expect(decisions).toEqual([]);
    expect(holds).toHaveLength(1);
    expect(holds[0].reason).toMatch(/already started/i);
  });

  it("never holds a starter it actually swapped out", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { decisions, holds } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "sit" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 5 }]
    );
    expect(decisions).toHaveLength(1);
    expect(holds.find((h) => h.espnPlayerId === starter.espnPlayerId)).toBeUndefined();
  });

  it("credits a 'start' verdict in the hold reason when one exists", () => {
    const starter = player({ isStarter: true, position: "RB", sleeperPlayerId: "s1" });
    const bench = player({ isStarter: false, position: "RB", sleeperPlayerId: "b1" });
    const { holds } = computeLineupDecisions(
      [starter, bench],
      [],
      [{ sleeperPlayerId: "s1", verdict: "start" }],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 12 }]
    );
    expect(holds[0].reason).toMatch(/verdict "start"/i);
  });
});
