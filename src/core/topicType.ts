// src/core/topicType.ts: each topic's type (tech, news, gaming, science, other), and what
// it decides: the sources an ingest queries (sources.yml → types) and how relevance is
// judged (src/embed/relevance.ts).
//
// A topic is classified by Claude the first time it is used and stored; the type option of
// /digest and /follow overrides it. Without Claude a topic counts as tech, the bot's
// original subject, and is classified once Claude is available.
import { pool } from "../db/pg.js";
import { sourcesConfig } from "../config/index.js";
import { llmModel } from "../llm/client.js";
import { classifyTopic, TOPIC_TYPE_PROMPT_VERSION, TOPIC_TYPES, type TopicType } from "../llm/topicType.js";
import { normalizeTopic } from "./topicMatch.js";

export { TOPIC_TYPES, type TopicType };

export const TOPIC_TYPE_LABELS: Record<TopicType, string> = {
  tech: "tech",
  news: "news",
  gaming: "gaming",
  science: "science/space",
  other: "other",
};

/** Used when a topic can't be classified (no Claude): what the bot covered before types. */
export const FALLBACK_TYPE: TopicType = "tech";

/** matchTerms: for place topics, words feeds pre-filter with (adjectives, regions, cities); see migration 0018. */
export type TopicInfo = { topic: string; type: TopicType; aliases: string[]; matchTerms: string[]; decidedBy: "claude" | "user" | "fallback" };

const cache = new Map<string, TopicInfo>();

export function isTopicType(v: unknown): v is TopicType {
  return typeof v === "string" && (TOPIC_TYPES as readonly string[]).includes(v);
}

type StoredTopic = TopicInfo & { termsAsked: boolean };

async function stored(topic: string): Promise<StoredTopic | null> {
  const { rows } = await pool.query<{ type: TopicType; aliases: string[]; match_terms: string[] | null; decided_by: "claude" | "user" }>(
    "SELECT type, aliases, match_terms, decided_by FROM topic_types WHERE topic = $1",
    [topic],
  );
  const r = rows[0];
  if (!r) return null;
  return { topic, type: r.type, aliases: r.aliases, matchTerms: r.match_terms ?? [], decidedBy: r.decided_by, termsAsked: r.match_terms !== null };
}

/**
 * A topic stored before match terms existed (or typed by a user before Claude classified it):
 * ask Claude once for them. Its stored type and aliases stay as they are.
 */
async function fillMatchTerms(s: StoredTopic): Promise<StoredTopic> {
  const c = await classifyTopic(s.topic);
  if (!c) return s; // no Claude now: asked again on a later use
  await pool.query("UPDATE topic_types SET match_terms = $2, updated_at = now() WHERE topic = $1 AND match_terms IS NULL", [s.topic, c.matchTerms]);
  return { ...s, matchTerms: c.matchTerms, termsAsked: true };
}

const info = ({ termsAsked: _, ...rest }: StoredTopic): TopicInfo => rest;

/** The topic's type: stored, else classified now by Claude and stored, else the fallback. */
export async function resolveTopic(topicRaw: string): Promise<TopicInfo> {
  const topic = normalizeTopic(topicRaw);
  const hit = cache.get(topic);
  if (hit) return hit;
  const s = await stored(topic);
  if (s) {
    const filled = s.termsAsked ? s : await fillMatchTerms(s);
    if (filled.termsAsked) cache.set(topic, info(filled)); // else asked again next time
    return info(filled);
  }
  const c = await classifyTopic(topic);
  if (!c) return { topic, type: FALLBACK_TYPE, aliases: [], matchTerms: [], decidedBy: "fallback" }; // not cached: retried next time
  await pool.query(
    `INSERT INTO topic_types (topic, type, aliases, match_terms, decided_by, model, prompt_version)
     VALUES ($1, $2, $3, $4, 'claude', $5, $6) ON CONFLICT (topic) DO NOTHING`,
    [topic, c.type, c.aliases, c.matchTerms, llmModel(), TOPIC_TYPE_PROMPT_VERSION],
  );
  const s2 = await stored(topic);
  const result = s2 ? info(s2) : { topic, ...c, decidedBy: "claude" as const };
  cache.set(topic, result);
  return result;
}

/**
 * A user's correction of the topic's type. Returns true if the type changed; the caller then
 * re-judges the topic's items (rejudgeTopic), since relevance depends on the type.
 */
export async function setTopicType(topicRaw: string, type: TopicType): Promise<boolean> {
  const topic = normalizeTopic(topicRaw);
  const before = await resolveTopic(topic);
  if (before.type === type && before.decidedBy === "user") return false;
  await pool.query(
    `INSERT INTO topic_types (topic, type, aliases, decided_by) VALUES ($1, $2, $3, 'user')
     ON CONFLICT (topic) DO UPDATE SET type = EXCLUDED.type, decided_by = 'user', updated_at = now()`,
    [topic, type, before.aliases],
  );
  cache.delete(topic);
  return before.type !== type;
}

/** Forget cached types (tests; another process changed one). */
export function clearTopicTypeCache(): void {
  cache.clear();
}

/** The sources an ingest for this type queries: sources.yml → types, limited to enabled ones. */
export function sourcesForType(type: TopicType): string[] {
  const enabled = new Set<string>(sourcesConfig.enabled);
  return sourcesConfig.types[type].filter((s) => enabled.has(s));
}

/** A topic's default sources: those of its type. */
export async function sourcesForTopic(topic: string): Promise<string[]> {
  return sourcesForType((await resolveTopic(topic)).type);
}
