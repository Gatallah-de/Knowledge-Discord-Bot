// One graph node per entity: case and aliases merged, publishers and news outlets left out,
// the topic never a node of its own graph, and items relinked when a name becomes an alias.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import {
  ENTITY_LINK_VERSION,
  buildTopicGraph,
  deleteOrphanEntityNodes,
  entityNodeId,
  fetchTopicSubgraph,
  markForRelink,
  relinkItems,
  setItemEntities,
  topicNodeId,
} from "../../src/core/graph.js";
import { entityKey, learnAliases, pruneAliases } from "../../src/core/entityNames.js";
import { attachTopic } from "../../src/db/items.js";

const TOPIC = "ruritania";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
type E = { text: string; type: string; aliases?: string[] };

async function item(id: string, entities: E[], p: { source?: string; author?: string | null; raw?: object; url?: string } = {}) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, author, raw, published_at, entities, analysis_source)
     VALUES ($1, $2, $3, $1, $4, $5, $6, $7, 'llm')`,
    [id, p.source ?? "rss", p.url ?? `https://names.example/${id}`, p.author ?? null, JSON.stringify(p.raw ?? {}), hoursAgo(2), JSON.stringify(entities)],
  );
  await attachTopic(id, TOPIC);
  await setItemEntities(id, entities, { source: p.source ?? "rss", author: p.author ?? null, url: p.url ?? `https://names.example/${id}`, raw: p.raw ?? {} });
}

const linked = async (id: string) =>
  (await pool.query<{ entity_id: string }>("SELECT entity_id FROM item_entities WHERE item_id = $1 ORDER BY 1", [id])).rows.map((r) => r.entity_id);
const labelOf = async (key: string) => (await pool.query<{ label: string }>("SELECT label FROM nodes WHERE id = $1", [entityNodeId(key)])).rows[0]?.label;

beforeAll(async () => {
  await runMigrations(pool);
  await pool.query(
    `INSERT INTO topic_types (topic, type, aliases, decided_by) VALUES ($1, 'news', '{"Ruritanian Kingdom"}', 'user')
     ON CONFLICT (topic) DO UPDATE SET aliases = EXCLUDED.aliases`,
    [TOPIC],
  );
});

afterAll(async () => {
  await pool.query("DELETE FROM items WHERE id LIKE 'nm-%'");
  await pool.query("DELETE FROM entity_aliases WHERE source = 'claude'");
  await closePool();
});

describe("entity names", () => {
  it("merges names case-insensitively, whatever their type", async () => {
    await item("nm-case", [{ text: "zenda", type: "TERM" }, { text: "Zenda", type: "PLACE" }]);
    expect(await linked("nm-case")).toEqual([entityNodeId("zenda")]);
    expect(await labelOf("zenda")).toBe("Zenda"); // the cased label wins over the lower-case one
  });

  it("merges a seeded alias into its full name", async () => {
    await item("nm-afd", [{ text: "AfD", type: "ORG" }, { text: "Alternative for Germany", type: "ORG" }, { text: "Strelsau", type: "PLACE" }]);
    expect(await linked("nm-afd")).toEqual([entityNodeId("alternative for germany"), entityNodeId("strelsau")].sort());
    expect(await labelOf("alternative for germany")).toBe("Alternative for Germany");
  });

  it("leaves out the item's publisher, under any of its names, and news outlets", async () => {
    await item(
      "nm-pub",
      [{ text: "DW", type: "ORG" }, { text: "Reuters", type: "ORG" }, { text: "Anadolu Ajansı", type: "ORG" }, { text: "Strelsau", type: "PLACE" }],
      { raw: { feed: "Deutsche Welle" }, author: "Deutsche Welle", url: "https://www.dw.com/en/x" },
    );
    expect(await linked("nm-pub")).toEqual([entityNodeId("strelsau")]);
    await item("nm-site", [{ text: "11Alive.com", type: "ORG" }, { text: "Zenda", type: "PLACE" }], { source: "gnews", author: "11Alive.com" });
    expect(await linked("nm-site")).toEqual([entityNodeId("zenda")]);
  });
});

describe("the topic's graph", () => {
  it("never has the topic, or one of its other names, as a node", async () => {
    await item("nm-t1", [{ text: "Ruritania", type: "PLACE" }, { text: "Strelsau", type: "PLACE" }, { text: "Rudolf Rassendyll", type: "PERSON" }]);
    await item("nm-t2", [{ text: "ruritanian kingdom", type: "TERM" }, { text: "Rudolf Rassendyll", type: "PERSON" }, { text: "Black Michael", type: "PERSON" }]);
    await buildTopicGraph(TOPIC);
    const g = await fetchTopicSubgraph(TOPIC, { sinceHours: 24 });
    const labels = [...g.nodes, ...g.alsoMentioned].map((n) => n.label);
    expect(labels).not.toContain("Ruritania");
    expect(labels.map(entityKey)).not.toContain("ruritanian kingdom");
    const { rows } = await pool.query("SELECT 1 FROM edges WHERE src = $1 AND dst = $2", [topicNodeId(TOPIC), entityNodeId("ruritania")]);
    expect(rows).toEqual([]);
  });

  it("draws only entities linked to another one, and lists the rest", async () => {
    await item("nm-lone", [{ text: "Hentzau Castle", type: "PLACE" }]);
    await buildTopicGraph(TOPIC);
    const g = await fetchTopicSubgraph(TOPIC, { sinceHours: 24 });
    expect(g.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(["Rudolf Rassendyll", "Strelsau", "Black Michael"]));
    expect(g.alsoMentioned.map((n) => n.label)).toContain("Hentzau Castle");
    const drawn = new Set(g.nodes.map((n) => n.id));
    for (const n of drawn) expect(g.edges.some((e) => e.src === n || e.dst === n)).toBe(true);
  });
});

describe("aliases Claude names", () => {
  it("are stored, and items linked under the alias are linked again to the full name", async () => {
    await item("nm-early", [{ text: "RPP", type: "ORG" }, { text: "Strelsau", type: "PLACE" }]);
    expect(await linked("nm-early")).toContain(entityNodeId("rpp"));
    const learned = await learnAliases([{ text: "Ruritanian People's Party", type: "ORG", aliases: ["RPP"] }]);
    expect(learned).toEqual(["rpp"]);
    expect(await markForRelink(learned)).toBeGreaterThanOrEqual(1);
    expect(await relinkItems()).toBeGreaterThanOrEqual(1);
    expect(await linked("nm-early")).toContain(entityNodeId("ruritanian people's party"));
    expect(await linked("nm-early")).not.toContain(entityNodeId("rpp"));
    const { rows } = await pool.query("SELECT entities_linked_with FROM items WHERE id = 'nm-early'");
    expect(rows[0].entities_linked_with).toBe(ENTITY_LINK_VERSION);
  });

  it("never override a known alias or turn a merged-into name into an alias", async () => {
    expect(await learnAliases([{ text: "Something Else", type: "ORG", aliases: ["AfD"] }])).toEqual([]); // seeded
    expect(await learnAliases([{ text: "RPP Youth", type: "ORG", aliases: ["Ruritanian People's Party"] }])).toEqual([]);
    expect(await learnAliases([{ text: "Strelsau Post", type: "ORG", aliases: ["Reuters"] }])).toEqual([]); // outlet vs not
  });

  it("leave nothing behind: nodes no item or edge uses are deleted", async () => {
    await buildTopicGraph(TOPIC);
    await deleteOrphanEntityNodes();
    const { rows } = await pool.query("SELECT 1 FROM nodes WHERE id = $1", [entityNodeId("rpp")]);
    expect(rows).toEqual([]);
  });
});

describe("the alias rule", () => {
  it("refuses common words and short lower-case names from Claude", async () => {
    expect(await learnAliases([{ text: "Next.js", type: "TECH", aliases: ["Next"] }, { text: "Washington, DC", type: "PLACE", aliases: ["dc"] }])).toEqual([]);
  });

  it("removes stored aliases it rejects, and the items merged under them are linked apart again", async () => {
    await pool.query(
      `INSERT INTO entity_aliases (alias_key, canonical_key, canonical_label, source, alias_text)
       VALUES ('memo', 'react.memo', 'React.memo', 'claude', 'memo'), ('nrw', 'north rhine-westphalia', 'North Rhine-Westphalia', 'claude', 'NRW')
       ON CONFLICT (alias_key) DO NOTHING`,
    );
    await item("nm-memo", [{ text: "memo", type: "TECH" }, { text: "Strelsau", type: "PLACE" }]);
    expect(await linked("nm-memo")).toContain(entityNodeId("react.memo"));
    const pruned = await pruneAliases();
    expect(pruned.removed).toContain("memo");
    expect(pruned.removed).not.toContain("nrw");
    await markForRelink(pruned.canonicalKeys);
    await relinkItems();
    expect(await linked("nm-memo")).toContain(entityNodeId("memo"));
    expect(await linked("nm-memo")).not.toContain(entityNodeId("react.memo"));
  });
});

describe("GitHub repository names", () => {
  it("are not entities; hyphenated names of other types are", async () => {
    await item(
      "nm-repo",
      [{ text: "cloudflare/artifacts-sdk", type: "PROJECT" }, { text: "germany-info", type: "PROJECT" }, { text: "Saxony-Anhalt", type: "PLACE" }],
      { source: "github", url: "https://github.com/someone/germany-info" },
    );
    expect(await linked("nm-repo")).toEqual([entityNodeId("saxony-anhalt")]);
  });
});
