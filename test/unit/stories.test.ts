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
  it("round-trip and stay within Discord's 100 characters", () => {
    const st = { topic: "machine learning", sources: ["hn", "devto", "lobsters"], window: "7d" as const, page: 3 };
    const id = digestCustomId("page", st);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseDigestCustomId(id)).toEqual({ kind: "page", ...st });
    expect(parseDigestCustomId("graph:x")).toBeNull();
  });
});
