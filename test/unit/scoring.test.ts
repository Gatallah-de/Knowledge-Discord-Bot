import { describe, expect, it } from "vitest";
import { crossSourceFactor, recencyFactor, scoreStory } from "../../src/core/scoring.js";

const now = new Date("2026-12-23T18:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

describe("recencyFactor", () => {
  it("halves every 24 hours", () => {
    expect(recencyFactor(hoursAgo(0), now)).toBe(1);
    expect(recencyFactor(hoursAgo(24), now)).toBeCloseTo(0.5);
    expect(recencyFactor(hoursAgo(48), now)).toBeCloseTo(0.25);
  });

  it("is neutral without a date and capped for future dates", () => {
    expect(recencyFactor(null, now)).toBe(0.5);
    expect(recencyFactor(hoursAgo(-2), now)).toBe(1);
  });
});

describe("crossSourceFactor", () => {
  it("maps 1 → 0 and saturates at 4 sources", () => {
    expect(crossSourceFactor(1)).toBe(0);
    expect(crossSourceFactor(2)).toBeCloseTo(1 / 3);
    expect(crossSourceFactor(4)).toBe(1);
    expect(crossSourceFactor(9)).toBe(1);
  });
});

describe("scoreStory", () => {
  const hnHot = { source: "hn", published_at: hoursAgo(10), engagement: { score: 500, comments: 300 } };
  const devtoCold = { source: "devto", published_at: hoursAgo(2), engagement: { reactions: 0, comments: 0 } };

  it("uses the earliest copy's date, the best engagement and the number of sources", () => {
    const alone = scoreStory([devtoCold], now);
    const both = scoreStory([devtoCold, hnHot], now);
    expect(both.details.recency).toBeCloseTo(recencyFactor(hoursAgo(10), now));
    expect(both.details.engagement).toBeGreaterThan(alone.details.engagement);
    expect(both.details.crossSource).toBeCloseTo(1 / 3);
    expect(both.details.sources).toEqual(["devto", "hn"]);
  });

  it("decays as time passes", () => {
    const later = new Date(now.getTime() + 24 * 3_600_000);
    expect(scoreStory([hnHot], later).score).toBeLessThan(scoreStory([hnHot], now).score);
  });

  it("does not count the same source twice", () => {
    expect(scoreStory([hnHot, { ...hnHot }], now).details.crossSource).toBe(0);
  });
});
