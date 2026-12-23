import { describe, expect, it } from "vitest";
import { extractEntities, mergeEntities } from "../../src/core/entities.js";

const texts = (s: string) => extractEntities(s).map((e) => e.text);

describe("extractEntities (current n-gram heuristic)", () => {
  it("returns nothing for empty input", () => {
    expect(extractEntities("")).toEqual([]);
    expect(extractEntities("   ")).toEqual([]);
  });

  it("extracts multi-word phrases and ProperCase singles, skipping stopwords", () => {
    const out = texts("Kubernetes operators for Postgres clusters");
    expect(out).toContain("Kubernetes operators");
    expect(out).toContain("Postgres clusters");
    expect(out).toContain("Kubernetes");
    expect(out.some((t) => t.toLowerCase().split(" ").includes("for"))).toBe(false);
  });

  it("caps output at 30 entities", () => {
    const long = Array.from({ length: 80 }, (_, i) => `Word${i}`).join(" ");
    expect(extractEntities(long).length).toBeLessThanOrEqual(30);
  });

  // Known weakness, addressed by the LLM extractor in M3.
  it.fails("keeps CamelCase product names such as WebAssembly", () => {
    expect(texts("Running WebAssembly on the server")).toContain("WebAssembly");
  });
});

describe("mergeEntities", () => {
  it("dedupes case-insensitively, keeping the first surface form", () => {
    const merged = mergeEntities(
      [{ text: "React", type: "TERM" }],
      [{ text: "react", type: "TERM" }, { text: "Vite", type: "" }],
    );
    expect(merged).toEqual([
      { text: "React", type: "TERM" },
      { text: "Vite", type: "TERM" },
    ]);
  });
});
