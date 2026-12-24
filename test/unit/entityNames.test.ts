import { describe, expect, it } from "vitest";
import { NEWS_OUTLETS, aliasAllowed, entityKey, isRepoName, publisherKeys } from "../../src/core/entityNames.js";
import { connectedPart, type GNode } from "../../src/core/graph.js";
import { alsoMentionedLine, graphText } from "../../src/bot/commands/graph.js";

describe("entityKey", () => {
  it("compares names case-insensitively, ignoring spacing, a leading 'the' and trailing punctuation", () => {
    expect(entityKey("Germany")).toBe(entityKey("germany"));
    expect(entityKey("  The  Guardian ")).toBe("guardian");
    expect(entityKey("Saxony-Anhalt,")).toBe("saxony-anhalt");
  });

  it("keeps the dots and signs that make a name", () => {
    expect(entityKey("Node.js")).toBe("node.js");
    expect(entityKey("C++")).toBe("c++");
    expect(entityKey("U.S.")).toBe("u.s.");
  });
});

describe("publisherKeys", () => {
  it("names the publisher by its author field, feed and site", () => {
    const keys = publisherKeys({ source: "gnews", author: "11Alive.com", url: "https://www.11alive.com/article/x", raw: {} });
    expect([...keys]).toEqual(expect.arrayContaining(["11alive.com", "11alive", "google news"]));
    const dw = publisherKeys({ source: "rss", author: "Jane Doe", url: "https://www.dw.com/en/x", raw: { feed: "Deutsche Welle" } });
    expect([...dw]).toEqual(expect.arrayContaining(["deutsche welle", "dw.com", "jane doe"]));
  });

  it("never shortens a site to a name that could be an entity of its own", () => {
    const keys = publisherKeys({ source: "github", author: "octocat", url: "https://github.com/octocat/x", raw: {} });
    expect(keys.has("github")).toBe(false);
    expect(keys.has("github.com")).toBe(true);
  });

  it("lists news outlets and agencies, but not ordinary organizations", () => {
    for (const o of ["Reuters", "Anadolu Ajansı", "DW", "tagesschau", "Associated Press"]) expect(NEWS_OUTLETS.has(entityKey(o))).toBe(true);
    for (const o of ["Bundestag", "Lockheed Martin", "GitHub", "NASA"]) expect(NEWS_OUTLETS.has(entityKey(o))).toBe(false);
  });
});

const n = (id: string, weight: number): GNode => ({ id, label: id.toUpperCase(), weight });

describe("connectedPart", () => {
  it("draws only nodes with an edge; the rest are also mentioned, most-mentioned first", () => {
    const g = connectedPart([n("a", 5), n("b", 3), n("c", 4), n("d", 1)], [{ src: "a", dst: "b", weight: 2 }]);
    expect(g.nodes.map((x) => x.id)).toEqual(["a", "b"]);
    expect(g.alsoMentioned.map((x) => x.id)).toEqual(["c", "d"]);
    expect(g.edges).toHaveLength(1);
  });

  it("ignores self-loops and edges to nodes outside the selection", () => {
    const g = connectedPart([n("a", 1), n("b", 1)], [{ src: "a", dst: "a", weight: 1 }, { src: "a", dst: "z", weight: 1 }]);
    expect(g.nodes).toEqual([]);
    expect(g.edges).toEqual([]);
    expect(g.alsoMentioned).toHaveLength(2);
  });
});

describe("graph text", () => {
  it("lists entities with their story and link counts, then the also-mentioned ones", () => {
    const g = connectedPart([n("a", 2), n("b", 1), n("c", 1)], [{ src: "a", dst: "b", weight: 1 }]);
    const text = graphText("demo", "7d", g);
    expect(text).toContain("**1.** A: 2 stories, linked to 1 entity");
    expect(text).toContain("**2.** B: 1 story, linked to 1 entity");
    expect(text).toContain("Also mentioned: C");
  });

  it("shortens a long also-mentioned list", () => {
    const many = Array.from({ length: 30 }, (_, i) => n(`e${i}`, 1));
    expect(alsoMentionedLine(many, 25)).toMatch(/ and 5 more$/);
    expect(alsoMentionedLine([])).toBe("");
  });
});

describe("aliasAllowed", () => {
  it("keeps acronyms and real alternative names", () => {
    for (const a of ["NRW", "R3F", "F1", "AFD", "RKI", "Alternative für Deutschland", "Wasm"]) expect(aliasAllowed(a)).toBe(true);
  });

  it("drops common English words and short names not written in capitals", () => {
    for (const a of ["Next", "memo", "Node", "REST", "House", "Bears", "dc", "Mac", "Pa.", "flu", "K8s"]) expect(aliasAllowed(a)).toBe(false); // K8s, AfD, DW stay merged as seeds
  });
});

describe("isRepoName", () => {
  it("catches owner/repo and repo-style slugs named as projects", () => {
    for (const t of ["cloudflare/artifacts-sdk", "germany-info", "Bikepacking-Germany-2021", "multi_language_translation"]) {
      expect(isRepoName({ text: t, type: "PROJECT" })).toBe(true);
    }
  });

  it("keeps hyphenated names of other types, and projects without slug style", () => {
    expect(isRepoName({ text: "Saxony-Anhalt", type: "PLACE" })).toBe(false);
    expect(isRepoName({ text: "COVID-19", type: "EVENT" })).toBe(false);
    expect(isRepoName({ text: "ESC/POS", type: "TECH" })).toBe(false);
    expect(isRepoName({ text: "wasmlet", type: "PROJECT" })).toBe(false);
  });
});
