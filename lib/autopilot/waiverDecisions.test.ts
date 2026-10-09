import { describe, it, expect } from "vitest";
import { computeWaiverDecisions, type FreeAgentCandidate, type DepthChartPlayer } from "@/lib/autopilot/waiverDecisions";
import type { DecisionRosterPlayer } from "@/lib/autopilot/lineupDecisions";

let nextId = 1;
function benchPlayer(overrides: Partial<DecisionRosterPlayer> = {}): DecisionRosterPlayer {
  const id = nextId++;
  return {
    espnPlayerId: id,
    sleeperPlayerId: `sleeper-${id}`,
    name: `Bench ${id}`,
    position: "RB",
    team: null,
    lineupSlotId: 20,
    isStarter: false,
    injuryStatus: null,
    projectedPoints: null,
    droppable: true,
    onBye: false,
    gameLocked: false,
    ...overrides,
  };
}

function starter(overrides: Partial<DecisionRosterPlayer> = {}): DecisionRosterPlayer {
  const id = nextId++;
  return {
    espnPlayerId: id,
    sleeperPlayerId: `starter-${id}`,
    name: `Starter ${id}`,
    position: "RB",
    team: "SF",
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

function freeAgent(overrides: Partial<FreeAgentCandidate> = {}): FreeAgentCandidate {
  const id = nextId++;
  return {
    espnPlayerId: id,
    sleeperPlayerId: `fa-${id}`,
    name: `FreeAgent ${id}`,
    position: "RB",
    status: "FREEAGENT",
    percentOwned: 0,
    injuryStatus: null,
    ...overrides,
  };
}

describe("computeWaiverDecisions", () => {
  it("proposes nothing for a position with no bench players", () => {
    const decisions = computeWaiverDecisions([], new Map([["RB", [freeAgent()]]]), [], []);
    expect(decisions).toEqual([]);
  });

  it("proposes nothing when every bench player at a position is undroppable", () => {
    const bench = benchPlayer({ droppable: false, sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toEqual([]);
  });

  it("claims a free agent that's better ranked than the worst bench player at that position", () => {
    const worseBench = benchPlayer({ sleeperPlayerId: "worse", name: "WorseBench" });
    const betterBench = benchPlayer({ sleeperPlayerId: "better", name: "BetterBench" });
    const fa = freeAgent({ sleeperPlayerId: "fa1", name: "GoodFA" });
    const decisions = computeWaiverDecisions(
      [worseBench, betterBench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "worse", position: "RB", rank: 90 },
        { sleeperPlayerId: "better", position: "RB", rank: 30 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ addName: "GoodFA", dropName: "WorseBench", position: "RB", addRank: 20, dropRank: 90 });
  });

  it("never proposes adding a free agent on season-ending IR, even if better ranked than the bench", () => {
    const worseBench = benchPlayer({ sleeperPlayerId: "worse", name: "WorseBench" });
    const injuredFa = freeAgent({ sleeperPlayerId: "fa1", name: "InjuredFA", injuryStatus: "INJURY_RESERVE" });
    const decisions = computeWaiverDecisions(
      [worseBench],
      new Map([["RB", [injuredFa]]]),
      [],
      [
        { sleeperPlayerId: "worse", position: "RB", rank: 90 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toHaveLength(0);
  });

  it("never proposes dropping a bench player with a 'start' verdict", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [fa]]]),
      [{ sleeperPlayerId: "b1", verdict: "start" }],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 5 },
      ]
    );
    expect(decisions).toEqual([]);
  });

  it("never picks an unranked bench player with a real, strong projection as the drop candidate over a ranked one", () => {
    // Real scenario: an elite, currently-producing player with no
    // preseason draft-board rank (an aging star who outperformed a
    // cautious preseason ranking) sits next to a merely mediocre but
    // ranked bench player. The ranked-but-worse one should be picked as
    // the drop candidate, not the unranked star.
    const unrankedStar = benchPlayer({ sleeperPlayerId: "star", name: "UnrankedStar", projectedPoints: 14.2 });
    const rankedMediocre = benchPlayer({ sleeperPlayerId: "mediocre", name: "RankedMediocre", projectedPoints: 4.1 });
    const fa = freeAgent({ sleeperPlayerId: "fa1", name: "GoodFA" });
    const decisions = computeWaiverDecisions(
      [unrankedStar, rankedMediocre],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "mediocre", position: "RB", rank: 90 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].dropName).toBe("RankedMediocre");
  });

  it("never picks a bye-week bench player as the drop candidate over a non-bye alternative", () => {
    // Real scenario: an elite, unranked-but-productive player's
    // projectedPoints is null this week specifically because he's on
    // bye — not because he's bad. A real, if mediocre, non-bye bench
    // option should be picked as the drop candidate instead, even though
    // its own real number nominally "beats" the bye player's null.
    const byeStar = benchPlayer({ sleeperPlayerId: "byestar", name: "ByeWeekStar", onBye: true, projectedPoints: null });
    const nonByeMediocre = benchPlayer({ sleeperPlayerId: "mediocre", name: "NonByeMediocre", onBye: false, projectedPoints: 4.1 });
    const fa = freeAgent({ sleeperPlayerId: "fa1", name: "GoodFA" });
    const decisions = computeWaiverDecisions(
      [byeStar, nonByeMediocre],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "mediocre", position: "RB", rank: 90 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].dropName).toBe("NonByeMediocre");
  });

  it("ignores an unranked free agent", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const unrankedFa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [unrankedFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }]
    );
    expect(decisions).toEqual([]);
  });

  it("does not claim a free agent ranked worse than (or equal to) the drop candidate", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 20 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 20 },
      ]
    );
    expect(decisions).toEqual([]);
  });

  it("claims any ranked free agent when the drop candidate is itself unranked", () => {
    const unrankedBench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [unrankedBench],
      new Map([["RB", [fa]]]),
      [],
      [{ sleeperPlayerId: "fa1", position: "RB", rank: 90 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].dropRank).toBeNull();
  });

  it("picks the best-ranked free agent when multiple are available", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const okFa = freeAgent({ sleeperPlayerId: "fa1", name: "OkFA" });
    const greatFa = freeAgent({ sleeperPlayerId: "fa2", name: "GreatFA" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [okFa, greatFa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 15 },
        { sleeperPlayerId: "fa2", position: "RB", rank: 5 },
      ]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].addName).toBe("GreatFA");
  });

  it("handles multiple positions independently", () => {
    const rbBench = benchPlayer({ position: "RB", sleeperPlayerId: "rb1" });
    const wrBench = benchPlayer({ position: "WR", sleeperPlayerId: "wr1" });
    const rbFa = freeAgent({ position: "RB", sleeperPlayerId: "rbfa" });
    const wrFa = freeAgent({ position: "WR", sleeperPlayerId: "wrfa" });
    const decisions = computeWaiverDecisions(
      [rbBench, wrBench],
      new Map([
        ["RB", [rbFa]],
        ["WR", [wrFa]],
      ]),
      [],
      [
        { sleeperPlayerId: "rb1", position: "RB", rank: 80 },
        { sleeperPlayerId: "wr1", position: "WR", rank: 80 },
        { sleeperPlayerId: "rbfa", position: "RB", rank: 10 },
        { sleeperPlayerId: "wrfa", position: "WR", rank: 10 },
      ]
    );
    expect(decisions).toHaveLength(2);
    expect(decisions.map((d) => d.position).sort()).toEqual(["RB", "WR"]);
  });

  // The old "trending-pickup fallback" (propose the highest-owned
  // unranked free agent when the drop candidate was itself unranked) was
  // removed 2026-09-03 after real, live production evidence: it proposed
  // dropping Jared Goff and Luther Burden III, both real, legitimate
  // rostered players whose `rank === null` only reflected the draft
  // board's top-12/24-per-position cap, not genuine obscurity. These
  // tests now lock in that ownership% never drives an add/drop on its
  // own, in either direction, regardless of how the drop candidate ranks.
  it("never proposes a claim based on ownership% alone when no free agent is ranked", () => {
    const unrankedBench = benchPlayer({ sleeperPlayerId: "b1" });
    const highlyOwnedFa = freeAgent({ sleeperPlayerId: "fa1", name: "TrendingFA", percentOwned: 90 });
    const decisions = computeWaiverDecisions([unrankedBench], new Map([["RB", [highlyOwnedFa]]]), [], []);
    expect(decisions).toEqual([]);
  });

  it("prefers a ranked free agent over a highly-owned unranked one at the same position", () => {
    const unrankedBench = benchPlayer({ sleeperPlayerId: "b1" });
    const rankedFa = freeAgent({ sleeperPlayerId: "fa1", name: "RankedFA" });
    const trendingFa = freeAgent({ sleeperPlayerId: "fa2", name: "TrendingFA", percentOwned: 90 });
    const decisions = computeWaiverDecisions(
      [unrankedBench],
      new Map([["RB", [rankedFa, trendingFa]]]),
      [],
      [{ sleeperPlayerId: "fa1", position: "RB", rank: 50 }]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].addName).toBe("RankedFA");
  });

  it("does not use ownership% to displace a ranked bench player", () => {
    const rankedBench = benchPlayer({ sleeperPlayerId: "b1" });
    const trendingFa = freeAgent({ sleeperPlayerId: "fa1", percentOwned: 90 });
    const decisions = computeWaiverDecisions(
      [rankedBench],
      new Map([["RB", [trendingFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }]
    );
    expect(decisions).toEqual([]);
  });

  it("proposes a real handcuff when a starter is out and their depth-chart backup is a free agent", () => {
    const hurtStarter = starter({ espnPlayerId: 100, name: "HurtStarter", team: "SF", injuryStatus: "OUT" });
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const handcuffFa = freeAgent({ espnPlayerId: 101, sleeperPlayerId: "fa1", name: "Handcuff" });
    const depthChart = new Map<string, DepthChartPlayer[]>([
      ["SF|RB", [{ espnPlayerId: 100, depthRank: 1 }, { espnPlayerId: 101, depthRank: 2 }]],
    ]);
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [handcuffFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }],
      [hurtStarter],
      depthChart
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].addName).toBe("Handcuff");
    expect(decisions[0].reason).toContain("HurtStarter");
    expect(decisions[0].reason).toContain("out");
  });

  it("never proposes a handcuff who is themselves on IR/out", () => {
    const hurtStarter = starter({ espnPlayerId: 100, name: "HurtStarter", team: "SF", injuryStatus: "OUT" });
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const injuredHandcuffFa = freeAgent({ espnPlayerId: 101, sleeperPlayerId: "fa1", name: "AlsoHurt", injuryStatus: "INJURY_RESERVE" });
    const depthChart = new Map<string, DepthChartPlayer[]>([
      ["SF|RB", [{ espnPlayerId: 100, depthRank: 1 }, { espnPlayerId: 101, depthRank: 2 }]],
    ]);
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [injuredHandcuffFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }],
      [hurtStarter],
      depthChart
    );
    expect(decisions).toHaveLength(0);
  });

  it("does not trigger a handcuff override for a merely questionable starter", () => {
    const questionableStarter = starter({ espnPlayerId: 100, team: "SF", injuryStatus: "QUESTIONABLE" });
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const handcuffFa = freeAgent({ espnPlayerId: 101, sleeperPlayerId: "fa1", name: "Handcuff" });
    const depthChart = new Map<string, DepthChartPlayer[]>([
      ["SF|RB", [{ espnPlayerId: 100, depthRank: 1 }, { espnPlayerId: 101, depthRank: 2 }]],
    ]);
    // No rank data at all — if the handcuff override didn't fire, nothing
    // should be proposed (no ranked/trending fallback available either).
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [handcuffFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }],
      [questionableStarter],
      depthChart
    );
    expect(decisions).toEqual([]);
  });

  it("lets a real handcuff outbid a better-ranked unrelated free agent", () => {
    const hurtStarter = starter({ espnPlayerId: 100, name: "HurtStarter", team: "SF", injuryStatus: "DOUBTFUL" });
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const handcuffFa = freeAgent({ espnPlayerId: 101, sleeperPlayerId: "fa1", name: "Handcuff" });
    const betterRankedFa = freeAgent({ espnPlayerId: 102, sleeperPlayerId: "fa2", name: "BetterRanked" });
    const depthChart = new Map<string, DepthChartPlayer[]>([
      ["SF|RB", [{ espnPlayerId: 100, depthRank: 1 }, { espnPlayerId: 101, depthRank: 2 }]],
    ]);
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [handcuffFa, betterRankedFa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa2", position: "RB", rank: 5 }, // ranked far better than the handcuff (unranked)
      ],
      [hurtStarter],
      depthChart
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].addName).toBe("Handcuff");
  });

  it("does not propose a handcuff that isn't actually a free agent", () => {
    const hurtStarter = starter({ espnPlayerId: 100, team: "SF", injuryStatus: "OUT" });
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    // Free-agent pool has someone else at RB, but not the real depth-chart
    // backup (espnPlayerId 101) — no handcuff match possible.
    const unrelatedFa = freeAgent({ espnPlayerId: 999, sleeperPlayerId: "fa1", name: "Unrelated" });
    const depthChart = new Map<string, DepthChartPlayer[]>([
      ["SF|RB", [{ espnPlayerId: 100, depthRank: 1 }, { espnPlayerId: 101, depthRank: 2 }]],
    ]);
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [unrelatedFa]]]),
      [],
      [{ sleeperPlayerId: "b1", position: "RB", rank: 80 }],
      [hurtStarter],
      depthChart
    );
    expect(decisions).toEqual([]);
  });

  it("defaults to no handcuff behavior when starters/depth charts aren't passed", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 5 },
      ]
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].reason).not.toContain("depth chart");
  });

  it("passes through the free agent's ESPN status (FREEAGENT vs WAIVERS) unchanged", () => {
    const bench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1", status: "WAIVERS" });
    const decisions = computeWaiverDecisions(
      [bench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 5 },
      ]
    );
    expect(decisions[0].addStatus).toBe("WAIVERS");
  });

  it("never proposes dropping a protected bench player, even when it's the only real candidate", () => {
    const protectedBench = benchPlayer({ sleeperPlayerId: "protected-bench" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [protectedBench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "protected-bench", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 5 },
      ],
      [],
      new Map(),
      new Set(["protected-bench"])
    );
    expect(decisions).toEqual([]);
  });

  it("still proposes a claim against a real unprotected bench player at the same position", () => {
    const protectedBench = benchPlayer({ sleeperPlayerId: "protected-bench" });
    const unprotectedBench = benchPlayer({ sleeperPlayerId: "b1" });
    const fa = freeAgent({ sleeperPlayerId: "fa1" });
    const decisions = computeWaiverDecisions(
      [protectedBench, unprotectedBench],
      new Map([["RB", [fa]]]),
      [],
      [
        { sleeperPlayerId: "protected-bench", position: "RB", rank: 30 },
        { sleeperPlayerId: "b1", position: "RB", rank: 80 },
        { sleeperPlayerId: "fa1", position: "RB", rank: 5 },
      ],
      [],
      new Map(),
      new Set(["protected-bench"])
    );
    expect(decisions).toHaveLength(1);
    expect(decisions[0].dropName).toBe(unprotectedBench.name);
  });
});
