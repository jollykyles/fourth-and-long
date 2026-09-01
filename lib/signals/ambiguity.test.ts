import { describe, it, expect } from "vitest";
import { scorePlayerAmbiguity, findRosterTimeshares, type AmbiguityInput } from "@/lib/signals/ambiguity";

function baseInput(overrides: Partial<AmbiguityInput> = {}): AmbiguityInput {
  return {
    playerId: "p1",
    position: "RB",
    gameStatus: null,
    snapPct: null,
    snapPctPrevAvg: null,
    ...overrides,
  };
}

describe("scorePlayerAmbiguity", () => {
  it("is not a close call when nothing is signaled", () => {
    const result = scorePlayerAmbiguity(baseInput());
    expect(result.isCloseCall).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it("triggers on a questionable game status", () => {
    const result = scorePlayerAmbiguity(baseInput({ gameStatus: "questionable" }));
    expect(result.isCloseCall).toBe(true);
    expect(result.reasons[0]).toContain("questionable");
  });

  it("triggers on a doubtful game status", () => {
    const result = scorePlayerAmbiguity(baseInput({ gameStatus: "doubtful" }));
    expect(result.isCloseCall).toBe(true);
  });

  it("triggers on an out game status", () => {
    const result = scorePlayerAmbiguity(baseInput({ gameStatus: "out" }));
    expect(result.isCloseCall).toBe(true);
  });

  it("does not treat a merely-present injury note as its own trigger", () => {
    // injuryNote isn't part of AmbiguityInput at all (deliberately — see
    // the file's own comment on why "Active" status entries with a
    // comment shouldn't flood every player into a close call).
    const result = scorePlayerAmbiguity(baseInput({ gameStatus: null }));
    expect(result.isCloseCall).toBe(false);
  });

  it("triggers on a real snap-share swing", () => {
    const result = scorePlayerAmbiguity(baseInput({ snapPct: 0.8, snapPctPrevAvg: 0.6 }));
    expect(result.isCloseCall).toBe(true);
    expect(result.reasons[0]).toContain("Snap share");
  });

  it("does not trigger on a small snap-share move", () => {
    const result = scorePlayerAmbiguity(baseInput({ snapPct: 0.62, snapPctPrevAvg: 0.6 }));
    expect(result.isCloseCall).toBe(false);
  });

  it("triggers on recent news alone", () => {
    const result = scorePlayerAmbiguity(baseInput({ recentNewsHeadline: "Placed on commissioner exempt list" }));
    expect(result.isCloseCall).toBe(true);
    expect(result.reasons[0]).toContain("Recent news");
  });

  it("combines multiple reasons", () => {
    const result = scorePlayerAmbiguity(
      baseInput({ gameStatus: "questionable", snapPct: 0.8, snapPctPrevAvg: 0.6, recentNewsHeadline: "Update" })
    );
    expect(result.reasons).toHaveLength(3);
  });

  it("triggers on a real week-over-week target swing", () => {
    const result = scorePlayerAmbiguity(baseInput({ targets: 9, targetsPrevWeek: 3 }));
    expect(result.isCloseCall).toBe(true);
    expect(result.reasons[0]).toContain("Targets moved 3 → 9");
  });

  it("does not trigger on a small target move", () => {
    const result = scorePlayerAmbiguity(baseInput({ targets: 5, targetsPrevWeek: 3 }));
    expect(result.isCloseCall).toBe(false);
  });

  it("triggers on a real red-zone-touch swing", () => {
    const result = scorePlayerAmbiguity(baseInput({ redzoneTouches: 3, redzoneTouchesPrevWeek: 0 }));
    expect(result.isCloseCall).toBe(true);
    expect(result.reasons[0]).toContain("Red-zone touches moved 0 → 3");
  });

  it("does not trigger on usage swings when either week is missing", () => {
    const result = scorePlayerAmbiguity(baseInput({ targets: 9, targetsPrevWeek: null }));
    expect(result.isCloseCall).toBe(false);
  });
});

describe("findRosterTimeshares", () => {
  it("flags two flex-eligible players in a real committee", () => {
    const flagged = findRosterTimeshares([
      { playerId: "a", position: "RB", snapPct: 0.45 },
      { playerId: "b", position: "RB", snapPct: 0.4 },
    ]);
    expect(flagged.has("a")).toBe(true);
    expect(flagged.has("b")).toBe(true);
  });

  it("does not flag a clear starter paired with a backup", () => {
    const flagged = findRosterTimeshares([
      { playerId: "a", position: "RB", snapPct: 0.85 },
      { playerId: "b", position: "RB", snapPct: 0.15 },
    ]);
    expect(flagged.size).toBe(0);
  });

  it("ignores non-flex-eligible positions", () => {
    const flagged = findRosterTimeshares([
      { playerId: "a", position: "QB", snapPct: 0.5 },
      { playerId: "b", position: "QB", snapPct: 0.48 },
    ]);
    expect(flagged.size).toBe(0);
  });
});
