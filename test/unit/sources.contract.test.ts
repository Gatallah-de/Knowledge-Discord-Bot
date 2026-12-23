// Contract tests: each adapter against recorded responses (test/fixtures/sources).
// They pin both the request we send and how we normalize what comes back.
import { describe, expect, it } from "vitest";
import { hn } from "../../src/sources/hn.js";
import { createGithubAdapter } from "../../src/sources/github.js";
import { googleNews } from "../../src/sources/googleNews.js";
import { lobsters } from "../../src/sources/lobsters.js";
import { devto } from "../../src/sources/devto.js";
import { AllFeedsFailedError, createRssAdapter } from "../../src/sources/rss.js";
import { SourceHttpError } from "../../src/sources/http.js";
import type { NormalizedItem } from "../../src/sources/types.js";
import { FIXTURE_NOW, testContext } from "../helpers/fakeFetch.js";

const params = { topic: "rust", window: "7d" as const, limit: 50 };
const daysAgoEpoch = (d: number) => Math.floor(FIXTURE_NOW.getTime() / 1000) - d * 86_400;

function expectWellFormed(items: NormalizedItem[], source: string) {
  expect(items.length).toBeGreaterThan(0);
  for (const it of items) {
    expect(it.source).toBe(source);
    expect(it.id).toMatch(/^[0-9a-f]{64}$/);
    expect(() => new URL(it.url)).not.toThrow();
    expect(it.title.length).toBeGreaterThan(0);
    if (it.published_at !== null) expect(new Date(it.published_at).toISOString()).toBe(it.published_at);
  }
  expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
}

describe("hn (Algolia)", () => {
  const routes = [{ match: "https://hn.algolia.com/api/v1/search", file: "hn-search.json" }];

  it("searches stories within the window", async () => {
    const { ctx, requests } = testContext(routes);
    await hn.search(params, ctx);
    const q = requests[0].url.searchParams;
    expect(q.get("query")).toBe("rust");
    expect(q.get("tags")).toBe("story");
    expect(q.get("numericFilters")).toBe(`created_at_i>${daysAgoEpoch(7)}`);
  });

  it("normalizes hits and drops ones whose title is off-topic", async () => {
    const { ctx } = testContext(routes);
    const items = await hn.search(params, ctx);
    expectWellFormed(items, "hn");
    expect(items.map((i) => i.title)).not.toContain("Ask HN: What are you working on?");
    expect(items).toHaveLength(3);
    expect(items[0].engagement).toEqual({ score: 122, comments: 20 });
  });

  it("falls back to the discussion URL for text posts", async () => {
    const { ctx } = testContext(routes);
    const post = (await hn.search(params, ctx)).find((i) => i.title === "2027 will be a pivotal year for Rust");
    expect(post?.url).toBe("https://news.ycombinator.com/item?id=51016989");
  });
});

describe("github", () => {
  const routes = [{ match: "https://api.github.com/search/repositories", file: "github-search.json" }];

  it("queries repos created within the window, sorted by stars", async () => {
    const { ctx, requests } = testContext(routes);
    await createGithubAdapter(undefined).search(params, ctx);
    const q = requests[0].url.searchParams;
    expect(q.get("q")).toBe("rust in:name,description,topics created:>=2026-12-16");
    expect(q.get("sort")).toBe("stars");
    expect(requests[0].headers.authorization).toBeUndefined();
  });

  it("sends the token when configured", async () => {
    const { ctx, requests } = testContext(routes);
    await createGithubAdapter("t0ken").search(params, ctx);
    expect(requests[0].headers.authorization).toBe("Bearer t0ken");
  });

  it("normalizes repositories", async () => {
    const { ctx } = testContext(routes);
    const items = await createGithubAdapter(undefined).search(params, ctx);
    expectWellFormed(items, "github");
    expect(items[0]).toMatchObject({ title: "owner/skyphone", author: "owner", engagement: { stars: 945 } });
  });
});

describe("gnews", () => {
  const routes = [{ match: "https://news.google.com/rss/search", file: "gnews-search.xml" }];

  it("passes the window to the search and honours the limit (not the day count)", async () => {
    const { ctx, requests } = testContext(routes);
    const items = await googleNews.search({ ...params, limit: 2 }, ctx);
    expect(requests[0].url.searchParams.get("q")).toBe("rust when:7d");
    expect(items).toHaveLength(2);
  });

  it("splits the publisher out of the title", async () => {
    const { ctx } = testContext(routes);
    const items = await googleNews.search(params, ctx);
    expectWellFormed(items, "gnews");
    expect(items[1]).toMatchObject({
      title: "Linux 7.5 Introduces RXArray Module As Part Of New Rust Code",
      author: "Phoronix",
    });
  });
});

describe("lobsters", () => {
  it("uses the topic's tag feed when it exists", async () => {
    const { ctx, requests } = testContext([{ match: "https://lobste.rs/t/rust.json", file: "lobsters-tag.json" }]);
    const items = await lobsters.search(params, ctx);
    expect(requests).toHaveLength(1);
    expectWellFormed(items, "lobsters");
    expect(items).toHaveLength(3);
    expect(items[0].engagement).toHaveProperty("score");
  });

  it("falls back to filtering newest and hottest when the tag does not exist", async () => {
    const { ctx, requests } = testContext([
      { match: "https://lobste.rs/t/", status: 404, body: "<!doctype html>" },
      { match: "https://lobste.rs/newest.json", file: "lobsters-newest.json" },
      { match: "https://lobste.rs/hottest.json", body: "[]" },
    ]);
    const items = await lobsters.search({ ...params, topic: "Fidget" }, ctx);
    expect(requests.map((r) => r.url.pathname)).toEqual(["/t/fidget.json", "/newest.json", "/hottest.json"]);
    expect(items.map((i) => i.title)).toEqual(["Tree biasing in the Fidget bytecode interpreter"]);
  });

  it("matches on tags in the fallback too", async () => {
    const { ctx } = testContext([
      { match: "https://lobste.rs/t/", status: 404 },
      { match: "https://lobste.rs/newest.json", file: "lobsters-newest.json" },
      { match: "https://lobste.rs/hottest.json", body: "[]" },
    ]);
    const items = await lobsters.search({ ...params, topic: "compilers hardware" }, ctx);
    expect(items).toHaveLength(0); // multi-word topic, no tag match: nothing
    const games = await lobsters.search({ ...params, topic: "video" }, ctx);
    expect(games.map((i) => i.title)).toEqual(["So, I rewrote my game in C3"]);
  });
});

describe("devto", () => {
  const routes = [{ match: "https://dev.to/api/articles", file: "devto-articles.json" }];

  it("queries the tag slug with top=<days>", async () => {
    const { ctx, requests } = testContext(routes);
    await devto.search({ ...params, topic: "Machine Learning" }, ctx);
    const q = requests[0].url.searchParams;
    expect(q.get("tag")).toBe("machinelearning");
    expect(q.get("top")).toBe("7");
  });

  it("normalizes articles", async () => {
    const { ctx } = testContext(routes);
    const items = await devto.search(params, ctx);
    expectWellFormed(items, "devto");
    expect(items[0]).toMatchObject({
      title: "Why Are We Rewriting Everything in Rust?",
      author: "user13",
      engagement: { reactions: 59 },
    });
  });
});

describe("rss", () => {
  const feeds = [
    { name: "Rust Blog", url: "https://blog.example/atom.xml" },
    { name: "GitHub Blog", url: "https://gh.example/feed/" },
  ];
  const routes = [
    { match: "https://blog.example/atom.xml", file: "atom-feed.xml" },
    { match: "https://gh.example/feed/", file: "rss2-feed.xml" },
  ];

  it("parses Atom and RSS 2.0 and keeps entries that mention the topic", async () => {
    const { ctx } = testContext(routes);
    const rust = await createRssAdapter(feeds).search({ ...params, topic: "rustup" }, ctx);
    expect(rust.map((i) => i.title)).toEqual(["Announcing rustup 1.29.4"]);
    expect(rust[0].url).toMatch(/^https:\/\/blog\.rust-lang\.org\//);

    const git = await createRssAdapter(feeds).search({ ...params, topic: "git" }, ctx);
    expect(git.map((i) => i.title)).toContain("Highlights from Git 2.98");
    expectWellFormed(git, "rss");
    expect(git[0].summary?.length ?? 0).toBeLessThanOrEqual(500);
    expect(git[0].summary).not.toMatch(/<[a-z]/i);
  });

  it("warns about a failing feed but returns the others", async () => {
    const { ctx, warnings } = testContext([routes[0], { match: "https://gh.example/feed/", status: 500 }]);
    const items = await createRssAdapter(feeds).search({ ...params, topic: "rustup" }, ctx);
    expect(items).toHaveLength(1);
    expect(warnings).toEqual([expect.objectContaining({ message: "rss feed failed", detail: expect.objectContaining({ feed: "GitHub Blog" }) })]);
  });

  it("fails when every feed fails", async () => {
    const { ctx } = testContext([{ match: "https://", status: 503 }]);
    await expect(createRssAdapter(feeds).search(params, ctx)).rejects.toBeInstanceOf(AllFeedsFailedError);
  });

  describe("by topic type", () => {
    const typed = [
      ...feeds, // no types: tech
      { name: "Tagesschau", url: "https://de.example/rss.xml", types: ["news"], lang: "de" },
      { name: "BBC Arabic", url: "https://ar.example/rss.xml", types: ["news"], lang: "ar" },
    ];
    const typedRoutes = [
      ...routes,
      { match: "https://de.example/rss.xml", file: "rss-de-feed.xml" },
      { match: "https://ar.example/rss.xml", file: "rss-ar-feed.xml" },
    ];
    const germany = { ...params, topic: "germany", type: "news", aliases: ["deutschland", "ألمانيا"] };

    it("reads only the feeds for the topic's type", async () => {
      const { ctx, requests } = testContext(typedRoutes);
      await createRssAdapter(typed).search(germany, ctx);
      expect(requests.map((r) => new URL(r.url).host).sort()).toEqual(["ar.example", "de.example"]);
      const tech = testContext(typedRoutes);
      await createRssAdapter(typed).search({ ...params, topic: "git" }, tech.ctx);
      expect(tech.requests.map((r) => new URL(r.url).host).sort()).toEqual(["blog.example", "gh.example"]);
      expect(await createRssAdapter(typed).search({ ...params, type: "gaming" }, ctx)).toEqual([]);
    });

    it("reads an RSS 1.0 feed such as Deutsche Welle's", async () => {
      const dw = [{ name: "Deutsche Welle", url: "https://dw.example/rdf", types: ["news"] }];
      const { ctx } = testContext([{ match: "https://dw.example/rdf", file: "rss1-dw-feed.xml" }]);
      const items = await createRssAdapter(dw).search({ ...params, topic: "germany", type: "news", matchTerms: ["saxony-anhalt"] }, ctx);
      expect(items.map((i) => i.title)).toEqual(["AfD remigration plans in Saxony-Anhalt: How far can they go?"]);
      expectWellFormed(items, "rss");
      expect(items[0].raw).toMatchObject({ feed: "Deutsche Welle", entry_id: expect.stringContaining("dw.com/en/afd-remigration") });
    });

    it("widens the match with a place's terms: adjectives, regions, cities", async () => {
      const { ctx } = testContext(typedRoutes);
      const without = await createRssAdapter(typed).search({ ...germany, aliases: [] }, ctx);
      expect(without).toEqual([]); // neither text names "germany" itself
      const items = await createRssAdapter(typed).search({ ...germany, aliases: [], matchTerms: ["deutschland", "الألماني"] }, ctx);
      expect(items.map((i) => i.title)).toEqual(["Bundestag beschließt den Haushalt für 2027", "المستشار الألماني يزور القاهرة لبحث التعاون الاقتصادي"]);
    });

    it("matches the topic's German and Arabic names, Arabic with attached prefixes", async () => {
      const { ctx } = testContext(typedRoutes);
      const items = await createRssAdapter(typed).search(germany, ctx);
      expect(items.map((i) => i.title)).toEqual([
        "Bundestag beschließt den Haushalt für 2027", // "Deutschland" in the text
        "المستشار الألماني يزور القاهرة لبحث التعاون الاقتصادي", // "لألمانيا": to Germany
      ]);
      expect(items.map((i) => (i.raw as { lang?: string }).lang)).toEqual(["de", "ar"]);
    });
  });
});

describe("http errors", () => {
  it("surfaces non-2xx responses as SourceHttpError with the status", async () => {
    const { ctx } = testContext([{ match: "https://api.github.com/", status: 403, body: '{"message":"API rate limit exceeded"}' }]);
    const err = await createGithubAdapter(undefined).search(params, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(SourceHttpError);
    expect(err.status).toBe(403);
    expect(err.message).toContain("rate limit");
  });
});
