import { describe, expect, it } from "vitest";
import { parseSourcesConfig, sourcesConfig } from "../../src/config/index.js";
import { SOURCES } from "../../src/sources/index.js";
import { TOPIC_TYPES, sourcesForType } from "../../src/core/topicType.js";

const weights = "weights: { recency: 1, engagement: 1, crossSource: 1 }";
/** A types: block with the same sources for every type. */
const types = (src: string) => `types: { ${TOPIC_TYPES.map((t) => `${t}: [${src}]`).join(", ")} }`;

describe("sources.yml", () => {
  it("loads and validates regardless of cwd", () => {
    expect(sourcesConfig.enabled.length).toBeGreaterThan(0);
    expect(sourcesConfig.weights.recency).toBeTypeOf("number");
    expect(sourcesConfig.rss.feeds.length).toBeGreaterThan(0);
  });

  it("only enables registered sources, and no longer includes reddit", () => {
    for (const key of sourcesConfig.enabled) expect(SOURCES.has(key)).toBe(true);
    expect(SOURCES.has("reddit" as never)).toBe(false);
  });

  it("rejects unknown sources and bad feed URLs", () => {
    expect(() => parseSourcesConfig(`enabled: [reddit]\n${weights}\n${types("rss")}`)).toThrow(/enabled\.0/);
    expect(() =>
      parseSourcesConfig(`enabled: [rss]\nrss: { feeds: [{ name: x, url: "ftp://x" }] }\n${weights}\n${types("rss")}`),
    ).toThrow(/rss\.feeds\.0\.url/);
  });

  it("names sources for every topic type, each with an enabled one", () => {
    for (const t of TOPIC_TYPES) expect(sourcesForType(t).length).toBeGreaterThan(0);
    expect(sourcesForType("tech")).toEqual(["hn", "github", "lobsters", "devto", "rss"]);
    expect(sourcesForType("news")).toContain("gnews");
    for (const t of ["news", "gaming", "science"] as const) {
      expect(sourcesForType(t)).toEqual(["gnews", "rss"]);
      expect(sourcesConfig.rss.feeds.filter((f) => f.types.includes(t)).length).toBeGreaterThanOrEqual(3);
    }
    expect(sourcesConfig.rss.feeds.filter((f) => f.lang !== "en").map((f) => f.name)).toEqual(["Tagesschau", "BBC Arabic", "Al Jazeera Arabic"]);
    expect(() => parseSourcesConfig(`enabled: [hn]\n${weights}\n${types("gnews")}`)).toThrow(/types\.tech: no enabled source/);
    expect(() => parseSourcesConfig(`enabled: [hn]\n${weights}\ntypes: { tech: [hn] }`)).toThrow(/types\.news/);
  });
});
