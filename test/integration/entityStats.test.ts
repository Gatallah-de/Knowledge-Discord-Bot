// Mentions per entity in a window and the window before it (the /graph chart, /trends, /entity).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { setItemEntities } from "../../src/core/graph.js";
import { entityCounts, topEntities } from "../../src/core/entityStats.js";
import { chartReply } from "../../src/bot/commands/graph.js";
import { risingEntities } from "../../src/core/trends.js";
import { attachTopic } from "../../src/db/items.js";

const TOPIC = "statsland";
const NOW = new Date();
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

async function story(id: string, days: number, entities: Array<{ text: string; type: string }>) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, raw, published_at, entities, analysis_source) VALUES ($1, 'rss', $2, $1, '{}', $3, $4, 'llm')`,
    [id, `https://stats.example/${id}`, daysAgo(days), JSON.stringify(entities)],
  );
  await attachTopic(id, TOPIC);
  await setItemEntities(id, entities);
}

beforeAll(async () => {
  await runMigrations(pool);
  const alpha = { text: "Alpha Corp", type: "ORG" };
  const beta = { text: "Beta Town", type: "PLACE" };
  const gamma = { text: "Gamma Ray", type: "PERSON" };
  const self = { text: "Statsland", type: "PLACE" };
  await story("st-1", 1, [alpha, beta, self]);
  await story("st-2", 2, [alpha, gamma]);
  await story("st-3", 3, [alpha]);
  await story("st-4", 9, [beta, gamma]); // previous 7 days
  await story("st-5", 10, [beta]);
  await story("st-6", 20, [alpha]); // older than both windows
  await story("st-off", 1, [gamma]);
  await pool.query("UPDATE item_topics SET relevant = false WHERE item_id = 'st-off'");
  await story("st-dup", 1, [alpha]);
  await pool.query("UPDATE items SET duplicate_of = 'st-1' WHERE id = 'st-dup'");
});

afterAll(async () => {
  await pool.query("DELETE FROM items WHERE id LIKE 'st-%'");
  await closePool();
});

describe("entityCounts", () => {
  it("counts stories per entity now and in the window before, without the topic, duplicates or off-topic stories", async () => {
    const rows = await entityCounts(TOPIC, "7d", { now: NOW });
    const by = Object.fromEntries(rows.map((r) => [r.label, [r.current, r.previous, r.category]]));
    expect(by).toEqual({
      "Alpha Corp": [3, 0, "organization"],
      "Beta Town": [1, 2, "place"],
      "Gamma Ray": [1, 1, "person"],
    });
    expect(rows[0].label).toBe("Alpha Corp");
  });

  it("topEntities leaves out entities not mentioned now", async () => {
    const rows = await topEntities(TOPIC, "24h", 10, { now: NOW });
    expect(rows.map((r) => r.label).sort()).toEqual(["Alpha Corp", "Beta Town"]);
  });
});

describe("/graph chart", () => {
  it("answers with a PNG of the top entities", async () => {
    const r = await chartReply(TOPIC, "7d");
    expect(r.content).toContain("Top 3 entities for **statsland** (7d)");
    expect(r.files?.[0].name).toBe("top-statsland.png");
  });

  it("says so when there is nothing yet", async () => {
    expect((await chartReply("nothing-here", "7d")).content).toMatch(/^No entities yet/);
  });
});

describe("risingEntities", () => {
  it("lists what rose, with stories per day over the window and its best story", async () => {
    await pool.query("UPDATE items SET score = 5 WHERE id = 'st-2'");
    const trends = await risingEntities(TOPIC, "7d", { now: NOW });
    expect(trends.map((t) => [t.entity.label, t.rise])).toEqual([["Alpha Corp", 3]]); // Beta fell, Gamma stayed
    const [alpha] = trends;
    expect(alpha.perDay).toHaveLength(7);
    expect(alpha.perDay.reduce((a, b) => a + b, 0)).toBe(3);
    expect(alpha.perDay.slice(4)).toEqual([1, 1, 1]); // 3, 2 and 1 days ago
    expect(alpha.story?.id).toBe("st-2"); // highest score
  });
});
