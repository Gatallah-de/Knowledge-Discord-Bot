// src/core/entityStats.ts: how often a topic's stories mention each entity, in a window and in
// the window of the same length before it. Read by the /graph chart, /trends and /entity.
//
// Counted from item_entities directly (not from the graph's edges, which hold 30-day totals):
// primary stories of the topic not judged off-topic, never the topic itself as an entity.
import { pool } from "../db/pg.js";
import { normalizeTopic } from "./topicMatch.js";
import { topicEntityIds } from "./graph.js";

export const WINDOW_HOURS = { "24h": 24, "7d": 7 * 24, "30d": 30 * 24 } as const;
export type StatsWindow = keyof typeof WINDOW_HOURS;

/** The five colors of the views: what kind of thing an entity is. */
export const CATEGORIES = ["person", "organization", "place", "product", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  person: "person",
  organization: "organization",
  place: "place",
  product: "product / technology",
  other: "other",
};

/** Entity types (src/llm/analyze.ts) by category; technologies and projects count as products. */
export function categoryOf(type: string | null | undefined): Category {
  switch (String(type ?? "").toUpperCase()) {
    case "PERSON":
      return "person";
    case "ORG":
      return "organization";
    case "PLACE":
      return "place";
    case "PRODUCT":
    case "TECH":
    case "PROJECT":
      return "product";
    default:
      return "other";
  }
}

export type EntityCount = { id: string; label: string; type: string; category: Category; current: number; previous: number };

/** Where the windows start: [previousStart, currentStart) and [currentStart, now). */
export function windowBounds(window: StatsWindow, now = new Date()): { previousStart: Date; currentStart: Date; now: Date } {
  const ms = WINDOW_HOURS[window] * 3_600_000;
  return { previousStart: new Date(now.getTime() - 2 * ms), currentStart: new Date(now.getTime() - ms), now };
}

/**
 * Every entity the topic's stories mention in the window or the one before it, with how many
 * stories mention it in each. Most-mentioned now first.
 */
export async function entityCounts(topicIn: string, window: StatsWindow, { now = new Date(), limit = 500 } = {}): Promise<EntityCount[]> {
  const topic = normalizeTopic(topicIn);
  const b = windowBounds(window, now);
  const { rows } = await pool.query<{ id: string; label: string; type: string; current: number; previous: number }>(
    `SELECT n.id, n.label, n.type,
            count(DISTINCT s.item_id) FILTER (WHERE s.at >= $3)::int AS current,
            count(DISTINCT s.item_id) FILTER (WHERE s.at < $3)::int AS previous
     FROM (
       SELECT ie.entity_id, i.id AS item_id, coalesce(i.published_at, i.created_at) AS at
       FROM item_topics t
       JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
       JOIN item_entities ie ON ie.item_id = i.id
       WHERE t.topic = $1 AND t.relevant IS NOT FALSE AND NOT (ie.entity_id = ANY($5))
         AND coalesce(i.published_at, i.created_at) >= $2 AND coalesce(i.published_at, i.created_at) < $4
     ) s JOIN nodes n ON n.id = s.entity_id
     GROUP BY n.id
     ORDER BY current DESC, previous ASC, n.label
     LIMIT $6`,
    [topic, b.previousStart.toISOString(), b.currentStart.toISOString(), b.now.toISOString(), await topicEntityIds(topic), limit],
  );
  return rows.map((r) => ({ ...r, category: categoryOf(r.type) }));
}

/** The most-mentioned entities now (at least one story), for the chart. */
export async function topEntities(topic: string, window: StatsWindow, n = 10, opts: { now?: Date } = {}): Promise<EntityCount[]> {
  return (await entityCounts(topic, window, opts)).filter((e) => e.current > 0).slice(0, n);
}

/** "↑4", "↓2", "=", or "new" when nothing mentioned it in the previous window. */
export function changeLabel(e: Pick<EntityCount, "current" | "previous">): string {
  if (e.previous === 0) return e.current > 0 ? "new" : "=";
  const d = e.current - e.previous;
  return d > 0 ? `↑${d}` : d < 0 ? `↓${-d}` : "=";
}
