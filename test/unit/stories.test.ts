import { describe, expect, it } from "vitest";
import { clusterStories, needsEventCheck, sameStory, storySources, topicExclusions, type StoryItem } from "../../src/core/stories.js";
import { cosine } from "../../src/embed/embedder.js";
import { digestCustomId, formatStory, parseDigestCustomId, truncate, truncateSentences } from "../../src/bot/digestView.js";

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

describe("truncateSentences", () => {
  const text = "React 20 ships a compiler. It removes most useMemo calls! Is that safe? Meta says yes.";

  it("keeps the whole sentences that fit", () => {
    expect(truncateSentences(text, 200)).toBe(text);
    expect(truncateSentences(text, 60)).toBe("React 20 ships a compiler. It removes most useMemo calls!");
    expect(truncateSentences(text, 30)).toBe("React 20 ships a compiler.");
  });

  it("doesn't take abbreviations or version numbers for the end of a sentence", () => {
    const t = "Tools, e.g. bundlers, now support v1.2 of the spec. A second sentence follows here.";
    expect(truncateSentences(t, 60)).toBe("Tools, e.g. bundlers, now support v1.2 of the spec.");
  });

  it("keeps a closing quote with its sentence", () => {
    expect(truncateSentences('The team said "it is ready." Later they added more detail.', 40)).toBe('The team said "it is ready."');
  });

  it("cuts at a word, with an ellipsis, only when the first sentence is too long", () => {
    expect(truncateSentences("One very long sentence without any end in sight at all", 20)).toBe("One very long…");
  });
});

describe("formatStory summaries", () => {
  it("end at a sentence boundary instead of mid-sentence", () => {
    const sentence = "This sentence is exactly sixty characters long, more or less.";
    const summary = Array.from({ length: 8 }, () => sentence).join(" ");
    const item = { id: "a", source: "hn", url: "https://x.example", title: "T", engagement: null, published_at: null, copy_sources: [], vec: null };
    const out = formatStory({ lead: item as never, members: [item as never] }, 1, summary);
    const quoted = out.split("\n").find((l) => l.startsWith("> "))!;
    expect(quoted.endsWith("more or less.")).toBe(true);
    expect(quoted.length).toBeLessThanOrEqual(322);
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

describe("sameStory", () => {
  const llm = (entities: Array<[string, string]>, author: string | null = null) => ({
    analysis_source: "llm",
    entities: entities.map(([text, type]) => ({ text, type })),
    author,
    raw: {},
  });
  const exclude = topicExclusions({ topic: "germany", aliases: ["deutschland"], matchTerms: ["german", "berlin"] });
  const u18 = llm([["Germany", "PLACE"], ["The Hockey News", "ORG"]], "The Hockey News");
  const wjc = llm([["Germany", "PLACE"], ["World Juniors", "EVENT"], ["Pro Hockey Rumors", "ORG"]], "Pro Hockey Rumors");

  it("goes by similarity alone outside the in-between band", () => {
    expect(sameStory(u18, wjc, 0.5, exclude)).toBe(false);
    expect(sameStory(u18, wjc, 0.85, exclude)).toBe(true);
  });

  it("in between, groups articles that share something specific, not the topic, a place or a publisher", () => {
    expect(needsEventCheck(u18, wjc, 0.57, exclude)).toBe(true);
    const a = llm([["Germany", "PLACE"], ["Bundestag", "ORG"]]);
    const b = llm([["Berlin", "PLACE"], ["Bundestag", "ORG"]]);
    expect(sameStory(a, b, 0.6, exclude)).toBe(true);
    expect(needsEventCheck(a, b, 0.6, exclude)).toBe(false);
    const samePublisher = llm([["Pro Hockey Rumors", "ORG"]], "Pro Hockey Rumors");
    expect(needsEventCheck(samePublisher, wjc, 0.6, exclude)).toBe(true);
  });

  it("in between, follows Claude's same-event answer, and keeps a pair apart without one", () => {
    expect(sameStory(u18, wjc, 0.57, exclude, 0.55, false)).toBe(false);
    expect(sameStory(u18, wjc, 0.57, exclude, 0.55, true)).toBe(true);
    expect(sameStory(u18, wjc, 0.57, exclude)).toBe(false);
  });

  it("groups articles Claude didn't analyze by similarity alone", () => {
    const heuristic = { analysis_source: "heuristic", entities: [], author: null, raw: {} };
    expect(sameStory(heuristic, wjc, 0.57, exclude)).toBe(true);
    expect(needsEventCheck(heuristic, wjc, 0.57, exclude)).toBe(false);
  });

  it("clusters by the decided answers", () => {
    const a = item("a", unit(1, 0.2, 0), { ...u18 } as Partial<StoryItem>);
    const b = item("b", unit(0.6, 1, 0), { ...wjc } as Partial<StoryItem>);
    const sim = cosine(a.vec!, b.vec!);
    expect(sim).toBeGreaterThan(0.55);
    expect(sim).toBeLessThan(0.8);
    expect(clusterStories([a, b], 0.55, exclude).length).toBe(2);
    expect(clusterStories([a, b], 0.55, exclude, new Map([["a|b", true]])).length).toBe(1);
  });
});
