import { describe, expect, it } from "vitest";
import { engagementFactor, engagementLabel, sourceLabel } from "../../src/core/engagement.js";

describe("engagement", () => {
  it("maps each source's metric to [0, 1] against its cap", () => {
    expect(engagementFactor("hn", { score: 250 })).toBe(0.5);
    expect(engagementFactor("github", { stars: 10_000 })).toBe(1);
    expect(engagementFactor("lobsters", { score: 25 })).toBe(0.25);
    expect(engagementFactor("devto", { reactions: 30 })).toBeCloseTo(0.1);
  });

  it("returns 0 when there is no metric", () => {
    expect(engagementFactor("gnews", {})).toBe(0);
    expect(engagementFactor("hn", null)).toBe(0);
    expect(engagementFactor("reddit", { upvotes: 9000 })).toBe(0); // legacy rows
  });

  it("formats labels", () => {
    expect(engagementLabel("hn", { score: 42 })).toBe("42 pts");
    expect(engagementLabel("devto", { reactions: 3 })).toBe("3 ♥");
    expect(engagementLabel("rss", {})).toBeNull();
    expect(sourceLabel("lobsters")).toBe("Lobsters");
    expect(sourceLabel("unknown")).toBe("Web");
  });
});
