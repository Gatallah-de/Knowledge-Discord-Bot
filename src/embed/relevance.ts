// src/embed/relevance.ts: is an item about a topic, as a software technology?
//
// Keyword matching can't tell "React 20 ships a compiler" from "Stock markets react to a rate
// cut". Two better signals, measured on the evaluation set (docs/EVAL.md):
// - technologies: what Claude says the item is about (when the item was analyzed by Claude)
// - similarity: cosine similarity between the item's embedding and the topic's
import { pool } from "../db/pg.js";
import { normalizeTopic, topicMatcher, topicTerms } from "../core/topicMatch.js";
import { cosine, embedOne, getEmbedder, toVector } from "./embedder.js";

/** Below this similarity an item without a Claude analysis is treated as off-topic. */
export const SIMILARITY_THRESHOLD = 0.3;

/** The text a topic is embedded as: the bot is about software, so say so. */
export function topicProfile(topic: string): string {
  const terms = [...new Set([normalizeTopic(topic), ...topicTerms(topic)])].join(", ");
  return `${terms}: software development, programming, technology`;
}

const cache = new Map<string, Promise<number[]>>();
export function topicEmbedding(topic: string): Promise<number[]> {
  const key = normalizeTopic(topic);
  let v = cache.get(key);
  if (!v) {
    v = embedOne(topicProfile(key));
    v.catch(() => cache.delete(key));
    cache.set(key, v);
  }
  return v;
}

/**
 * Sources that find items by a tag equal to the topic (DEV's and Lobsters' tag feeds): the
 * author or moderators already said the item is about the topic.
 */
export const TAG_FEED_SOURCES = new Set(["devto", "lobsters"]);

export function judgeRelevance(
  topic: string,
  signals: { technologies: string[] | null; similarity: number | null; fromTagFeed?: boolean },
): boolean | null {
  if (signals.technologies) {
    const matches = topicMatcher(topic);
    if (signals.technologies.some((t) => matches(t))) return true;
    // No technologies at all usually means too little text to tell (a DEV title alone);
    // a tag feed's own tag then decides. Look-alikes come from search, not tag feeds.
    return signals.technologies.length === 0 && signals.fromTagFeed === true;
  }
  if (signals.similarity != null) return signals.similarity >= SIMILARITY_THRESHOLD;
  return null; // unknown: shown
}

/** Recompute item_topics.relevance/relevant for one item (all its topics, or one). */
export async function scoreItemTopics(itemId: string, onlyTopic?: string): Promise<void> {
  const { rows } = await pool.query<{ topic: string; source: string; technologies: string[] | null; embedding: string | null }>(
    `SELECT t.topic, i.source, i.technologies, i.embedding::text AS embedding
     FROM item_topics t JOIN items i ON i.id = t.item_id
     WHERE t.item_id = $1 AND ($2::text IS NULL OR t.topic = $2)`,
    [itemId, onlyTopic ? normalizeTopic(onlyTopic) : null],
  );
  for (const r of rows) {
    const vec = r.embedding ? (JSON.parse(r.embedding) as number[]) : null;
    const similarity = vec ? cosine(vec, await topicEmbedding(r.topic)) : null;
    const relevant = judgeRelevance(r.topic, {
      technologies: r.technologies,
      similarity: getEmbedder().semantic ? similarity : null,
      fromTagFeed: TAG_FEED_SOURCES.has(r.source),
    });
    await pool.query("UPDATE item_topics SET relevance = $3, relevant = $4 WHERE item_id = $1 AND topic = $2", [
      itemId,
      r.topic,
      similarity,
      relevant,
    ]);
  }
}

export { toVector };
