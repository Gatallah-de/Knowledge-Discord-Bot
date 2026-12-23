import { describe, expect, it } from "vitest";
import { cosine, hashingEmbedder, toVector } from "../../src/embed/embedder.js";
import { judgeRelevance, SIMILARITY_THRESHOLD, topicProfile } from "../../src/embed/relevance.js";

describe("hashingEmbedder (test stand-in)", () => {
  it("returns unit vectors where shared words mean higher similarity", async () => {
    const [a, b, c] = await hashingEmbedder().embed(["rust async runtime", "async runtime for rust", "chocolate cake recipe"]);
    expect(a).toHaveLength(384);
    expect(cosine(a, a)).toBeCloseTo(1, 6);
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
  });

  it("formats pgvector literals", () => {
    expect(toVector([0.5, -1, NaN])).toBe("[0.500000,-1.000000,0]");
  });
});

describe("judgeRelevance", () => {
  it("trusts Claude's technologies when there are any", () => {
    expect(judgeRelevance("react", { technologies: ["react native", "kotlin"], similarity: 0.1 })).toBe(true);
    expect(judgeRelevance("react", { technologies: [], similarity: 0.9 })).toBe(false);
  });

  it("lets a tag feed's tag decide when Claude found no technologies at all", () => {
    expect(judgeRelevance("react", { technologies: [], similarity: null, fromTagFeed: true })).toBe(true);
    expect(judgeRelevance("react", { technologies: ["vite"], similarity: null, fromTagFeed: true })).toBe(false);
    expect(judgeRelevance("react", { technologies: [], similarity: null, fromTagFeed: false })).toBe(false);
  });

  it("matches topics that aren't software against Claude's other entities", () => {
    const germany = [{ text: "Germany", type: "PLACE" }, { text: "Thales", type: "ORG" }];
    expect(judgeRelevance("germany", { technologies: [], entities: germany, similarity: null })).toBe(true);
    expect(judgeRelevance("Thales", { technologies: [], entities: germany, similarity: null })).toBe(true);
    // "New Germany, Minnesota" is not Germany
    expect(judgeRelevance("germany", { technologies: [], entities: [{ text: "New Germany", type: "PLACE" }], similarity: null })).toBe(false);
    // a technology mentioned in passing is left to `technologies`
    expect(judgeRelevance("react", { technologies: ["vue"], entities: [{ text: "React", type: "TECH" }], similarity: null })).toBe(false);
  });

  it("judges by the topic's type", () => {
    const none = { technologies: [] as string[], similarity: null };
    // news: an entity equal to the topic or an alias, of any kind; look-alikes are not equal
    const de = { type: "news" as const, aliases: ["deutschland", "ألمانيا"] };
    expect(judgeRelevance("germany", { ...none, ...de, entities: [{ text: "Deutschland", type: "PLACE" }] })).toBe(true);
    expect(judgeRelevance("germany", { ...none, ...de, entities: [{ text: "ألمانيا", type: "PLACE" }] })).toBe(true);
    expect(judgeRelevance("germany", { ...none, ...de, entities: [{ text: "Germany's Got Talent", type: "PRODUCT" }] })).toBe(false);
    // gaming: a game named after the topic counts, a person or company named after it doesn't
    const g = { type: "gaming" as const, aliases: ["the legend of zelda"] };
    const totk = { text: "The Legend of Zelda: Tears of the Kingdom", type: "PRODUCT" };
    expect(judgeRelevance("zelda", { ...none, ...g, entities: [totk] })).toBe(true);
    expect(judgeRelevance("zelda", { ...none, ...g, entities: [{ text: "Zelda Williams", type: "PERSON" }] })).toBe(false);
    expect(judgeRelevance("zelda", { ...none, ...g, entities: [{ text: "Zelda's Pizzeria", type: "ORG" }] })).toBe(false);
    // science: aliases (the full name of an abbreviation)
    const j = { type: "science" as const, aliases: ["james webb space telescope"] };
    expect(judgeRelevance("jwst", { ...none, ...j, entities: [{ text: "James Webb Space Telescope", type: "PRODUCT" }] })).toBe(true);
    expect(judgeRelevance("jwst", { ...none, ...j, entities: [{ text: "JWST Logistics", type: "ORG" }] })).toBe(false);
    // the tag-feed rule is for software topics only
    expect(judgeRelevance("zelda", { ...none, ...g, fromTagFeed: true })).toBe(false);
  });

  it("frames the embedded topic by its type", () => {
    expect(topicProfile("germany", "news", ["deutschland"])).toBe("germany, deutschland: news, current affairs, politics, society");
    expect(topicProfile("football", "other")).toBe("football");
  });

  it("falls back to embedding similarity, then to unknown", () => {
    expect(judgeRelevance("rust", { technologies: null, similarity: SIMILARITY_THRESHOLD + 0.01 })).toBe(true);
    expect(judgeRelevance("rust", { technologies: null, similarity: SIMILARITY_THRESHOLD - 0.01 })).toBe(false);
    expect(judgeRelevance("rust", { technologies: null, similarity: null })).toBeNull();
  });

  it("embeds topics as software topics", () => {
    expect(topicProfile("React")).toMatch(/^react.*software development/);
  });
});
