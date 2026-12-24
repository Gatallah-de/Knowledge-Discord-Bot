// src/core/trends.ts: the entities whose mentions rose most against the window before (/trends).
import { pool } from "../db/pg.js";
import { normalizeTopic } from "./topicMatch.js";
import { WINDOW_HOURS, entityCounts, windowBounds, type EntityCount, type StatsWindow } from "./entityStats.js";

export type TrendStory = { id: string; title: string | null; url: string; source: string };
export type Trend = { entity: EntityCount; rise: number; perDay: number[]; story: TrendStory | null };

const BLOCKS = "▁▂▃▄▅▆▇█";

/** Per-day counts as a row of block characters, scaled to the largest day. */
export function sparkline(values: number[]): string {
  const max = Math.max(0, ...values);
  if (max === 0) return BLOCKS[0].repeat(values.length);
  return values.map((v) => (v === 0 ? BLOCKS[0] : BLOCKS[Math.max(1, Math.round((v / max) * (BLOCKS.length - 1)))])).join("");
}

/** Rose most first: the gain, then how often it is mentioned now; only entities that rose. */
export function rankRising(rows: EntityCount[], n: number): Array<{ entity: EntityCount; rise: number }> {
  return rows
    .map((entity) => ({ entity, rise: entity.current - entity.previous }))
    .filter((r) => r.rise > 0)
    .sort((a, b) => b.rise - a.rise || b.entity.current - a.entity.current || a.entity.label.localeCompare(b.entity.label))
    .slice(0, n);
}

/**
 * The topic's rising entities in the window, each with its stories per day over the window
 * (oldest day first) and its best story in the window (highest score, then newest).
 */
export async function risingEntities(topicIn: string, window: StatsWindow, { n = 8, now = new Date() } = {}): Promise<Trend[]> {
  const topic = normalizeTopic(topicIn);
  const ranked = rankRising(await entityCounts(topic, window, { now }), n);
  if (!ranked.length) return [];
  const b = windowBounds(window, now);
  const days = Math.max(1, Math.round(WINDOW_HOURS[window] / 24));
  const ids = ranked.map((r) => r.entity.id);

  const { rows } = await pool.query<{ entity_id: string; day: number; n: number }>(
    `SELECT ie.entity_id, floor(extract(epoch FROM (coalesce(i.published_at, i.created_at) - $3::timestamptz)) / 86400)::int AS day,
            count(DISTINCT i.id)::int AS n
     FROM item_topics t
     JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
     JOIN item_entities ie ON ie.item_id = i.id AND ie.entity_id = ANY($2)
     WHERE t.topic = $1 AND t.relevant IS NOT FALSE
       AND coalesce(i.published_at, i.created_at) >= $3 AND coalesce(i.published_at, i.created_at) < $4
     GROUP BY 1, 2`,
    [topic, ids, b.currentStart.toISOString(), b.now.toISOString()],
  );
  const perDay = new Map(ids.map((id) => [id, new Array<number>(days).fill(0)]));
  for (const r of rows) {
    const arr = perDay.get(r.entity_id)!;
    arr[Math.min(days - 1, Math.max(0, r.day))] += r.n;
  }

  const stories = await pool.query<TrendStory & { entity_id: string }>(
    `SELECT DISTINCT ON (ie.entity_id) ie.entity_id, i.id, i.title, i.url, i.source
     FROM item_topics t
     JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
     JOIN item_entities ie ON ie.item_id = i.id AND ie.entity_id = ANY($2)
     WHERE t.topic = $1 AND t.relevant IS NOT FALSE
       AND coalesce(i.published_at, i.created_at) >= $3 AND coalesce(i.published_at, i.created_at) < $4
     ORDER BY ie.entity_id, i.score DESC NULLS LAST, coalesce(i.published_at, i.created_at) DESC`,
    [topic, ids, b.currentStart.toISOString(), b.now.toISOString()],
  );
  const storyOf = new Map(stories.rows.map(({ entity_id, ...s }) => [entity_id, s]));
  return ranked.map((r) => ({ ...r, perDay: perDay.get(r.entity.id)!, story: storyOf.get(r.entity.id) ?? null }));
}
