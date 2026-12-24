// src/embed/relevance.ts: is an item about a topic?
//
// Keyword matching can't tell "React 20 ships a compiler" from "Stock markets react to a rate
// cut". Better signals, measured on the evaluation set (docs/EVAL.md):
// - technologies: the software Claude says the item is about (when Claude analyzed the item)
// - entities: the other named things Claude says it is about (places, organizations, people,
//   products, events), so topics that aren't software ("germany", "nasa") work too; for a
//   topic that is a region, places inside it count too (Berlin for "germany", src/llm/places.ts)
// How the entities count depends on the topic's type (src/core/topicType.ts).
// - similarity: cosine similarity between the item's embedding and the topic's
import { lowValueReason } from "../core/lowValue.js";
import { pool } from "../db/pg.js";
import { normalizeTopic, topicMatcher, topicTerms } from "../core/topicMatch.js";
import { cosine, embedOne, getEmbedder, toVector } from "./embedder.js";
import { anyPlaceInside } from "../llm/places.js";
import { resolveTopic, type TopicType } from "../core/topicType.js";

/** Below this similarity an item without a Claude analysis is treated as off-topic. */
export const SIMILARITY_THRESHOLD = 0.3;

/** What a topic of each type is about, for the embedding fallback. */
const TYPE_PROFILES: Record<TopicType, string> = {
  tech: "software development, programming, technology",
  news: "news, current affairs, politics, society",
  gaming: "video games, gaming",
  science: "science, space, research",
  other: "",
};

/** The text a topic is embedded as: its names, and what topics of its type are about. */
export function topicProfile(topic: string, type: TopicType = "tech", aliases: string[] = []): string {
  const terms = [...new Set([normalizeTopic(topic), ...topicTerms(topic), ...aliases])].join(", ");
  return TYPE_PROFILES[type] ? `${terms}: ${TYPE_PROFILES[type]}` : terms;
}

const cache = new Map<string, Promise<number[]>>();
export function topicEmbedding(topic: string, type: TopicType = "tech", aliases: string[] = []): Promise<number[]> {
  const key = `${type}:${normalizeTopic(topic)}:${aliases.join(",")}`;
  let v = cache.get(key);
  if (!v) {
    v = embedOne(topicProfile(topic, type, aliases));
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
export const RELEVANCE_RULE_VERSION = "relevance-v5";

export type Entity = { text: string; type: string };

/**
 * A named thing Claude says the item is about is the topic (or one of its aliases):
 * - tech: equal, and not a TECH entity: those are left to `technologies`, which leaves out
 *   passing mentions;
 * - news: equal: "Germany's Got Talent" and "New Germany" are not Germany;
 * - gaming, science, other: equal, or for a game, mission, project or technology the topic
 *   is a word of its name ("The Legend of Zelda", "Artemis II"); people and organizations
 *   must be equal, so "Zelda Williams" and "Zelda's Pizzeria" are not zelda.
 */
const NAMED_AFTER_TOPIC = new Set(["PRODUCT", "EVENT", "PROJECT", "TECH"]);

function entityMatches(topic: string, type: TopicType, entities: Entity[] | null | undefined, aliases: string[]): boolean {
  if (!entities?.length) return false;
  const names = [normalizeTopic(topic), ...aliases.map(normalizeTopic)];
  const equal = (e: Entity) => names.includes(normalizeTopic(e.text));
  if (type === "tech") return entities.some((e) => e.type !== "TECH" && equal(e));
  if (type === "news") return entities.some(equal);
  const matchers = names.map((n) => topicMatcher(n));
  return entities.some((e) => equal(e) || (NAMED_AFTER_TOPIC.has(e.type) && matchers.some((m) => m(e.text))));
}

export type RelevanceSignals = {
  technologies: string[] | null;
  similarity: number | null;
  fromTagFeed?: boolean;
  entities?: Entity[] | null;
  /** The topic's type (src/core/topicType.ts); tech when not given. */
  type?: TopicType;
  aliases?: string[];
};

export function judgeRelevance(topic: string, signals: RelevanceSignals): boolean | null {
  const type = signals.type ?? "tech";
  if (signals.technologies) {
    const matches = topicMatcher(topic);
    if (signals.technologies.some((t) => matches(t))) return true;
    if (entityMatches(topic, type, signals.entities, signals.aliases ?? [])) return true;
    // No technologies at all usually means too little text to tell (a DEV title alone);
    // a tag feed's own tag then decides. Look-alikes come from search, not tag feeds.
    return type === "tech" && signals.technologies.length === 0 && signals.fromTagFeed === true;
  }
  if (signals.similarity != null) return signals.similarity >= SIMILARITY_THRESHOLD;
  return null; // unknown: shown
}

/** Recompute item_topics.relevance/relevant for one item (all its topics, or one). */
export async function scoreItemTopics(itemId: string, onlyTopic?: string): Promise<void> {
  const { rows } = await pool.query<{
    topic: string;
    source: string;
    title: string | null;
    url: string | null;
    author: string | null;
    technologies: string[] | null;
    entities: Entity[] | null;
    embedding: string | null;
  }>(
    `SELECT t.topic, i.source, i.title, i.url, i.author, i.technologies, i.embedding::text AS embedding,
            CASE WHEN i.analysis_source = 'llm' THEN i.entities END AS entities
     FROM item_topics t JOIN items i ON i.id = t.item_id
     WHERE t.item_id = $1 AND ($2::text IS NULL OR t.topic = $2)`,
    [itemId, onlyTopic ? normalizeTopic(onlyTopic) : null],
  );
  // Betting and press-release pages are off-topic everywhere (src/core/lowValue.ts).
  const lowValue = rows[0] ? lowValueReason(rows[0]) !== null : false;
  for (const r of rows) {
    if (lowValue) {
      await pool.query(
        "UPDATE item_topics SET relevance = NULL, relevant = false, judged_with = $3 WHERE item_id = $1 AND topic = $2",
        [itemId, r.topic, RELEVANCE_RULE_VERSION],
      );
      continue;
    }
    const info = await resolveTopic(r.topic);
    const vec = r.embedding ? (JSON.parse(r.embedding) as number[]) : null;
    const similarity = vec ? cosine(vec, await topicEmbedding(r.topic, info.type, info.aliases)) : null;
    const relevant = judgeRelevance(r.topic, {
      technologies: r.technologies,
      similarity: getEmbedder().semantic ? similarity : null,
      fromTagFeed: TAG_FEED_SOURCES.has(r.source),
      entities: Array.isArray(r.entities) ? r.entities : null,
      type: info.type,
      aliases: info.aliases,
    });
    // Not matched directly: for a news topic that is a region, a place inside it (asked once
    // per place, cached).
    const relevantNow =
      relevant === false && info.type === "news" && Array.isArray(r.entities) && (await anyPlaceInside(r.topic, r.entities)) ? true : relevant;
    await pool.query(
      "UPDATE item_topics SET relevance = $3, relevant = $4, judged_with = $5 WHERE item_id = $1 AND topic = $2",
      [itemId, r.topic, similarity, relevantNow, RELEVANCE_RULE_VERSION],
    );
  }
}

/** Re-judge every item found for the topic (after its type changed). Returns how many. */
export async function rejudgeTopic(topicRaw: string): Promise<number> {
  const topic = normalizeTopic(topicRaw);
  const { rows } = await pool.query<{ item_id: string }>("SELECT item_id FROM item_topics WHERE topic = $1", [topic]);
  for (const r of rows) await scoreItemTopics(r.item_id, topic);
  return rows.length;
}

export { toVector };
