// src/db/items.ts
import { pool } from "./pg.js";

/**
 * Type representing a normalized item stored in the database.
 * Each record corresponds to a piece of content (HN post, GitHub repo, etc.).
 */
export type Item = {
  id: string;
  source: string;
  url: string;
  canonical_url?: string | null;
  canonical_hash?: string | null;
  duplicate_of?: string | null;
  title?: string | null;
  author?: string | null;
  published_at?: string | null; // ISO string
  engagement?: Record<string, unknown> | null;
  summary?: string | null;
  raw: Record<string, unknown>;
  topics?: string[];
  entities?: Array<{ text: string; type: string }>;
  score?: number | null;
  score_details?: Record<string, unknown> | null;
};

export type WindowOpt = "24h" | "7d" | "30d";

export type PagedResult<T> = {
  items: T[];
  total: number;
};

/* -------------------------------------------------------------------------- */
/* Upserts                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Insert or update a single item in the database.
 * - JSON fields are stringified and cast to ::jsonb.
 * - Topics are lowercased before insert.
 * - Handles new canonical_hash + score_details fields.
 */
export async function upsertItem(i: Item): Promise<void> {
  const engagementJson = JSON.stringify(i.engagement ?? {});
  const rawJson = JSON.stringify(i.raw ?? {});
  const entitiesJson = JSON.stringify(i.entities ?? []);
  const topicsArr = (i.topics ?? []).map((t) => t.toLowerCase());
  const scoreDetailsJson = JSON.stringify(i.score_details ?? {});

  await pool.query(
    `INSERT INTO items 
       (id, source, url, canonical_url, canonical_hash, duplicate_of, title, author, published_at, 
        engagement, summary, raw, topics, entities, score, score_details)
     VALUES 
       ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13,$14::jsonb,$15,$16::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       source        = EXCLUDED.source,
       url           = EXCLUDED.url,
       canonical_url = EXCLUDED.canonical_url,
       canonical_hash= EXCLUDED.canonical_hash,
       duplicate_of  = EXCLUDED.duplicate_of,
       title         = EXCLUDED.title,
       author        = EXCLUDED.author,
       published_at  = EXCLUDED.published_at,
       engagement    = EXCLUDED.engagement,
       summary       = EXCLUDED.summary,
       raw           = EXCLUDED.raw,
       topics        = EXCLUDED.topics,
       entities      = EXCLUDED.entities,
       score         = EXCLUDED.score,
       score_details = EXCLUDED.score_details,
       updated_at    = now()`,
    [
      i.id,
      i.source,
      i.url,
      i.canonical_url ?? null,
      i.canonical_hash ?? null,
      i.duplicate_of ?? null,
      i.title ?? null,
      i.author ?? null,
      i.published_at ?? null,
      engagementJson, // ::jsonb
      i.summary ?? null,
      rawJson, // ::jsonb
      topicsArr, // text[]
      entitiesJson, // ::jsonb
      i.score ?? null,
      scoreDetailsJson, // ::jsonb
    ],
  );
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const CI_TOPIC_PREDICATE = `
  EXISTS (
    SELECT 1
    FROM unnest(topics) AS t(topic)
    WHERE lower(t.topic) = lower($1)
  )
`;

function toLowerArray(arr?: string[]) {
  return (arr ?? []).map((s) => s.toLowerCase());
}

function windowToInterval(w: WindowOpt) {
  if (w === "7d") return "7 days";
  if (w === "30d") return "30 days";
  return "24 hours";
}

/* -------------------------------------------------------------------------- */
/* Queries (only primary items: duplicate_of IS NULL)                         */
/* -------------------------------------------------------------------------- */

/** Fetch top items for a topic (case-insensitive). */
export async function findTopItems(
  topic: string,
  limit = 8,
  sources?: string[],
): Promise<Item[]> {
  const useSource = Array.isArray(sources) && sources.length > 0;

  const sql = `
    SELECT *
    FROM items
    WHERE ${CI_TOPIC_PREDICATE}
      AND duplicate_of IS NULL
      ${useSource ? `AND lower(source) = ANY($3)` : ``}
    ORDER BY COALESCE(score,0) DESC, published_at DESC NULLS LAST, id ASC
    LIMIT $2
  `;

  const params: any[] = [topic, limit];
  if (useSource) params.push(toLowerArray(sources));

  const res = await pool.query(sql, params);
  return res.rows as Item[];
}

/** Fetch recent items for a topic (case-insensitive) by hours back. */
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
    WHERE ${CI_TOPIC_PREDICATE}
      AND duplicate_of IS NULL
      ${useSource ? `AND lower(source) = ANY($4)` : ``}
      AND (published_at IS NULL OR published_at >= now() - ($3 || ' hours')::interval)
    ORDER BY published_at DESC NULLS LAST, COALESCE(score,0) DESC, id ASC
    LIMIT $2
  `;

  const params: any[] = [topic, limit, String(hoursBack)];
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
  const srcArray = useSource ? toLowerArray(sources) : [];

  const where: string[] = [CI_TOPIC_PREDICATE, `duplicate_of IS NULL`];
  const params: any[] = [topic]; // $1
  let p = 2;

  where.push(`(published_at IS NULL OR published_at >= now() - INTERVAL '${windowToInterval(window)}')`);

  if (useSource) {
    where.push(`lower(source) = ANY($${p})`);
    params.push(srcArray);
    p++;
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;

  const totalSql = `SELECT COUNT(*)::int AS total FROM items ${whereSql}`;
  const totalParams = params.slice();

  const itemsSql = `
    SELECT *
    FROM items
    ${whereSql}
    ORDER BY COALESCE(score,0) DESC, published_at DESC NULLS LAST, id ASC
    LIMIT $${p} OFFSET $${p + 1}
  `;
  const itemsParams = params.concat([limit, offset]);

  const client = await pool.connect();
  try {
    const [{ rows: totalRows }, { rows: items }] = await Promise.all([
      client.query(totalSql, totalParams),
      client.query(itemsSql, itemsParams),
    ]);
    const total = totalRows[0]?.total ?? 0;
    return { items: items as Item[], total };
  } finally {
    client.release();
  }
}
