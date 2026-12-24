// Item analysis with Claude, replaying recorded responses (test/fixtures/llm, made with
// scripts/recordLlm.ts). No network, no key.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { analyzeContent } from "../../src/llm/analyze.js";
import { storyKey, summarizeStory } from "../../src/llm/storySummary.js";
import { NEWS_STORY_ARTICLES, NEWS_STORY_TOPIC } from "../scenarios.js";
import { enrichItem } from "../../src/workers/enrichWorker.js";
import { evalInputs, isLowValue } from "../../src/eval/dataset.js";
import { entityNodeId } from "../../src/core/graph.js";
import { closeQueues, closeRedis, getQueue } from "../../src/queue/client.js";
import { JOBS } from "../../src/queue/jobs.js";
import { runMaintenance } from "../../src/workers/maintenanceWorker.js";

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
  await pool.query("DELETE FROM item_analyses; DELETE FROM llm_calls; DELETE FROM items");
});
afterAll(async () => {
  configureLlm({});
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("analyzeContent", () => {
  it("returns a summary, typed entities and technologies", async () => {
    const r = await analyzeContent(byId("w1").hash, byId("w1").input);
    expect(r.status).toBe("analyzed");
    if (r.status === "skipped") return;
    expect(r.analysis.summary.length).toBeGreaterThan(20);
    expect(r.analysis.entities).toContainEqual(expect.objectContaining({ text: "WebAssembly", type: "TECH" }));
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
    // Traefik is a TECH or a PROJECT, depending on the prompt version: either is linked
    const ids = links.rows.map((r) => r.entity_id);
    expect([entityNodeId({ text: "Traefik", type: "TECH" }), entityNodeId({ text: "Traefik", type: "PROJECT" })].some((id) => ids.includes(id))).toBe(true);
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

describe("topic relevance", () => {
  it("keeps on-topic items and hides look-alikes from the topic's digest", async () => {
    const { attachTopic, findTopItemsPaged } = await import("../../src/db/items.js");
    for (const id of ["r1", "r3"]) {
      await insert(id);
      await attachTopic(`eval-${id}`, "react");
      await enrichItem(`eval-${id}`);
    }
    const { rows } = await pool.query(
      "SELECT item_id, relevant, relevance FROM item_topics WHERE item_id IN ('eval-r1', 'eval-r3') ORDER BY item_id",
    );
    expect(rows.map((r) => [r.item_id, r.relevant])).toEqual([["eval-r1", true], ["eval-r3", false]]);
    expect(rows.every((r) => typeof r.relevance === "number")).toBe(true);
    const { items } = await findTopItemsPaged("react", 10, 0, undefined, "7d");
    expect(items.map((i) => i.id)).toEqual(["eval-r1"]);
  });

  it("judges topics that aren't software from Claude's entities", async () => {
    const { attachTopic } = await import("../../src/db/items.js");
    for (const id of ["g2", "g7"]) {
      await insert(id); // a cloud region in Germany; a town called New Germany
      await attachTopic(`eval-${id}`, "germany");
      await enrichItem(`eval-${id}`);
    }
    const { rows } = await pool.query("SELECT item_id, relevant FROM item_topics WHERE topic = 'germany' ORDER BY item_id");
    expect(rows.map((r) => [r.item_id, r.relevant])).toEqual([["eval-g2", true], ["eval-g7", false]]);
  });

  it("counts places inside a region topic, and leaves out look-alike places", async () => {
    const { attachTopic } = await import("../../src/db/items.js");
    await pool.query("DELETE FROM region_topics; DELETE FROM place_checks");
    for (const id of ["g5", "g7", "g8"]) {
      await insert(id); // Berlin's rent cap; New Germany, Minnesota; German shepherds in Texas
      await attachTopic(`eval-${id}`, "germany");
      await enrichItem(`eval-${id}`);
    }
    const { rows } = await pool.query("SELECT item_id, relevant FROM item_topics WHERE topic = 'germany' ORDER BY item_id");
    expect(rows.map((r) => [r.item_id, r.relevant])).toEqual([["eval-g5", true], ["eval-g7", false], ["eval-g8", false]]);
    const checks = await pool.query("SELECT place, inside FROM place_checks WHERE region = 'germany' ORDER BY place");
    expect(checks.rows).toEqual([
      { place: "austin", inside: false },
      { place: "berlin", inside: true },
      { place: "houston", inside: false },
      { place: "minnesota", inside: false },
      { place: "new germany", inside: false },
      { place: "texas", inside: false },
    ]);
  });

  it("asks once whether a topic is a region, then never again for that topic", async () => {
    const { placeInside } = await import("../../src/llm/places.js");
    await pool.query("DELETE FROM region_topics; DELETE FROM place_checks");
    expect(await placeInside("rust", "Ohio")).toBe(false);
    const before = replay.calls.length;
    expect(await placeInside("rust", "Berlin")).toBe(false); // known now: rust is not a region
    expect(await placeInside("Rust", "Saxony-Anhalt")).toBe(false);
    expect(replay.calls.length).toBe(before);
    configureLlm({ apiKey: "" });
    expect(await placeInside("germany", "Berlin")).toBeNull(); // no key and not cached: unknown
  });

  it("re-judges items judged by an older rule, once", async () => {
    const { attachTopic } = await import("../../src/db/items.js");
    await insert("g2");
    await attachTopic("eval-g2", "germany");
    await enrichItem("eval-g2");
    // as the previous rule left it: technologies only, so news about a country was off-topic
    await pool.query("UPDATE item_topics SET relevant = false, judged_with = NULL WHERE item_id = 'eval-g2'");
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ rejudged: 1 });
    const { rows } = await pool.query("SELECT relevant FROM item_topics WHERE item_id = 'eval-g2'");
    expect(rows[0].relevant).toBe(true);
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ rejudged: 0 });
  });

  it("stores an embedding for every enriched item", async () => {
    await insert("u3");
    await enrichItem("eval-u3");
    const { rows } = await pool.query("SELECT vector_dims(embedding) AS d FROM items WHERE id = 'eval-u3'");
    expect(rows[0].d).toBe(384);
  });
});

describe("backfill", () => {
  it("re-enriches items enriched before analysis existed, once", async () => {
    await insert("u7");
    await pool.query("UPDATE items SET enriched_hash = content_hash WHERE id = 'eval-u7'"); // as left by M2
    await getQueue(JOBS.ENRICH).obliterate({ force: true });
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ backfilled: 1 });
    expect(await getQueue(JOBS.ENRICH).getJobCountByTypes("waiting", "prioritized", "delayed")).toBe(1);
    expect(await enrichItem("eval-u7")).toMatchObject({ analysis: "llm" });
    expect(await enrichItem("eval-u7")).toMatchObject({ skipped: "unchanged" });
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ backfilled: 0 });
  });
});

describe("story summaries", () => {
  it("summarize a news story neutrally, without a developer angle or a comment on relevance", async () => {
    await pool.query("DELETE FROM story_summaries");
    const summary = await summarizeStory(NEWS_STORY_TOPIC, NEWS_STORY_ARTICLES, "news");
    expect(summary).toMatch(/border/i);
    expect(summary).not.toMatch(/developer|software|technolog|relevan|interest/i);
  });

  it("are cached per topic type: the same articles under another type are a new summary", () => {
    const a = NEWS_STORY_ARTICLES;
    expect(storyKey(a, "news")).not.toBe(storyKey(a, "tech"));
    expect(storyKey(a, "news")).toBe(storyKey([...a].reverse(), "news"));
  });
});

describe("analysis summaries", () => {
  it("never comment on whether an item is about technology", async () => {
    const items = evalInputs(JSON.parse(readFileSync("test/fixtures/eval/items.json", "utf8"))).filter((it) => !isLowValue(it));
    for (const it of items) {
      const r = await analyzeContent(it.hash, it.input);
      if (r.status === "skipped") throw new Error(`${it.id}: ${r.reason}`);
      expect(r.analysis.summary, it.id).not.toMatch(/technology content|not (a )?(software|tech)|limited interest|developers? (might|may|would) care/i);
    }
  });
});

describe("low-value items", () => {
  async function insertWithPublisher(id: string) {
    const { input, hash, item } = byId(id);
    await pool.query(
      `INSERT INTO items (id, source, url, title, author, summary, raw, content_hash, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, now())`,
      [`eval-${id}`, input.source, input.url, input.title, item.publisher ?? null, input.summary, hash],
    );
  }

  it("are not analyzed, and are off-topic: a sportsbook's odds listing and a market-report press release", async () => {
    const { attachTopic, findTopItemsPaged } = await import("../../src/db/items.js");
    for (const [id, topic] of [["b1", "germany"], ["b2", "kubernetes"]] as const) {
      await insertWithPublisher(id);
      await attachTopic(`eval-${id}`, topic);
      expect(await enrichItem(`eval-${id}`)).toMatchObject({ analysis: "filtered", entities: 0 });
      const { rows } = await pool.query(
        "SELECT i.analysis_source, i.ai_summary, i.embedding IS NOT NULL AS embedded, t.relevant FROM items i JOIN item_topics t ON t.item_id = i.id WHERE i.id = $1",
        [`eval-${id}`],
      );
      expect(rows[0]).toMatchObject({ analysis_source: "filtered", ai_summary: null, embedded: true, relevant: false });
      const { items } = await findTopItemsPaged(topic, 10, 0, undefined, "7d");
      expect(items.map((i) => i.id)).not.toContain(`eval-${id}`);
    }
    expect(replay.calls).toHaveLength(0);
    // Complete as far as backfill is concerned: not enriched again.
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ backfilled: 0 });
  });

  it("stored before the filter, are judged off-topic when re-judged, without a new analysis", async () => {
    const { attachTopic } = await import("../../src/db/items.js");
    await insertWithPublisher("b1");
    await attachTopic("eval-b1", "germany");
    // as Claude left it before the filter: analyzed, naming Germany, so on-topic
    await pool.query(
      `UPDATE items SET analysis_source = 'llm', enriched_hash = content_hash,
         entities = '[{"text":"Germany","type":"PLACE"},{"text":"Spain","type":"PLACE"}]'::jsonb WHERE id = 'eval-b1'`,
    );
    await pool.query("UPDATE item_topics SET relevant = true, judged_with = 'relevance-v4' WHERE item_id = 'eval-b1'");
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ rejudged: 1 });
    const { rows } = await pool.query("SELECT relevant FROM item_topics WHERE item_id = 'eval-b1'");
    expect(rows[0].relevant).toBe(false);
    expect(replay.calls).toHaveLength(0);
  });
});
