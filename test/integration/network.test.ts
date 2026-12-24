// /graph format:network and format:text: clusters, their names (recorded Claude responses,
// cached by members), the strongest story per link, and the rendered replies.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildTopicGraph, entityNodeId, setItemEntities } from "../../src/core/graph.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { nameClusters } from "../../src/llm/clusterNames.js";
import { topicNetwork } from "../../src/core/network.js";
import { graphText, networkReply } from "../../src/bot/commands/graph.js";
import { CLUSTER_INPUTS, CLUSTER_TOPIC } from "../scenarios.js";

const TOPIC = "netdemo";
const NOW = new Date();
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const ent = (text: string, type = "ORG") => ({ text, type });
// Two groups: Alpha, Beta and Gamma; Delta, Epsilon and Zeta. One story joins Gamma and Delta.
const STORIES: Array<{ id: string; score: number; entities: Array<{ text: string; type: string }> }> = [
  { id: "net-1", score: 9, entities: [ent("Alpha Corp"), ent("Beta Labs"), ent("Gamma Person", "PERSON")] },
  { id: "net-2", score: 2, entities: [ent("Alpha Corp"), ent("Beta Labs"), ent("Gamma Person", "PERSON")] },
  { id: "net-3", score: 5, entities: [ent("Delta City", "PLACE"), ent("Epsilon Port", "PLACE"), ent("Zeta Rail")] },
  { id: "net-4", score: 1, entities: [ent("Delta City", "PLACE"), ent("Epsilon Port", "PLACE"), ent("Zeta Rail")] },
  { id: "net-5", score: 1, entities: [ent("Gamma Person", "PERSON"), ent("Delta City", "PLACE")] },
];

beforeAll(async () => {
  await runMigrations(pool);
  configureLlm({}); // no key: names fall back, until a test replays recordings
  await pool.query("DELETE FROM cluster_names");
  for (const [k, s] of STORIES.entries()) {
    await pool.query(
      `INSERT INTO items (id, source, url, title, raw, published_at, score, entities, analysis_source)
       VALUES ($1, 'rss', $2, $3, '{}', $4, $5, $6, 'llm')`,
      [s.id, `https://net.example/${s.id}`, `Story ${s.id}`, hoursAgo(2 + k), s.score, JSON.stringify(s.entities)],
    );
    await attachTopic(s.id, TOPIC);
    await setItemEntities(s.id, s.entities);
  }
  await buildTopicGraph(TOPIC);
});

afterAll(async () => {
  configureLlm({});
  await pool.query("DELETE FROM items WHERE id LIKE 'net-%'");
  await closePool();
});

describe("topicNetwork", () => {
  it("finds both groups and each link's strongest story", async () => {
    const net = await topicNetwork(TOPIC, "7d", { now: NOW });
    expect(net.clusters).toHaveLength(2);
    expect(net.clusters.map((c) => c.members.length)).toEqual([3, 3]);
    const alpha = entityNodeId(ent("Alpha Corp"));
    const beta = entityNodeId(ent("Beta Labs"));
    const link = net.links.find((l) => [l.src, l.dst].sort().join() === [alpha, beta].sort().join());
    expect(link?.story?.id).toBe("net-1"); // the higher score of the two stories
    expect(net.links[0].weight).toBeGreaterThanOrEqual(net.links.at(-1)!.weight);
    // Without Claude, a cluster is called after its two most-mentioned entities.
    expect(net.naming.skipped).toBe("no_key");
    expect(net.clusters.every((c) => c.name.includes(" · "))).toBe(true);
  });

  it("renders the network image and the text form", async () => {
    const net = await topicNetwork(TOPIC, "7d", { now: NOW });
    const img = await networkReply(net);
    expect(img.files?.[0].attachment.subarray(1, 4).toString()).toBe("PNG");
    expect(img.content).toContain("Clusters: **");
    const text = graphText(net).toJSON();
    expect(text.description).toContain("**Strongest links**");
    expect(text.description).toContain("[Story net-1](https://net.example/net-1)");
  });
});

describe("nameClusters", () => {
  it("names clusters with Claude once, then reuses the names", async () => {
    configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm") });
    try {
      const first = await nameClusters(CLUSTER_TOPIC, CLUSTER_INPUTS);
      expect(first.written).toBe(2);
      const names = CLUSTER_INPUTS.map((c) => first.names.get(c.key)!);
      expect(names.every((n) => n.length > 3 && !n.includes(" · "))).toBe(true);
      const again = await nameClusters(CLUSTER_TOPIC, CLUSTER_INPUTS);
      expect(again.written).toBe(0);
      expect(CLUSTER_INPUTS.map((c) => again.names.get(c.key))).toEqual(names);
    } finally {
      configureLlm({});
    }
  });
});
