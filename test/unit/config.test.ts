import { describe, expect, it } from "vitest";
import { parseSourcesConfig, sourcesConfig } from "../../src/config/index.js";
import { SOURCES } from "../../src/sources/index.js";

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
    const weights = "weights: { recency: 1, engagement: 1, crossSource: 1 }";
    expect(() => parseSourcesConfig(`enabled: [reddit]\n${weights}`)).toThrow(/enabled\.0/);
    expect(() =>
      parseSourcesConfig(`enabled: [rss]\nrss: { feeds: [{ name: x, url: "ftp://x" }] }\n${weights}`),
    ).toThrow(/rss\.feeds\.0\.url/);
  });
});
