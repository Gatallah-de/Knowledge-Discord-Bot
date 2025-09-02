// src/core/graph.ts
import { pool } from "../db/pg.js";

/* ============================================================================
 * Relations (strict with friendly aliases)
 * ========================================================================== */
export const RELATIONS = ["MENTIONS", "CO_OCCURS", "REFERS_TO"] as const;
export type Relation = (typeof RELATIONS)[number];

const RELATION_ALIASES: Readonly<Record<string, Relation>> = Object.freeze({
  // exact
  mentions: "MENTIONS",
  "co_occurs": "CO_OCCURS",
  "refers_to": "REFERS_TO",
  // common variants
  cooccurs: "CO_OCCURS",
  "co-occurs": "CO_OCCURS",
  "refers-to": "REFERS_TO",
});

export function normalizeRelation(r: string): Relation {
  const raw = String(r ?? "").trim();
  const key = raw.toLowerCase();
  if (key in RELATION_ALIASES) return RELATION_ALIASES[key];
  const up = raw.toUpperCase().replace(/[\s-]+/g, "_");
  if ((RELATIONS as readonly string[]).includes(up)) return up as Relation;
  throw new Error(`Invalid relation "${r}". Allowed: ${RELATIONS.join(", ")}`);
}

function nonEmptyTrim(v: unknown, field: string): string {
  const s = String(v ?? "").trim();
  if (!s) throw new Error(`"${field}" must be a non-empty string`);
  return s;
}
function clampInt(n: unknown, min = 1, max = 1_000_000): number {
  const x = Math.floor(Number(n));
  if (!Number.isFinite(x)) return min;
  if (x < min) return min;
  if (x > max) return max;
  return x;
}

/* ============================================================================
 * Node upserts
 * Table: nodes(id PK, label, type, attrs jsonb, updated_at timestamptz default now())
 * ========================================================================== */
export async function upsertNode(
  id: string,
  label: string,
  type: string,
  attrs: Record<string, unknown> = {},
): Promise<void> {
  const nid = nonEmptyTrim(id, "id");
  const nlabel = nonEmptyTrim(label, "label");
  const ntype = nonEmptyTrim(type, "type");

  await pool.query(
    `INSERT INTO nodes (id, label, type, attrs)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (id)
     DO UPDATE SET
       label      = EXCLUDED.label,
       type       = EXCLUDED.type,
       attrs      = EXCLUDED.attrs,
       updated_at = now()`,
    [nid, nlabel, ntype, JSON.stringify(attrs ?? {})],
  );
}

/** Batch node upsert (single statement via UNNEST). No-op on empty input. */
export async function upsertNodesBatch(
  nodes: Array<{ id: string; label: string; type: string; attrs?: Record<string, unknown> }>,
): Promise<void> {
  if (!nodes?.length) return;

  const ids: string[] = [];
  const labels: string[] = [];
  const types: string[] = [];
  const attrsJson: string[] = [];

  for (const n of nodes) {
    ids.push(nonEmptyTrim(n.id, "nodes[].id"));
    labels.push(nonEmptyTrim(n.label, "nodes[].label"));
    types.push(nonEmptyTrim(n.type, "nodes[].type"));
    attrsJson.push(JSON.stringify(n.attrs ?? {}));
  }

  await pool.query(
    `
    WITH batch AS (
      SELECT
        UNNEST($1::text[])  AS id,
        UNNEST($2::text[])  AS label,
        UNNEST($3::text[])  AS type,
        UNNEST($4::jsonb[]) AS attrs
    )
    INSERT INTO nodes (id, label, type, attrs)
    SELECT id, label, type, attrs FROM batch
    ON CONFLICT (id)
    DO UPDATE SET
      label      = EXCLUDED.label,
      type       = EXCLUDED.type,
      attrs      = EXCLUDED.attrs,
      updated_at = now();
    `,
    [ids, labels, types, attrsJson],
  );
}

/* ============================================================================
 * Edge upserts
 * Table: edges(src, dst, relation, weight, last_seen timestamptz default now(),
 *              PRIMARY KEY (src, dst, relation))
 * ========================================================================== */
export async function upsertEdge(
  src: string,
  dst: string,
  relation: Relation | string,
  weight = 1,
  opts: { allowSelf?: boolean } = {},
): Promise<void> {
  const s = nonEmptyTrim(src, "src");
  const d = nonEmptyTrim(dst, "dst");
  if (!opts.allowSelf && s === d) return;

  const rel = normalizeRelation(relation);
  const w = clampInt(weight, 1);

  await pool.query(
    `INSERT INTO edges (src, dst, relation, weight)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (src, dst, relation)
     DO UPDATE SET
       weight    = edges.weight + EXCLUDED.weight,
       last_seen = now()`,
    [s, d, rel, w],
  );
}

export async function upsertEdgesBatch(
  edges: Array<{ src: string; dst: string; relation: Relation | string; weight?: number }>,
  opts: { allowSelf?: boolean } = {},
): Promise<void> {
  if (!edges?.length) return;

  const srcs: string[] = [];
  const dsts: string[] = [];
  const rels: string[] = [];
  const weights: number[] = [];

  for (const e of edges) {
    const s = nonEmptyTrim(e.src, "edges[].src");
    const d = nonEmptyTrim(e.dst, "edges[].dst");
    if (!opts.allowSelf && s === d) continue;

    srcs.push(s);
    dsts.push(d);
    rels.push(normalizeRelation(e.relation));
    weights.push(clampInt(e.weight ?? 1, 1));
  }

  if (srcs.length === 0) return;

  await pool.query(
    `
    WITH batch AS (
      SELECT
        UNNEST($1::text[]) AS src,
        UNNEST($2::text[]) AS dst,
        UNNEST($3::text[]) AS relation,
        UNNEST($4::int[])  AS weight
    ),
    merged AS (
      SELECT src, dst, relation, SUM(weight)::int AS weight
      FROM batch
      GROUP BY src, dst, relation
    )
    INSERT INTO edges (src, dst, relation, weight)
    SELECT src, dst, relation, weight
    FROM merged
    ON CONFLICT (src, dst, relation)
    DO UPDATE SET
      weight    = edges.weight + EXCLUDED.weight,
      last_seen = now();
    `,
    [srcs, dsts, rels, weights],
  );
}

/* ============================================================================
 * Small read helpers (useful for commands/tests)
 * ========================================================================== */
export async function getTopicNodeId(topic: string): Promise<string | null> {
  const res = await pool.query(
    `SELECT id FROM nodes WHERE LOWER(label)=LOWER($1) AND type='TOPIC' LIMIT 1`,
    [topic],
  );
  return res.rows[0]?.id ?? null;
}

export async function getTopMentionsForTopic(
  topic: string,
  limit = 10,
): Promise<Array<{ label: string; weight: number }>> {
  const res = await pool.query(
    `
    WITH topic_node AS (
      SELECT id FROM nodes
      WHERE LOWER(label)=LOWER($1) AND type='TOPIC'
      LIMIT 1
    )
    SELECT n.label, SUM(e.weight)::int AS weight
    FROM edges e
    JOIN nodes n ON n.id = e.dst
    WHERE e.relation = 'MENTIONS'
      AND e.src = (SELECT id FROM topic_node)
    GROUP BY n.label
    ORDER BY weight DESC, n.label ASC
    LIMIT $2
    `,
    [topic, clampInt(limit, 1, 1000)],
  );
  return res.rows.map((r) => ({ label: r.label as string, weight: Number(r.weight) }));
}

/* ============================================================================
 * Convenience helpers
 * ========================================================================== */
export async function upsertCoOccurs(
  a: string,
  b: string,
  weight = 1,
  opts?: { allowSelf?: boolean },
) {
  return upsertEdge(a, b, "CO_OCCURS", weight, opts);
}

export async function upsertMentions(
  topicNodeId: string,
  entityNodeId: string,
  weight = 1,
) {
  return upsertEdge(topicNodeId, entityNodeId, "MENTIONS", weight, { allowSelf: false });
}
