// Item analysis with Claude, replaying recorded responses (test/fixtures/llm, made with
// scripts/recordLlm.ts). No network, no key.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { analyzeContent } from "../../src/llm/analyze.js";
import { enrichItem } from "../../src/workers/enrichWorker.js";
import { evalInputs } from "../../src/eval/dataset.js";
import { entityNodeId } from "../../src/core/graph.js";

const items = evalInputs(JSON.parse(readFileSync("test/fixtures/eval/items.json", "utf8")));
const byId = (id: string) => items.find((i) => i.id === id)!;
let replay: ReturnType<typeof replayFetch>;

async function insert(id: string) {
  const { input, hash } = byId(id);
  await pool.query(
    `INSERT INTO items (id, source, url, title, summary, raw, content_hash, published_at)
     VALUES ($1, $2, $3, $4, $5, '{}', $6, now())`,
    [`eval-${id}`, input.source, input.url, input.title, input.summary, hash],
  );
}

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  replay = replayFetch("test/fixtures/llm");
  configureLlm({ apiKey: "replay-only", fetch: replay });
  await pool.query("DELETE FROM item_analyses; DELETE FROM llm_calls; DELETE FROM items WHERE id LIKE 'eval-%'");
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("analyzeContent", () => {
  it("returns a summary, typed entities and technologies", async () => {
    const r = await analyzeContent(byId("w1").hash, byId("w1").input);
    expect(r.status).toBe("analyzed");
    if (r.status === "skipped") return;
    expect(r.analysis.summary.length).toBeGreaterThan(20);
    expect(r.analysis.entities).toContainEqual({ text: "WebAssembly", type: "TECH" });
    expect(r.analysis.technologies).toContain("webassembly");
  });

  it("tells look-alike words apart from technologies", async () => {
    const r = await analyzeContent(byId("r3").hash, byId("r3").input); // "Stock markets react to ..."
    expect(r.status !== "skipped" && r.analysis.technologies).toEqual([]);
  });

  it("never sends the same content twice", async () => {
    await analyzeContent(byId("u4").hash, byId("u4").input);
    const again = await analyzeContent(byId("u4").hash, byId("u4").input);
    expect(again.status).toBe("cached");
    expect(replay.calls).toHaveLength(1);
    const { rows } = await pool.query("SELECT count(*)::int AS n, sum(cost_usd)::float AS usd FROM llm_calls");
    expect(rows[0].n).toBe(1);
    expect(rows[0].usd).toBeGreaterThan(0);
  });
});

describe("enrichment", () => {
  it("stores Claude's summary, entities and technologies on the item", async () => {
    await insert("k4");
    expect(await enrichItem("eval-k4")).toMatchObject({ analysis: "llm" });
    const { rows } = await pool.query("SELECT ai_summary, technologies, analysis_source FROM items WHERE id = 'eval-k4'");
    expect(rows[0]).toMatchObject({ analysis_source: "llm" });
    expect(rows[0].technologies).toContain("kubernetes");
    const links = await pool.query("SELECT entity_id FROM item_entities WHERE item_id = 'eval-k4'");
    expect(links.rows.map((r) => r.entity_id)).toContain(entityNodeId({ text: "Traefik", type: "TECH" }));
  });

  it("falls back to the heuristic extractor when the monthly budget is used up", async () => {
    configureLlm({ apiKey: "replay-only", fetch: replay, capUsd: 0 });
    await insert("p2");
    expect(await enrichItem("eval-p2")).toMatchObject({ analysis: "heuristic" });
    expect(replay.calls).toHaveLength(0);
  });

  it("falls back to the heuristic extractor without a key", async () => {
    configureLlm({ apiKey: "" });
    await insert("y1");
    expect(await enrichItem("eval-y1")).toMatchObject({ analysis: "heuristic" });
  });
});
