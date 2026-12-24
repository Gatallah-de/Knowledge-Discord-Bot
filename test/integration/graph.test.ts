// The derived entity graph: item_entities → MENTIONS / CO_OCCURS edges.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildTopicGraph, entityNodeId, fetchTopicSubgraph, setItemEntities, topicNodeId } from "../../src/core/graph.js";
import { attachTopic } from "../../src/db/items.js";

const TOPIC = "graphs";
const E = {
  rust: { text: "Rust", type: "TERM" },
  wasm: { text: "WebAssembly", type: "TERM" },
  tokio: { text: "Tokio", type: "TERM" },
};
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

async function story(id: string, published: string, entities: Array<{ text: string; type: string }>, topic = TOPIC) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, raw, published_at) VALUES ($1, 'x', $2, $1, '{}', $3)
     ON CONFLICT (id) DO UPDATE SET published_at = EXCLUDED.published_at`,
    [id, `https://graph.example/${id}`, published],
  );
  await attachTopic(id, topic);
  await setItemEntities(id, entities);
}

async function edges() {
  const { rows } = await pool.query<{ src: string; dst: string; relation: string; weight: number }>(
    `SELECT src, dst, relation, weight FROM edges
     WHERE src = $1 OR src = ANY($2) ORDER BY relation, src, dst`,
    [topicNodeId(TOPIC), Object.values(E).map(entityNodeId)],
  );
  return rows;
}

const weightOf = (rows: Awaited<ReturnType<typeof edges>>, rel: string, a: string, b: string) =>
  rows.find((r) => r.relation === rel && r.src === a && r.dst === b)?.weight;

beforeAll(async () => {
  await runMigrations(pool);
  await story("g1", daysAgo(1), [E.rust, E.wasm]);
  await story("g2", daysAgo(2), [E.rust, E.wasm, E.tokio]);
  await story("g3", daysAgo(3), [E.rust]);
  await story("g-old", daysAgo(45), [E.rust, E.tokio]); // outside the 30-day window
});

afterAll(async () => {
  await pool.query("DELETE FROM items WHERE id LIKE 'g%' AND source = 'x'");
  await closePool();
});

describe("buildTopicGraph", () => {
  it("weights MENTIONS and CO_OCCURS by the number of stories in the window", async () => {
    const r = await buildTopicGraph(TOPIC);
    expect(r).toMatchObject({ stories: 3, mentions: 3 });
    const rows = await edges();
    const t = topicNodeId(TOPIC);
    const [rust, wasm, tokio] = [E.rust, E.wasm, E.tokio].map(entityNodeId);
    expect(weightOf(rows, "MENTIONS", t, rust)).toBe(3);
    expect(weightOf(rows, "MENTIONS", t, wasm)).toBe(2);
    expect(weightOf(rows, "MENTIONS", t, tokio)).toBe(1); // g-old doesn't count
    const pair = (a: string, b: string) => weightOf(rows, "CO_OCCURS", a < b ? a : b, a < b ? b : a);
    expect(pair(rust, wasm)).toBe(2);
    expect(pair(rust, tokio)).toBe(1);
  });

  it("is idempotent: rebuilding doesn't change the weights", async () => {
    const before = await edges();
    await buildTopicGraph(TOPIC);
    await buildTopicGraph(TOPIC);
    expect(await edges()).toEqual(before);
  });

  it("drops entities and pairs no longer backed by a story", async () => {
    await setItemEntities("g2", [E.rust, E.wasm]); // g2 no longer mentions Tokio
    await buildTopicGraph(TOPIC);
    const rows = await edges();
    const tokio = entityNodeId(E.tokio);
    expect(rows.filter((r) => r.src === tokio || r.dst === tokio)).toEqual([]);
  });

  it("leaves out stories judged off-topic", async () => {
    await story("g5", daysAgo(1), [{ text: "Dallas Cowboys", type: "ORG" }, E.rust]);
    await buildTopicGraph(TOPIC);
    const cowboys = entityNodeId({ text: "Dallas Cowboys", type: "ORG" });
    expect(weightOf(await edges(), "MENTIONS", topicNodeId(TOPIC), cowboys)).toBe(1);
    await pool.query("UPDATE item_topics SET relevant = false WHERE item_id = 'g5'");
    await buildTopicGraph(TOPIC);
    const { rows } = await pool.query("SELECT 1 FROM edges WHERE src = $1 AND dst = $2", [topicNodeId(TOPIC), cowboys]);
    expect(rows).toHaveLength(0);
    await pool.query("DELETE FROM items WHERE id = 'g5'");
    await buildTopicGraph(TOPIC);
  });

  it("only counts primary stories, not duplicates", async () => {
    await story("g4", daysAgo(1), [E.rust]);
    await pool.query("UPDATE items SET duplicate_of = 'g1' WHERE id = 'g4'");
    await buildTopicGraph(TOPIC);
    expect(weightOf(await edges(), "MENTIONS", topicNodeId(TOPIC), entityNodeId(E.rust))).toBe(3);
  });
});

describe("concurrent builds", () => {
  it("of overlapping topics complete without deadlocks and agree with a serial build", async () => {
    await story("g5", daysAgo(1), [E.rust, E.wasm], "graphs-too");
    await Promise.all([TOPIC, "graphs-too", TOPIC, "graphs-too", TOPIC].map((t) => buildTopicGraph(t)));
    const parallel = await edges();
    await buildTopicGraph(TOPIC);
    expect(await edges()).toEqual(parallel);
  });
});

describe("fetchTopicSubgraph", () => {
  it("returns the most-mentioned entities and the co-occurrences among them, never the topic", async () => {
    const g = await fetchTopicSubgraph(TOPIC, { sinceHours: 7 * 24 });
    expect(g.nodes.map((n) => n.label)).toEqual(["Rust", "WebAssembly"]); // by stories mentioning them
    expect(g.nodes.map((n) => n.weight)).toEqual([3, 2]);
    expect(g.edges).toHaveLength(1); // Rust–WebAssembly
    expect(g.alsoMentioned).toEqual([]);
  });

  it("respects the time window", async () => {
    const g = await fetchTopicSubgraph(TOPIC, { sinceHours: 12 });
    expect(g).toEqual({ nodes: [], edges: [], alsoMentioned: [] });
  });
});
