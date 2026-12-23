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

export const RELATIONS = ["MENTIONS", "CO_OCCURS"] as const;
export type Relation = (typeof RELATIONS)[number];

/** Stories older than this don't count towards the graph. */
export const GRAPH_WINDOW_DAYS = 30;

/** Graph builds take this transaction-level lock: they touch shared CO_OCCURS rows. */
const GRAPH_LOCK = 4172026002;

export function topicNodeId(topic: string): string {
  return hashId(["topic", normalizeTopic(topic)]);
}

export function entityNodeId(e: Entity): string {
  return hashId(["entity", entityType(e).toLowerCase(), e.text.trim().toLowerCase()]);
}

function entityType(e: Entity): string {
  return (String(e.type ?? "").trim() || "TERM").toUpperCase();
}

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

/** Replace the set of entities an item mentions. */
export async function setItemEntities(itemId: string, entities: Entity[]): Promise<void> {
  const byId = new Map<string, Entity>();
  for (const e of entities) if (e.text.trim()) byId.set(entityNodeId(e), e);
  // Sorted ids: concurrent enrichments lock node rows in the same order.
  const ids = [...byId.keys()].sort();

  await inTransaction(async (c) => {
    if (ids.length) {
      await c.query(
        `INSERT INTO nodes (id, label, type)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[])
         ON CONFLICT (id) DO NOTHING`,
        [ids, ids.map((id) => byId.get(id)!.text.trim()), ids.map((id) => entityType(byId.get(id)!))],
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
  });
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
       WHERE t.topic = $1 AND t.relevant IS NOT FALSE
       GROUP BY ie.entity_id`,
      [topic, since],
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

export type GNode = { id: string; label: string; weight: number };
export type GEdge = { src: string; dst: string; weight: number };

/**
 * A topic's neighbourhood for display: the topic, its most-mentioned entities seen within
 * `sinceHours`, and the edges among them.
 */
export async function fetchTopicSubgraph(
  topic: string,
  { maxNodes = 50, sinceHours = 24, now = new Date() }: { maxNodes?: number; sinceHours?: number; now?: Date } = {},
): Promise<{ nodes: GNode[]; edges: GEdge[] }> {
  const tid = topicNodeId(topic);
  const since = new Date(now.getTime() - sinceHours * 3_600_000).toISOString();
  const cap = Math.max(10, Math.min(200, maxNodes));

  const { rows: nodeRows } = await pool.query<{ id: string; label: string; weight: number }>(
    `(SELECT n.id, n.label, 0::float8 AS weight FROM nodes n WHERE n.id = $1)
     UNION ALL
     (SELECT n.id, n.label, e.weight
      FROM edges e JOIN nodes n ON n.id = e.dst
      WHERE e.src = $1 AND e.relation = 'MENTIONS' AND e.last_seen >= $2
      ORDER BY e.weight DESC, n.label
      LIMIT $3)`,
    [tid, since, cap - 1],
  );
  if (nodeRows.length <= 1) return { nodes: [], edges: [] };

  const ids = nodeRows.map((r) => r.id);
  const { rows: edgeRows } = await pool.query<{ src: string; dst: string; weight: number }>(
    `SELECT src, dst, weight FROM edges
     WHERE src = ANY($1) AND dst = ANY($1) AND last_seen >= $2
       AND (relation = 'CO_OCCURS' OR (relation = 'MENTIONS' AND src = $3))`,
    [ids, since, tid],
  );

  const degree = new Map<string, number>();
  for (const e of edgeRows) {
    degree.set(e.src, (degree.get(e.src) ?? 0) + 1);
    degree.set(e.dst, (degree.get(e.dst) ?? 0) + 1);
  }
  return {
    nodes: nodeRows.map((r) => ({ id: r.id, label: r.label, weight: degree.get(r.id) ?? 0 })),
    edges: edgeRows.map((e) => ({ src: e.src, dst: e.dst, weight: Number(e.weight) })),
  };
}
