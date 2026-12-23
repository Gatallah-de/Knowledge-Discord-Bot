import { describe, expect, it } from "vitest";
import { jobKey } from "../../src/queue/jobs.js";
import { ingestJobId } from "../../src/queue/publish.js";

describe("job ids", () => {
  it("never contain ':' (BullMQ rejects them)", () => {
    expect(jobKey("enrich", "abc")).toBe("enrich|abc");
    expect(jobKey("graph", "c++: the good parts")).not.toContain(":");
    expect(ingestJobId({ topic: "a:b", sources: ["hn"], window: "24h" })).not.toContain(":");
  });

  it("are stable and order-independent for sources", () => {
    expect(ingestJobId({ topic: "rust", sources: ["hn", "devto"], window: "7d" })).toBe(
      ingestJobId({ topic: "rust", sources: ["devto", "hn"], window: "7d" }),
    );
  });

  it("cannot collide through the separator", () => {
    expect(jobKey("a|b", "c")).not.toBe(jobKey("a", "b|c"));
  });
});
