// src/db/items.ts
import { pool } from "./pg.js";
import { hashId } from "../util/hashing.js";
import { normalizeTopic } from "../core/topicMatch.js";
import type { NormalizedItem } from "../sources/types.js";
import type { WindowOpt } from "../config/env.js";

export type { WindowOpt };

/** A stored item (primary or duplicate) as read back from the database. */
export type Item = {
  id: string;
  source: string;
  url: string;
  canonical_url: string | null;
  canonical_hash: string | null;
  duplicate_of: string | null;
  title: string | null;
  author: string | null;
  published_at: string | null;
  engagement: Record<string, unknown>;
  summary: string | null;
  raw: Record<string, unknown>;
  entities: Array<{ text: string; type: string }>;
  score: number | null;
  score_details: Record<string, unknown>;
  content_hash: string | null;
  enriched_hash: string | null;
  ai_summary: string | null;
  technologies: string[] | null;
  analysis_source: string | null;
  /** pgvector text form, "[0.1,...]" */
  embedding: string | null;
  created_at: string;
  updated_at: string;
};

export type PagedResult<T> = { items: T[]; total: number };

/** Hash of the source-provided content that enrichment depends on. */
export function contentHash(n: Pick<NormalizedItem, "title" | "summary" | "url">): string {
  return hashId([n.title, n.summary, n.url]);
}

/**
 * Insert or refresh an item from a source. Only source-provided fields are written:
 * enrichment (canonical URL, duplicate link, entities) is kept on re-ingest.
 * Returns whether the item needs (re-)enrichment.
 */
export async function upsertSourceItem(n: NormalizedItem): Promise<{ needsEnrich: boolean }> {
  const { rows } = await pool.query<{ needs_enrich: boolean }>(
    `INSERT INTO items (id, source, url, title, author, published_at, engagement, summary, raw, content_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10)
     ON CONFLICT (id) DO UPDATE SET
       url          = EXCLUDED.url,
       title        = EXCLUDED.title,
       author       = EXCLUDED.author,
       published_at = EXCLUDED.published_at,
       engagement   = EXCLUDED.engagement,
       summary      = EXCLUDED.summary,
       raw          = EXCLUDED.raw,
       content_hash = EXCLUDED.content_hash,
       updated_at   = now()
     RETURNING enriched_hash IS DISTINCT FROM content_hash AS needs_enrich`,
    [
      n.id,
      n.source,
      n.url,
      n.title,
      n.author,
      n.published_at,
      JSON.stringify(n.engagement ?? {}),
      n.summary,
      JSON.stringify(n.raw ?? {}),
      contentHash(n),
    ],
  );
  return { needsEnrich: rows[0].needs_enrich };
}

/** Record that an item was found for a topic (idempotent; refreshes last_seen_at). */
export async function attachTopic(itemId: string, topic: string): Promise<void> {
  await pool.query(
    `INSERT INTO item_topics (item_id, topic) VALUES ($1, $2)
     ON CONFLICT (item_id, topic) DO UPDATE SET last_seen_at = now()`,
    [itemId, normalizeTopic(topic)],
  );
}

/** Of these items, those whose relevance to the topic hasn't been judged yet (still being enriched). */
export async function unjudgedForTopic(topic: string, itemIds: string[]): Promise<Set<string>> {
  if (!itemIds.length) return new Set();
  const { rows } = await pool.query<{ item_id: string }>(
    "SELECT item_id FROM item_topics WHERE topic = $1 AND item_id = ANY($2) AND judged_with IS NULL",
    [normalizeTopic(topic), itemIds],
  );
  return new Set(rows.map((r) => r.item_id));
}

/** How many of the topic's items in the window are still waiting for their relevance judgement. */
export async function countUnjudged(topic: string, sources: string[] | undefined, window: WindowOpt): Promise<number> {
  const useSource = Array.isArray(sources) && sources.length > 0;
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM item_topics t JOIN items i ON i.id = t.item_id
     WHERE t.topic = $1 AND t.judged_with IS NULL AND i.duplicate_of IS NULL
       AND (i.published_at IS NULL OR i.published_at >= now() - INTERVAL '${windowToInterval(window)}')
       ${useSource ? "AND lower(i.source) = ANY($2)" : ""}`,
    useSource ? [normalizeTopic(topic), toLowerArray(sources)] : [normalizeTopic(topic)],
  );
  return rows[0]?.n ?? 0;
}

/** Wait (up to timeoutMs) until the topic's items in the window have all been judged; true if they have. */
export async function waitForJudgement(
  topic: string,
  sources: string[] | undefined,
  window: WindowOpt,
  timeoutMs: number,
  pollMs = 500,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await countUnjudged(topic, sources, window)) === 0) return true;
    if (Date.now() + pollMs > deadline) return false;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export async function topicsOf(itemId: string): Promise<string[]> {
  const { rows } = await pool.query<{ topic: string }>(
    "SELECT topic FROM item_topics WHERE item_id = $1 ORDER BY topic",
    [itemId],
  );
  return rows.map((r) => r.topic);
}

/* -------------------------------------------------------------------------- */
/* Queries (primary items only: duplicate_of IS NULL)                         */
/* -------------------------------------------------------------------------- */

// Items found for the topic, minus those judged off-topic (relevant = false; NULL = unknown).
const TOPIC_PREDICATE = `EXISTS (SELECT 1 FROM item_topics it WHERE it.item_id = items.id AND it.topic = $1 AND it.relevant IS NOT FALSE)`;

function toLowerArray(arr?: string[]) {
  return (arr ?? []).map((s) => s.toLowerCase());
}

function windowToInterval(w: WindowOpt) {
  if (w === "7d") return "7 days";
  if (w === "30d") return "30 days";
  return "24 hours";
}

/** Fetch recent items for a topic by hours back. */
export async function findRecentItems(
  topic: string,
  hoursBack = 168,
  limit = 50,
  sources?: string[],
): Promise<Item[]> {
  const useSource = Array.isArray(sources) && sources.length > 0;
  const sql = `
    SELECT *
    FROM items
    WHERE ${TOPIC_PREDICATE}
      AND duplicate_of IS NULL
      ${useSource ? `AND lower(source) = ANY($4)` : ``}
      AND (published_at IS NULL OR published_at >= now() - ($3 || ' hours')::interval)
    ORDER BY published_at DESC NULLS LAST, COALESCE(score,0) DESC, id ASC
    LIMIT $2
  `;
  const params: unknown[] = [normalizeTopic(topic), limit, String(hoursBack)];
  if (useSource) params.push(toLowerArray(sources));
  const res = await pool.query(sql, params);
  return res.rows as Item[];
}

/** Paged + windowed top items for a topic, plus total count. */
export async function findTopItemsPaged(
  topic: string,
  limit = 6,
  offset = 0,
  sources?: string[],
  window: WindowOpt = "24h",
): Promise<PagedResult<Item>> {
  const useSource = Array.isArray(sources) && sources.length > 0;
  const where: string[] = [
    TOPIC_PREDICATE,
    `duplicate_of IS NULL`,
    `(published_at IS NULL OR published_at >= now() - INTERVAL '${windowToInterval(window)}')`,
  ];
  const params: unknown[] = [normalizeTopic(topic)];
  let p = 2;
  if (useSource) {
    where.push(`lower(source) = ANY($${p})`);
    params.push(toLowerArray(sources));
    p++;
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const [{ rows: totalRows }, { rows: items }] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM items ${whereSql}`, params),
    pool.query(
      `SELECT * FROM items ${whereSql}
       ORDER BY COALESCE(score,0) DESC, published_at DESC NULLS LAST, id ASC
       LIMIT $${p} OFFSET $${p + 1}`,
      [...params, limit, offset],
    ),
  ]);
  return { items: items as Item[], total: totalRows[0]?.total ?? 0 };
}
