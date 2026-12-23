import { describe, expect, it } from "vitest";
import { topicMatcher, topicSlug } from "../../src/core/topicMatch.js";

describe("topicMatcher", () => {
  it("matches whole words case-insensitively", () => {
    const m = topicMatcher("Rust");
    expect(m("Why we rewrote it in rust")).toBe(true);
    expect(m("Rust: a retrospective")).toBe(true);
    expect(m("Trusty old tools")).toBe(false);
    expect(m(null)).toBe(false);
  });

  it("uses aliases", () => {
    const m = topicMatcher("kubernetes");
    expect(m("Scaling k8s clusters")).toBe(true);
  });

  it("escapes regex characters and handles non-ASCII boundaries", () => {
    expect(topicMatcher("c++")("Modern C++ in 2027")).toBe(true);
    expect(topicMatcher("node.js")("nodeXjs")).toBe(false);
    expect(topicMatcher("café")("Le café du coin")).toBe(true);
  });
});

describe("topicSlug", () => {
  it("lowercases and strips non-alphanumerics", () => {
    expect(topicSlug("Machine Learning")).toBe("machinelearning");
    expect(topicSlug("C++")).toBe("c");
    expect(topicSlug("!!!")).toBe("");
  });
});

describe("aliases", () => {
  it("knows the short names of postgresql and webassembly", () => {
    expect(topicMatcher("postgresql")("Branching for Postgres databases")).toBe(true);
    expect(topicMatcher("webassembly")("SQLite in the browser with WASM")).toBe(true);
    expect(topicMatcher("wasm")("WebAssembly GC ships")).toBe(true);
  });
});

describe("other names", () => {
  it("matches given aliases with word boundaries, and Arabic ones inside a word", () => {
    const germany = topicMatcher("germany", ["deutschland", "ألمانيا"]);
    expect(germany("Deutschland plant höhere Ausgaben")).toBe(true);
    expect(germany("Deutschlandticket wird teurer")).toBe(false);
    expect(germany("العلاقات بين مصر ولألمانيا")).toBe(true);
    expect(germany("Germany's budget")).toBe(true);
    expect(germany("أمطار غزيرة في المغرب")).toBe(false);
  });
});
