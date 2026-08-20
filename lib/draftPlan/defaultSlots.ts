// The standard shape for a rolling draft plan: 8 starters + 6 bench = 14,
// matching a typical single-QB PPR ESPN league (the user's real league is
// exactly this shape). K is deliberately omitted — least strategically
// relevant draft slot, not worth a plan slot or trending insight.
export interface DefaultSlot {
  slotLabel: string;
  slotOrder: number;
  eligiblePositions: string[];
}

const FLEX_ELIGIBLE = ["RB", "WR", "TE"];
const BENCH_ELIGIBLE = ["QB", "RB", "WR", "TE", "DEF"];

export const DEFAULT_SLOTS: DefaultSlot[] = [
  { slotLabel: "QB", slotOrder: 1, eligiblePositions: ["QB"] },
  { slotLabel: "RB1", slotOrder: 2, eligiblePositions: ["RB"] },
  { slotLabel: "RB2", slotOrder: 3, eligiblePositions: ["RB"] },
  { slotLabel: "WR1", slotOrder: 4, eligiblePositions: ["WR"] },
  { slotLabel: "WR2", slotOrder: 5, eligiblePositions: ["WR"] },
  { slotLabel: "TE", slotOrder: 6, eligiblePositions: ["TE"] },
  { slotLabel: "FLEX", slotOrder: 7, eligiblePositions: FLEX_ELIGIBLE },
  { slotLabel: "D/ST", slotOrder: 8, eligiblePositions: ["DEF"] },
  { slotLabel: "BENCH1", slotOrder: 9, eligiblePositions: BENCH_ELIGIBLE },
  { slotLabel: "BENCH2", slotOrder: 10, eligiblePositions: BENCH_ELIGIBLE },
  { slotLabel: "BENCH3", slotOrder: 11, eligiblePositions: BENCH_ELIGIBLE },
  { slotLabel: "BENCH4", slotOrder: 12, eligiblePositions: BENCH_ELIGIBLE },
  { slotLabel: "BENCH5", slotOrder: 13, eligiblePositions: BENCH_ELIGIBLE },
  { slotLabel: "BENCH6", slotOrder: 14, eligiblePositions: BENCH_ELIGIBLE },
];

export const DEFAULT_SLOTS_BY_LABEL = new Map(DEFAULT_SLOTS.map((s) => [s.slotLabel, s]));
