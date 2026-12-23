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

  it("keeps CamelCase names such as WebAssembly, PostgreSQL and iPhone", () => {
    const found = texts("Running WebAssembly next to PostgreSQL on an iPhone");
    expect(found).toEqual(expect.arrayContaining(["WebAssembly", "PostgreSQL", "iPhone"]));
  });

  it("still drops lower-case words and short tokens", () => {
    expect(texts("running wasm on it")).toEqual(["running wasm"]);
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
