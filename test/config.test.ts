import { describe, expect, it } from "vitest";
import { sourcesConfig } from "../src/config/index.js";
import { SOURCES } from "../src/sources/index.js";

describe("sources.yml", () => {
  it("loads and validates regardless of cwd", () => {
    expect(sourcesConfig.enabled.length).toBeGreaterThan(0);
    expect(sourcesConfig.weights.recency).toBeTypeOf("number");
  });

  it("only enables registered sources", () => {
    for (const key of sourcesConfig.enabled) expect(SOURCES.has(key)).toBe(true);
  });
});
