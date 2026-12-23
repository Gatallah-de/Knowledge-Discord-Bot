// src/embed/relevance.ts: is an item about a topic?
//
// Keyword matching can't tell "React 20 ships a compiler" from "Stock markets react to a rate
// cut". Better signals, measured on the evaluation set (docs/EVAL.md):
// - technologies: the software Claude says the item is about (when Claude analyzed the item)
// - entities: the other named things Claude says it is about (places, organizations, people,
//   products, events), so topics that aren't software ("germany", "nasa") work too; for a
//   topic that is a region, places inside it count too (Berlin for "germany", src/llm/places.ts)
// - similarity: cosine similarity between the item's embedding and the topic's
import { pool } from "../db/pg.js";
import { normalizeTopic, topicMatcher, topicTerms } from "../core/topicMatch.js";
import { cosine, embedOne, getEmbedder, toVector } from "./embedder.js";
import { anyPlaceInside } from "../llm/places.js";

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

/**
 * Bump when judgeRelevance changes: maintenance re-judges items judged by an older rule
 * (item_topics.judged_with), so stored digests follow the new rule.
 */
export const RELEVANCE_RULE_VERSION = "relevance-v3";

export type Entity = { text: string; type: string };

/** A named thing Claude says the item is about, other than a technology, is the topic. */
function entityMatches(topic: string, entities: Entity[] | null | undefined): boolean {
  if (!entities?.length) return false;
  const t = normalizeTopic(topic);
  // TECH entities are left to `technologies`, which leaves out passing mentions.
  return entities.some((e) => e.type !== "TECH" && normalizeTopic(e.text) === t);
}

export function judgeRelevance(
  topic: string,
  signals: { technologies: string[] | null; similarity: number | null; fromTagFeed?: boolean; entities?: Entity[] | null },
): boolean | null {
  if (signals.technologies) {
    const matches = topicMatcher(topic);
    if (signals.technologies.some((t) => matches(t))) return true;
    if (entityMatches(topic, signals.entities)) return true;
    // No technologies at all usually means too little text to tell (a DEV title alone);
    // a tag feed's own tag then decides. Look-alikes come from search, not tag feeds.
    return signals.technologies.length === 0 && signals.fromTagFeed === true;
  }
  if (signals.similarity != null) return signals.similarity >= SIMILARITY_THRESHOLD;
  return null; // unknown: shown
}

/** Recompute item_topics.relevance/relevant for one item (all its topics, or one). */
export async function scoreItemTopics(itemId: string, onlyTopic?: string): Promise<void> {
  const { rows } = await pool.query<{
    topic: string;
    source: string;
    technologies: string[] | null;
    entities: Entity[] | null;
    embedding: string | null;
  }>(
    `SELECT t.topic, i.source, i.technologies, i.embedding::text AS embedding,
            CASE WHEN i.analysis_source = 'llm' THEN i.entities END AS entities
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
      entities: Array.isArray(r.entities) ? r.entities : null,
    });
    // Not matched directly: for a region topic, a place inside it (asked once per place, cached).
    const relevantNow = relevant === false && Array.isArray(r.entities) && (await anyPlaceInside(r.topic, r.entities)) ? true : relevant;
    await pool.query(
      "UPDATE item_topics SET relevance = $3, relevant = $4, judged_with = $5 WHERE item_id = $1 AND topic = $2",
      [itemId, r.topic, similarity, relevantNow, RELEVANCE_RULE_VERSION],
    );
  }
}

export { toVector };
