import { describe, expect, it } from "vitest";
import { rankRising, sparkline } from "../../src/core/trends.js";
import { renderTrends, trendLines } from "../../src/bot/commands/trends.js";
import type { EntityCount } from "../../src/core/entityStats.js";

const e = (label: string, current: number, previous: number): EntityCount => ({ id: label, label, type: "ORG", category: "organization", current, previous });

describe("sparkline", () => {
  it("scales days to block heights, with the busiest day full", () => {
    expect(sparkline([0, 1, 2, 4])).toBe("▁▃▅█");
    expect(sparkline([0, 0, 0])).toBe("▁▁▁");
    expect(sparkline([1, 0, 1])).toBe("█▁█");
  });
});

describe("rankRising", () => {
  it("ranks by gain, then by mentions now, and leaves out what didn't rise", () => {
    const r = rankRising([e("A", 5, 4), e("B", 6, 2), e("C", 4, 0), e("D", 1, 3), e("E", 2, 2)], 10);
    expect(r.map((x) => [x.entity.label, x.rise])).toEqual([["B", 4], ["C", 4], ["A", 1]]);
  });
});

describe("rendering", () => {
  const trend = { entity: e("Alpha [Corp]", 7, 3), rise: 4, perDay: [0, 1, 0, 2, 4], story: { id: "s", title: "Alpha opens a plant", url: "https://x.example/a", source: "gnews" } };

  it("gives each trend its change, sparkline and example story", () => {
    const text = trendLines(trend, 1);
    expect(text).toContain("**1. Alpha Corp** ↑4 (3 → 7) · organization");
    expect(text).toContain("`▁▃▁▅█`");
    expect(text).toContain("> [Alpha opens a plant](https://x.example/a)");
  });

  it("says so when nothing rose, and stays within Discord's limit", () => {
    expect(renderTrends("t", "7d", []).toJSON().description).toMatch(/^Nothing rose/);
    const many = Array.from({ length: 60 }, (_, i) => ({ ...trend, entity: e(`E${i}`.padEnd(60, "x"), 9, 1) }));
    expect(renderTrends("t", "7d", many).toJSON().description!.length).toBeLessThanOrEqual(4096);
  });
});
