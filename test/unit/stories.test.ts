import { describe, expect, it } from "vitest";
import { clusterStories, storySources, type StoryItem } from "../../src/core/stories.js";
import { digestCustomId, formatStory, parseDigestCustomId, truncate } from "../../src/bot/digestView.js";

const unit = (...xs: number[]) => {
  const n = Math.hypot(...xs);
  return xs.map((x) => x / n);
};
function item(id: string, vec: number[] | null, extra: Partial<StoryItem> = {}): StoryItem {
  return {
    id, source: "hn", url: `https://example.com/${id}`, title: `Title ${id}`, vec, copy_sources: [],
    published_at: new Date(Date.now() - 3 * 3.6e6).toISOString(), engagement: { score: 120 },
    ai_summary: null, summary: null,
    ...extra,
  } as StoryItem;
}

describe("clusterStories", () => {
  it("groups similar items under the best-ranked one and keeps the rest apart", () => {
    const stories = clusterStories([
      item("a", unit(1, 0.1, 0)),
      item("b", unit(0, 1, 0)),
      item("c", unit(1, 0.2, 0)), // same story as a
      item("d", null), // no embedding: its own story
    ]);
    expect(stories.map((s) => s.members.map((m) => m.id))).toEqual([["a", "c"], ["b"], ["d"]]);
  });

  it("caps a story at five articles", () => {
    const v = unit(1, 0, 0);
    const stories = clusterStories(Array.from({ length: 7 }, (_, i) => item(`x${i}`, v)));
    expect(stories.map((s) => s.members.length)).toEqual([5, 2]);
  });

  it("lists every source a story appeared on, copies included", () => {
    const [s] = clusterStories([item("a", unit(1, 0), { copy_sources: ["gnews"] }), item("b", unit(1, 0), { source: "devto" })]);
    expect(storySources(s)).toEqual(["hn", "gnews", "devto"]);
  });
});

describe("formatStory", () => {
  it("shows the headline, meta line, summary and related links", () => {
    const [s] = clusterStories([item("a", unit(1, 0)), item("b", unit(1, 0), { source: "devto", title: "Other [take]" })]);
    expect(formatStory(s, 1, "What happened.")).toBe(
      [
        "**1. [Title a](https://example.com/a)**",
        "3h ago · 120 pts · HN, DEV",
        "> What happened.",
        "Also: [Other take](https://example.com/b) (DEV)",
      ].join("\n"),
    );
  });

  it("truncates on word boundaries with an ellipsis", () => {
    expect(truncate("one two three four", 10)).toBe("one two…");
  });
});

describe("digest button ids", () => {
  it("carry the snapshot and the page, and stay within Discord's 100 characters", () => {
    const id = digestCustomId("page", "AbC-123_xyz0", 3);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseDigestCustomId(id)).toEqual({ kind: "page", snapshot: "AbC-123_xyz0", page: 3 });
    expect(parseDigestCustomId(digestCustomId("page", "AbC-123_xyz0", 0, ":p"))).toEqual({ kind: "page", snapshot: "AbC-123_xyz0", page: 0 });
    expect(parseDigestCustomId("graph:x")).toBeNull();
  });

  it("still read the buttons of messages posted before snapshots", () => {
    expect(parseDigestCustomId("digest:page:machine%20learning:hn%2Cdevto:7d:3")).toEqual({
      kind: "page",
      legacy: { topic: "machine learning", sources: ["hn", "devto"], window: "7d", page: 3 },
    });
    expect(parseDigestCustomId("digest:page:react::24h:0:p")).toEqual({
      kind: "page",
      legacy: { topic: "react", sources: [], window: "24h", page: 0 },
    });
  });
});
