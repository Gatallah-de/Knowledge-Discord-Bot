// The evaluation on the labelled set, replaying recorded Claude responses. Guards against
// regressions in the prompt, the relevance rule or the recordings. Embedding scores need the
// real model and are reported by `npm run eval` (docs/EVAL.md), not here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { runEval } from "../../src/eval/run.js";
import { runPairEval, type PairFile } from "../../src/eval/pairs.js";
import { readFileSync } from "node:fs";

let result: Awaited<ReturnType<typeof runEval>>;

beforeAll(async () => {
  await runMigrations(pool);
  await pool.query("DELETE FROM item_analyses");
  configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm") });
  result = await runEval({ embeddings: false });
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("evaluation set", () => {
  it("covers 61 labelled items", () => {
    expect(result.items).toBe(61);
  });

  it("filters exactly the two low-value pages before analysis, none of the real items", () => {
    expect(result.filtered).toEqual(["b1", "b2"]);
    expect(result.mistakes.llmRelevance).not.toContain("b1");
    expect(result.mistakes.llmRelevance).not.toContain("b2");
  });

  it("classifies each topic's type", () => {
    expect(result.types).toEqual({
      react: "tech",
      rust: "tech",
      kubernetes: "tech",
      postgresql: "tech",
      python: "tech",
      webassembly: "tech",
      germany: "news",
      zelda: "gaming",
      jwst: "science",
    });
  });

  it("Claude extracts entities far better than the heuristic", () => {
    expect(result.entities.llm.f1).toBeGreaterThanOrEqual(0.8);
    expect(result.entities.llm.f1).toBeGreaterThan(result.entities.heuristic.f1 + 0.4);
  });

  it("Claude's analysis judges relevance better than keyword matching", () => {
    expect(result.relevance.llm.accuracy).toBeGreaterThanOrEqual(0.9);
    expect(result.relevance.llm.precision).toBe(1);
    expect(result.relevance.llm.accuracy).toBeGreaterThan(result.relevance.keyword.accuracy + 0.2);
  });
});

describe("story pairs", () => {
  it("groups each labelled pair right: different events of one kind stay apart", async () => {
    await pool.query("DELETE FROM story_pair_checks");
    const file = JSON.parse(readFileSync("test/fixtures/eval/story-pairs.json", "utf8")) as PairFile;
    const r = await runPairEval(file);
    expect(r.results.find((p) => p.id === "p1")).toMatchObject({ same: false, grouped: false });
    expect(r.correct).toBe(r.pairs);
    // The roster pair and the two reworded React pairs need Claude's answer; the copies don't.
    expect(r.results.filter((p) => p.asked).map((p) => p.id)).toEqual(["p1", "p3", "p4"]);
  });
});
