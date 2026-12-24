// The demo site, built from stored items without fetching: index.html and the images it uses.
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildTopicGraph, setItemEntities } from "../../src/core/graph.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { buildSite } from "../../src/site/build.js";
import { closeQueues, closeRedis } from "../../src/queue/client.js";

const TOPIC = "sitedemo";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const ent = (text: string, type = "ORG") => ({ text, type });
const ITEMS = [
  { id: "site-1", title: "Alpha Corp opens a plant in Delta City", entities: [ent("Alpha Corp"), ent("Delta City", "PLACE"), ent("Beta Labs")] },
  { id: "site-2", title: "Beta Labs and Alpha Corp sign a deal", entities: [ent("Alpha Corp"), ent("Beta Labs"), ent("Delta City", "PLACE")] },
  { id: "site-3", title: "Delta City <votes> on the plant", entities: [ent("Delta City", "PLACE"), ent("Alpha Corp"), ent("Beta Labs")] },
];

let out: string;
beforeAll(async () => {
  await runMigrations(pool);
  configureLlm({});
  for (const [k, s] of ITEMS.entries()) {
    await pool.query(
      `INSERT INTO items (id, source, url, title, raw, published_at, score, ai_summary, entities, analysis_source)
       VALUES ($1, 'rss', $2, $3, '{}', $4, $5, $6, $7, 'llm')`,
      [s.id, `https://site.example/${s.id}`, s.title, hoursAgo(2 + k * 3), 10 - k, `Summary of ${s.id}.`, JSON.stringify(s.entities)],
    );
    await attachTopic(s.id, TOPIC);
    await pool.query("UPDATE item_topics SET relevant = true, judged_with = 'test' WHERE item_id = $1", [s.id]);
    await setItemEntities(s.id, s.entities);
  }
  await buildTopicGraph(TOPIC);
  out = mkdtempSync(join(tmpdir(), "kb-site-"));
});

afterAll(async () => {
  await pool.query("DELETE FROM items WHERE id LIKE 'site-%'");
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("buildSite", () => {
  it("writes the page and the images it links, and nothing else", async () => {
    const d = await buildSite([TOPIC], out, { fetch: false });
    expect(d.topics[0].stories.length).toBeGreaterThan(0);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain(`<section id="${TOPIC}" class="topic">`);
    expect(html).toContain("Delta City &lt;votes&gt; on the plant");
    expect(html).toContain('href="https://site.example/site-1"');
    for (const img of html.match(/img\/[\w-]+\.png/g) ?? []) expect(existsSync(join(out, img))).toBe(true);
    expect(d.topics[0].chart).toBe(`img/${TOPIC}-chart.png`);
    expect(d.topics[0].network).toBe(`img/${TOPIC}-network.png`);
    expect(readdirSync(out).sort()).toEqual([".nojekyll", "img", "index.html"]);
    expect(readdirSync(join(out, "img")).sort()).toEqual([`${TOPIC}-chart.png`, `${TOPIC}-network.png`]);
  });
});
