// src/core/entityCard.ts: what /entity shows about one entity in a topic's stories.
import { pool } from "../db/pg.js";
import { normalizeTopic } from "./topicMatch.js";
import { entityKey, loadAliases, resolveKey } from "./entityNames.js";
import { entityNodeId, topicEntityIds, topicNodeId } from "./graph.js";
import { categoryOf, windowBounds, type Category, type StatsWindow } from "./entityStats.js";
import { ENTITY_SUMMARY_STORIES, summarizeEntity, type EntitySummary } from "../llm/entitySummary.js";

export type CardStory = { id: string; title: string | null; url: string; source: string; publishedAt: string | null; text: string | null };
export type EntityCardData = {
  id: string;
  label: string;
  category: Category;
  topic: string;
  window: StatsWindow;
  storyCount: number;
  latest: CardStory[];
  related: Array<{ label: string; stories: number }>;
  summary: EntitySummary;
};

/** The node a typed name stands for: by its key under aliases, else by a label spelled the same. */
export async function findEntity(name: string): Promise<{ id: string; label: string; type: string } | null> {
  const key = entityKey(name);
  if (!key) return null;
  const id = entityNodeId(resolveKey(key, await loadAliases([key])));
  const { rows } = await pool.query<{ id: string; label: string; type: string }>(
    `SELECT id, label, type FROM nodes WHERE type <> 'TOPIC' AND (id = $1 OR lower(label) = lower($2))
     ORDER BY (id = $1) DESC LIMIT 1`,
    [id, name.trim()],
  );
  return rows[0] ?? null;
}

/** Entity names for autocomplete: those the topic's stories mention (or any topic's), matching the typed text. */
export async function suggestEntities(typed: string, topic: string | null, limit = 25): Promise<string[]> {
  const like = `%${typed.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await pool.query<{ label: string }>(
    `SELECT n.label FROM edges e JOIN nodes n ON n.id = e.dst
     WHERE e.relation = 'MENTIONS' AND ($1::text IS NULL OR e.src = $1) AND n.label ILIKE $2
     GROUP BY n.label ORDER BY max(e.weight) DESC, n.label LIMIT $3`,
    [topic ? topicNodeId(normalizeTopic(topic)) : null, like, limit],
  );
  return rows.map((r) => r.label);
}

/** The card, or null when no story of the topic mentions the entity in the window. */
export async function entityCard(name: string, topicIn: string, window: StatsWindow, { now = new Date() } = {}): Promise<EntityCardData | null> {
  const topic = normalizeTopic(topicIn);
  const node = await findEntity(name);
  if (!node) return null;
  const b = windowBounds(window, now);
  const params = [topic, node.id, b.currentStart.toISOString(), b.now.toISOString()];
  const scope = `FROM item_topics t
     JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
     JOIN item_entities ie ON ie.item_id = i.id AND ie.entity_id = $2
     WHERE t.topic = $1 AND t.relevant IS NOT FALSE
       AND coalesce(i.published_at, i.created_at) >= $3 AND coalesce(i.published_at, i.created_at) < $4`;

  const { rows: stories } = await pool.query<CardStory>(
    `SELECT i.id, i.title, i.url, i.source, coalesce(i.published_at, i.created_at)::text AS "publishedAt",
            coalesce(i.ai_summary, i.summary) AS text
     ${scope}
     ORDER BY coalesce(i.published_at, i.created_at) DESC, i.id
     LIMIT ${ENTITY_SUMMARY_STORIES}`,
    params,
  );
  if (!stories.length) return null;
  const count = (await pool.query<{ n: number }>(`SELECT count(DISTINCT i.id)::int AS n ${scope}`, params)).rows[0].n;
  // Entities mentioned in the same stories, most shared first (never the topic itself).
  const related = await pool.query<{ label: string; stories: number }>(
    `SELECT n.label, count(DISTINCT i.id)::int AS stories
     FROM item_topics t
     JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
     JOIN item_entities ie ON ie.item_id = i.id AND ie.entity_id = $2
     JOIN item_entities o ON o.item_id = i.id AND o.entity_id <> $2 AND NOT (o.entity_id = ANY($5))
     JOIN nodes n ON n.id = o.entity_id
     WHERE t.topic = $1 AND t.relevant IS NOT FALSE
       AND coalesce(i.published_at, i.created_at) >= $3 AND coalesce(i.published_at, i.created_at) < $4
     GROUP BY n.label ORDER BY stories DESC, n.label LIMIT 8`,
    [...params, await topicEntityIds(topic)],
  );
  const summary = await summarizeEntity({ entityId: node.id, name: node.label, topic, window, stories });
  return {
    id: node.id,
    label: node.label,
    category: categoryOf(node.type),
    topic,
    window,
    storyCount: count,
    latest: stories.slice(0, 3),
    related: related.rows,
    summary,
  };
}
