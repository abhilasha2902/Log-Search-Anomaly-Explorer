import { describe, expect, it } from "vitest";
import {
  citationValidity,
  formatRatio,
  hitAtK,
  mean,
  precisionRecall,
  reciprocalRank,
} from "./index.js";

describe("citationValidity", () => {
  it("is the share of cited ids that were in the context", () => {
    const context = new Set(["1", "2", "3"]);
    expect(citationValidity(["1", "2"], context)).toBe(1);
    expect(citationValidity(["1", "9"], context)).toBe(0.5);
    expect(citationValidity([], context)).toBeNull();
  });
});

describe("ranking metrics", () => {
  it("computes hit@k and reciprocal rank", () => {
    const ranked = ["bad_deploy", "slow_database", "downstream_timeout_burst"];
    expect(hitAtK(ranked, "bad_deploy", 1)).toBe(1);
    expect(hitAtK(ranked, "slow_database", 1)).toBe(0);
    expect(hitAtK(ranked, "slow_database", 2)).toBe(1);
    expect(reciprocalRank(ranked, "downstream_timeout_burst")).toBeCloseTo(1 / 3);
    expect(reciprocalRank(ranked, "other")).toBe(0);
  });
});

describe("precisionRecall", () => {
  it("matches found items to expected ones", () => {
    const result = precisionRecall([1, 2, 7], [1, 2, 3, 4], (f, e) => f === e);
    expect(result).toEqual({ precision: 2 / 3, recall: 0.5 });
    expect(precisionRecall([], [1], (f, e) => f === e)).toEqual({ precision: null, recall: 0 });
  });
});

describe("helpers", () => {
  it("averages and formats", () => {
    expect(mean([1, 0, 1, 1])).toBe(0.75);
    expect(mean([])).toBeNull();
    expect(formatRatio(0.8333, 5, 6)).toBe("0.83 (5/6)");
    expect(formatRatio(null)).toBe("n/a");
  });
});
