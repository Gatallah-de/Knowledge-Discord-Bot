// src/core/graph.ts
//
// The entity graph is derived data:
//   item_entities: which entities each item mentions (written by enrichment)
//   nodes:         topics and entities
//   edges:         MENTIONS  topic → entity, weight = number of the topic's stories mentioning it
//                  CO_OCCURS entity → entity (src < dst), weight = number of stories mentioning both
// Weights are recomputed from item_entities for the stories published in the graph window,
// never added to, so rebuilding is idempotent.
import type { PoolClient } from "pg";
import { pool } from "../db/pg.js";
import { hashId } from "../util/hashing.js";
import { normalizeTopic } from "./topicMatch.js";
import type { Entity } from "./entities.js";
import { canonicalEntities, entityKey, loadAliases, resolveKey, type NamedEntity, type PublisherInfo } from "./entityNames.js";

export const RELATIONS = ["MENTIONS", "CO_OCCURS"] as const;
export type Relation = (typeof RELATIONS)[number];

/** Stories older than this don't count towards the graph. */
export const GRAPH_WINDOW_DAYS = 30;

/** Graph builds take this transaction-level lock: they touch shared CO_OCCURS rows. */
const GRAPH_LOCK = 4172026002;

export function topicNodeId(topic: string): string {
  return hashId(["topic", normalizeTopic(topic)]);
}

/**
 * An entity's node: one per name, compared case-insensitively and whatever its type, so
 * "Germany" (PLACE) and "germany" (TERM) are one node. Takes an entity, or a key from entityKey.
 */
export function entityNodeId(e: Entity | string): string {
  return hashId(["entity", typeof e === "string" ? e : entityKey(e.text)]);
}

/** Bump when the way items are linked to entity nodes changes: maintenance relinks them. */
export const ENTITY_LINK_VERSION = "link-v2"; // v2: GitHub repository names are not entities

async function inTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

const entityType = (type: string | undefined) => (String(type ?? "").trim() || "TERM").toUpperCase();

/**
 * Replace the set of entities an item mentions: under their canonical names (aliases merged,
 * case ignored), without the item's publisher and news outlets (src/core/entityNames.ts).
 */
export async function setItemEntities(itemId: string, entities: NamedEntity[], publisher: PublisherInfo | null = null): Promise<void> {
  const byId = new Map<string, { label: string; type: string }>();
  for (const e of await canonicalEntities(entities, publisher)) byId.set(entityNodeId(e.key), { label: e.label, type: entityType(e.type) });
  // Sorted ids: concurrent enrichments lock node rows in the same order.
  const ids = [...byId.keys()].sort();

  await inTransaction(async (c) => {
    if (ids.length) {
      // A node first seen in lower case ("germany", from the keyword extractor) takes the cased
      // label when one comes along ("Germany").
      await c.query(
        `INSERT INTO nodes (id, label, type)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[])
         ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label
         WHERE nodes.label = lower(nodes.label) AND EXCLUDED.label <> lower(EXCLUDED.label)`,
        [ids, ids.map((id) => byId.get(id)!.label), ids.map((id) => byId.get(id)!.type)],
      );
    }
    await c.query("DELETE FROM item_entities WHERE item_id = $1 AND NOT (entity_id = ANY($2))", [itemId, ids]);
    if (ids.length) {
      await c.query(
        `INSERT INTO item_entities (item_id, entity_id)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [itemId, ids],
      );
    }
    await c.query("UPDATE items SET entities_linked_with = $2 WHERE id = $1", [itemId, ENTITY_LINK_VERSION]);
  });
}

type LinkRow = PublisherInfo & { id: string; entities: NamedEntity[] | null };

/**
 * Link items again from their stored entities when they were linked by an older rule, or
 * under a name that has since become an alias (markForRelink). No Claude call. Returns how many.
 */
export async function relinkItems(limit = 500): Promise<number> {
  const { rows } = await pool.query<LinkRow>(
    `SELECT id, source, author, url, raw, entities FROM items
     WHERE analysis_source IS NOT NULL AND entities_linked_with IS DISTINCT FROM $1
     ORDER BY created_at DESC LIMIT $2`,
    [ENTITY_LINK_VERSION, limit],
  );
  for (const r of rows) {
    const entities = Array.isArray(r.entities) ? r.entities.filter((e) => e && typeof e.text === "string") : [];
    await setItemEntities(r.id, entities, r);
  }
  return rows.length;
}

/** Items linked to these names (keys) are linked again: the names have become aliases. */
export async function markForRelink(keys: string[]): Promise<number> {
  if (!keys.length) return 0;
  const r = await pool.query(
    `UPDATE items SET entities_linked_with = NULL
     WHERE id IN (SELECT item_id FROM item_entities WHERE entity_id = ANY($1))`,
    [keys.map((k) => entityNodeId(k))],
  );
  return r.rowCount ?? 0;
}

/** Entity nodes that no item mentions and no edge uses any more (after relinking). */
export async function deleteOrphanEntityNodes(): Promise<number> {
  const r = await pool.query(
    `DELETE FROM nodes n WHERE n.type <> 'TOPIC'
       AND NOT EXISTS (SELECT 1 FROM item_entities ie WHERE ie.entity_id = n.id)
       AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.src = n.id OR e.dst = n.id)`,
  );
  return r.rowCount ?? 0;
}

/** The entity nodes that stand for the topic itself: its name and other names, and their aliases. */
export async function topicEntityIds(topic: string): Promise<string[]> {
  const t = normalizeTopic(topic);
  const { rows } = await pool.query<{ aliases: string[] }>("SELECT aliases FROM topic_types WHERE topic = $1", [t]);
  const keys = [t, ...(rows[0]?.aliases ?? [])].map(entityKey).filter(Boolean);
  const aliases = await loadAliases(keys);
  return [...new Set(keys.flatMap((k) => [k, resolveKey(k, aliases)]))].map((k) => entityNodeId(k));
}

export type GraphBuildResult = { topic: string; stories: number; mentions: number; coOccurs: number; removed: number };

/**
 * Recompute a topic's MENTIONS edges, and the CO_OCCURS edges among the entities it
 * mentions (or mentioned until now), from the primary stories published in the last `days`.
 */
export async function buildTopicGraph(
  topicIn: string,
  { days = GRAPH_WINDOW_DAYS, now = new Date() }: { days?: number; now?: Date } = {},
): Promise<GraphBuildResult> {
  const topic = normalizeTopic(topicIn);
  const tid = topicNodeId(topic);
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();

  // The topic is the graph itself, never one of its nodes ("germany" isn't drawn in its own graph).
  const excluded = await topicEntityIds(topic);

  return inTransaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [GRAPH_LOCK]);
    await c.query(
      `INSERT INTO nodes (id, label, type, attrs) VALUES ($1, $2, 'TOPIC', '{"kind":"query"}')
       ON CONFLICT (id) DO NOTHING`,
      [tid, topic],
    );

    // The topic's stories in the window (minus those judged off-topic), and the entities they mention.
    await c.query(
      `CREATE TEMP TABLE g_mentions ON COMMIT DROP AS
       SELECT ie.entity_id, count(*)::float8 AS weight, max(i.published_at) AS last_seen
       FROM item_topics t
       JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL AND i.published_at >= $2
       JOIN item_entities ie ON ie.item_id = i.id
       WHERE t.topic = $1 AND t.relevant IS NOT FALSE AND NOT (ie.entity_id = ANY($3))
       GROUP BY ie.entity_id`,
      [topic, since, excluded],
    );
    const stories = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM item_topics t
       JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL AND i.published_at >= $2
       WHERE t.topic = $1 AND t.relevant IS NOT FALSE`,
      [topic, since],
    );

    // Entities whose pairs are recomputed: those mentioned now, and those the topic
    // mentioned before this build (so pairs of entities that dropped out are revisited).
    await c.query(
      `CREATE TEMP TABLE g_scope ON COMMIT DROP AS
       SELECT entity_id FROM g_mentions
       UNION
       SELECT dst FROM edges WHERE src = $1 AND relation = 'MENTIONS'`,
      [tid],
    );

    // Pairs within that scope, counted over every story in the window (any topic).
    await c.query(
      `CREATE TEMP TABLE g_pairs ON COMMIT DROP AS
       SELECT a.entity_id AS src, b.entity_id AS dst, count(*)::float8 AS weight, max(i.published_at) AS last_seen
       FROM item_entities a
       JOIN item_entities b ON b.item_id = a.item_id AND a.entity_id < b.entity_id
       JOIN items i ON i.id = a.item_id AND i.duplicate_of IS NULL AND i.published_at >= $1
       WHERE a.entity_id IN (SELECT entity_id FROM g_scope)
         AND b.entity_id IN (SELECT entity_id FROM g_scope)
       GROUP BY a.entity_id, b.entity_id`,
      [since],
    );

    const removed =
      (
        await c.query(
          `DELETE FROM edges e
           WHERE e.src = $1 AND e.relation = 'MENTIONS'
             AND NOT EXISTS (SELECT 1 FROM g_mentions m WHERE m.entity_id = e.dst)`,
          [tid],
        )
      ).rowCount ?? 0;
    const removedPairs =
      (
        await c.query(
          `DELETE FROM edges e
           WHERE e.relation = 'CO_OCCURS'
             AND e.src IN (SELECT entity_id FROM g_scope)
             AND e.dst IN (SELECT entity_id FROM g_scope)
             AND NOT EXISTS (SELECT 1 FROM g_pairs p WHERE p.src = e.src AND p.dst = e.dst)`,
        )
      ).rowCount ?? 0;

    const upsert = `ON CONFLICT (src, dst, relation) DO UPDATE
      SET weight = EXCLUDED.weight, last_seen = EXCLUDED.last_seen
      WHERE (edges.weight, edges.last_seen) IS DISTINCT FROM (EXCLUDED.weight, EXCLUDED.last_seen)`;
    await c.query(
      `INSERT INTO edges (src, dst, relation, weight, last_seen)
       SELECT $1, entity_id, 'MENTIONS', weight, last_seen FROM g_mentions ORDER BY entity_id ${upsert}`,
      [tid],
    );
    await c.query(
      `INSERT INTO edges (src, dst, relation, weight, last_seen)
       SELECT src, dst, 'CO_OCCURS', weight, last_seen FROM g_pairs ORDER BY src, dst ${upsert}`,
    );

    const counts = await c.query<{ m: number; p: number }>(
      "SELECT (SELECT count(*) FROM g_mentions)::int AS m, (SELECT count(*) FROM g_pairs)::int AS p",
    );
    return {
      topic,
      stories: stories.rows[0].n,
      mentions: counts.rows[0].m,
      coOccurs: counts.rows[0].p,
      removed: removed + removedPairs,
    };
  });
}

/** weight: how many of the topic's stories mention the entity. */
export type GNode = { id: string; label: string; weight: number; type?: string };
export type GEdge = { src: string; dst: string; weight: number };
export type Subgraph = { nodes: GNode[]; edges: GEdge[]; alsoMentioned: GNode[] };

/**
 * What gets drawn: the nodes with at least one edge among them, most-mentioned first; the
 * others (mentioned, but never alongside another drawn entity) are "also mentioned".
 */
export function connectedPart(nodes: GNode[], edges: GEdge[]): Subgraph {
  const ids = new Set(nodes.map((n) => n.id));
  const kept = edges.filter((e) => e.src !== e.dst && ids.has(e.src) && ids.has(e.dst));
  const linked = new Set(kept.flatMap((e) => [e.src, e.dst]));
  const order = (a: GNode, b: GNode) => b.weight - a.weight || a.label.localeCompare(b.label);
  return {
    nodes: nodes.filter((n) => linked.has(n.id)).sort(order),
    edges: kept,
    alsoMentioned: nodes.filter((n) => !linked.has(n.id)).sort(order),
  };
}

/**
 * A topic's neighbourhood for display: its most-mentioned entities seen within `sinceHours`
 * (never the topic itself) and the co-occurrences among them, split by connectedPart.
 */
export async function fetchTopicSubgraph(
  topic: string,
  { maxNodes = 50, sinceHours = 24, now = new Date() }: { maxNodes?: number; sinceHours?: number; now?: Date } = {},
): Promise<Subgraph> {
  const tid = topicNodeId(topic);
  const since = new Date(now.getTime() - sinceHours * 3_600_000).toISOString();
  const cap = Math.max(10, Math.min(200, maxNodes));
  const excluded = await topicEntityIds(topic);

  const { rows: nodeRows } = await pool.query<{ id: string; label: string; weight: number; type: string }>(
    `SELECT n.id, n.label, n.type, e.weight
     FROM edges e JOIN nodes n ON n.id = e.dst
     WHERE e.src = $1 AND e.relation = 'MENTIONS' AND e.last_seen >= $2 AND NOT (n.id = ANY($4))
     ORDER BY e.weight DESC, n.label
     LIMIT $3`,
    [tid, since, cap, excluded],
  );
  if (!nodeRows.length) return { nodes: [], edges: [], alsoMentioned: [] };

  const ids = nodeRows.map((r) => r.id);
  const { rows: edgeRows } = await pool.query<{ src: string; dst: string; weight: number }>(
    `SELECT src, dst, weight FROM edges
     WHERE relation = 'CO_OCCURS' AND src = ANY($1) AND dst = ANY($1) AND last_seen >= $2`,
    [ids, since],
  );
  return connectedPart(
    nodeRows.map((r) => ({ id: r.id, label: r.label, weight: Number(r.weight), type: r.type })),
    edgeRows.map((e) => ({ src: e.src, dst: e.dst, weight: Number(e.weight) })),
  );
}
