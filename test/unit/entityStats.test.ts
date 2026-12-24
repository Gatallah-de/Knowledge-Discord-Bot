import { describe, expect, it } from "vitest";
import { categoryOf, changeLabel, windowBounds, type EntityCount } from "../../src/core/entityStats.js";
import { renderBarsPNG } from "../../src/graph/renderBars.js";

describe("categoryOf", () => {
  it("maps entity types to the five colors", () => {
    expect(categoryOf("PERSON")).toBe("person");
    expect(categoryOf("ORG")).toBe("organization");
    expect(categoryOf("PLACE")).toBe("place");
    expect(["TECH", "PRODUCT", "PROJECT"].map(categoryOf)).toEqual(["product", "product", "product"]);
    expect(["EVENT", "TERM", "", null].map(categoryOf)).toEqual(["other", "other", "other", "other"]);
  });
});

describe("changeLabel", () => {
  it("shows the change against the previous window", () => {
    expect(changeLabel({ current: 7, previous: 3 })).toBe("↑4");
    expect(changeLabel({ current: 2, previous: 5 })).toBe("↓3");
    expect(changeLabel({ current: 4, previous: 4 })).toBe("=");
    expect(changeLabel({ current: 3, previous: 0 })).toBe("new");
  });
});

describe("windowBounds", () => {
  it("puts the previous window right before the current one, of the same length", () => {
    const now = new Date("2026-12-24T12:00:00Z");
    const b = windowBounds("7d", now);
    expect(b.currentStart.toISOString()).toBe("2026-12-17T12:00:00.000Z");
    expect(b.previousStart.toISOString()).toBe("2026-12-10T12:00:00.000Z");
  });
});

describe("renderBarsPNG", () => {
  const row = (label: string, current: number, previous: number, category: EntityCount["category"]): EntityCount => ({
    id: label, label, type: "", category, current, previous,
  });

  it("draws a PNG whose height grows with the number of bars", () => {
    const one = renderBarsPNG([row("Rust", 3, 1, "product")], { title: "t", subtitle: "s" });
    const ten = renderBarsPNG(Array.from({ length: 10 }, (_, i) => row(`E${i}`, 10 - i, i, "person")), { title: "t", subtitle: "s" });
    expect(one.subarray(1, 4).toString()).toBe("PNG");
    expect(ten.readUInt32BE(20)).toBeGreaterThan(one.readUInt32BE(20)); // IHDR height
  });
});
