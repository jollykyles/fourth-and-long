import { describe, it, expect } from "vitest";
import { computeFaabBid } from "@/lib/autopilot/faabBid";

describe("computeFaabBid", () => {
  it("bids nothing when there's no budget left", () => {
    expect(computeFaabBid(40, 0, "conservative")).toBe(0);
  });

  it("bids the conservative minimum percent for a tiny rank gap", () => {
    expect(computeFaabBid(0, 100, "conservative")).toBe(5);
  });

  it("bids the conservative maximum percent once the rank gap saturates", () => {
    expect(computeFaabBid(50, 100, "conservative")).toBe(8);
    expect(computeFaabBid(200, 100, "conservative")).toBe(8); // gap above saturation clamps, doesn't keep scaling
  });

  it("bids the aggressive minimum/maximum percent range for the same gaps", () => {
    expect(computeFaabBid(0, 100, "aggressive")).toBe(10);
    expect(computeFaabBid(50, 100, "aggressive")).toBe(25);
  });

  it("scales roughly linearly between the min and max percent", () => {
    // Halfway rank gap -> roughly halfway between min/max percent.
    expect(computeFaabBid(25, 100, "conservative")).toBe(7); // 5 + 0.5*(8-5) = 6.5 -> rounds to 7
  });

  it("never bids more than the remaining budget, even at max aggressiveness", () => {
    for (const gap of [0, 10, 25, 50, 100]) {
      expect(computeFaabBid(gap, 3, "aggressive")).toBeLessThanOrEqual(3);
    }
  });

  it("always bids at least $1 when there's any budget left", () => {
    expect(computeFaabBid(0, 1, "conservative")).toBe(1);
  });

  it("rounds to a whole dollar amount", () => {
    const bid = computeFaabBid(10, 37, "conservative");
    expect(Number.isInteger(bid)).toBe(true);
  });
});
