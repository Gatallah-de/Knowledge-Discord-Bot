import { describe, expect, it } from "vitest";
import { SOURCES } from "../src/sources/index.js";
import { normalizeGithub } from "../src/sources/github.js";
import { normalizeGoogleNews } from "../src/sources/googleNews.js";
import { normalizeHnSearch } from "../src/sources/hn.js";

const algoliaHit = {
  objectID: "123",
  title: "React 19 released",
  url: "https://react.dev/blog",
  author: "dan",
  points: 300,
  created_at_i: 1_766_400_000,
};

describe("source normalizers", () => {
  it("normalizeGithub maps repo fields and stars", () => {
    const n = normalizeGithub({
      id: 1,
      html_url: "https://github.com/a/b",
      full_name: "a/b",
      stargazers_count: 42,
      created_at: "2026-12-01T00:00:00Z",
      owner: { login: "a" },
      description: "desc",
    });
    expect(n).toMatchObject({
      source: "github",
      url: "https://github.com/a/b",
      title: "a/b",
      author: "a",
      engagement: { stars: 42 },
      summary: "desc",
    });
    expect(n.id).toMatch(/^[0-9a-f]{64}$/);
  });

  it("normalizeGoogleNews parses pubDate and the publisher name", () => {
    const n = normalizeGoogleNews({
      title: "T",
      link: "https://news.google.com/rss/articles/abc",
      pubDate: "Tue, 22 Dec 2026 10:00:00 GMT",
      source: { "#text": "Reuters", "@_url": "https://reuters.com" },
    });
    expect(n.published_at).toBe("2026-12-22T10:00:00.000Z");
    expect(n.author).toBe("Reuters");
  });

  it("normalizeHnSearch handles an Algolia hit", () => {
    const n = normalizeHnSearch(algoliaHit);
    expect(n.published_at).toBe(new Date(algoliaHit.created_at_i * 1000).toISOString());
    expect(n.engagement).toEqual({ score: 300 });
  });

  // Known bug (audit): the registry pairs the Algolia fetcher with the Firebase
  // normalizer, so every HN item throws. Fixed in M1; flip to `it` then.
  it.fails("the registered HN adapter normalizes Algolia hits", () => {
    expect(() => SOURCES.get("hn")!.normalize([algoliaHit])).not.toThrow();
  });
});
