import { describe, expect, it } from "vitest";
import { jobKey } from "../../src/queue/jobs.js";
import { ingestKey } from "../../src/queue/enqueue.js";

describe("job keys", () => {
  it("escape ':' so they are safe as ids and dedupe keys", () => {
    expect(jobKey("enrich", "abc")).toBe("enrich|abc");
    expect(jobKey("graph", "c++: the good parts")).not.toContain(":");
    expect(ingestKey({ topic: "a:b", sources: ["hn"], window: "24h" })).not.toContain(":");
  });

  it("cannot collide through the separator", () => {
    expect(jobKey("a|b", "c")).not.toBe(jobKey("a", "b|c"));
  });
});

describe("ingestKey", () => {
  it("ignores source order, duplicates and case", () => {
    expect(ingestKey({ topic: "rust", sources: ["hn", "devto"], window: "7d" })).toBe(
      ingestKey({ topic: "rust", sources: ["DEVTO", "hn", "hn"], window: "7d" }),
    );
  });

  it("normalizes the topic", () => {
    expect(ingestKey({ topic: "  Rust  Lang ", sources: ["hn"], window: "7d" })).toBe(
      ingestKey({ topic: "rust lang", sources: ["hn"], window: "7d" }),
    );
  });

  it("separates windows", () => {
    expect(ingestKey({ topic: "rust", sources: ["hn"], window: "7d" })).not.toBe(
      ingestKey({ topic: "rust", sources: ["hn"], window: "24h" }),
    );
  });
});
