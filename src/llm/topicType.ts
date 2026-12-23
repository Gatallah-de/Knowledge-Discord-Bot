// src/llm/topicType.ts: Claude's classification of a topic, asked once per topic.
import { z } from "zod";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, structured } from "./client.js";
import { log } from "../util/logger.js";

export const TOPIC_TYPE_PROMPT_VERSION = "topic-type-v2";
/** Place topics only; a country with 16 states and 10 cities in three languages needs ~100. */
const MAX_MATCH_TERMS = 200;
export const TOPIC_TYPES = ["tech", "news", "gaming", "science", "other"] as const;
export type TopicType = (typeof TOPIC_TYPES)[number];

const TopicTypeSchema = z.object({ type: z.enum(TOPIC_TYPES), aliases: z.array(z.string()), match_terms: z.array(z.string()) });

const SYSTEM = `You classify the topic a user asked a Discord news digest bot for. The type decides which sources the bot searches and how it judges whether a news item is about the topic.

Types:
- tech: software and computing: languages, frameworks, libraries, tools, protocols, cloud services, developer platforms, open-source projects ("react", "kubernetes", "rust", "postgresql", "github copilot").
- news: current affairs: countries, regions and cities, politics and elections, governments, companies and organizations, public figures ("germany", "eu elections", "nato", "volkswagen", "angela merkel").
- gaming: video games, game series, consoles, studios and esports ("zelda", "elden ring", "nintendo switch", "valve").
- science: science and space: research fields, missions, telescopes, space agencies, discoveries ("jwst", "crispr", "mars rover", "quantum computing research", "esa").
- other: anything else: sports, entertainment, hobbies, food, culture ("football", "taylor swift", "sourdough").

When a topic could be two types, pick what a person asking a news digest for it most likely means: "rust" is the language (tech), "python" the language (tech), "apple" the company (news), "jaguar" the car maker (news).

aliases: other names the topic goes by in news text, lowercase, at most 6: abbreviations and full names ("jwst" ↔ "james webb space telescope"), and its usual name in German and in Arabic when it is a place, organization, person or event that has one ("germany" → "deutschland", "ألمانيا"). Leave out the topic itself, misspellings, and names of other things. Software usually has no aliases worth listing.

match_terms: only when the topic is a country or another region (a state, province, city or a region such as "middle east"): words that mark a news item as possibly about it, lowercase, each in English, German and Arabic where it has a name there:
- its adjective and demonym forms, including the inflected forms used in running text ("germany" → "german", "germans", "deutsch", "deutsche", "deutschen", "deutscher", "deutsches", "ألماني", "ألمانية", "الألمانية", "الألمان");
- its main regions: for a country, every first-level division (state, province, region), for example all 16 German states ("bavaria", "bayern", "بافاريا", "north rhine-westphalia", "nordrhein-westfalen", ...);
- its largest cities, about 10 ("berlin", "munich", "münchen", "ميونخ", ...).
Leave out the topic itself and its aliases. For any topic that is not a place, return [].

Return JSON: {"type": "...", "aliases": [...], "match_terms": [...]}.`;

export type TopicClassification = { type: TopicType; aliases: string[]; matchTerms: string[] };

/** Claude's classification; null when Claude is unavailable, over budget or failed (not cached then). */
export async function classifyTopic(topic: string): Promise<TopicClassification | null> {
  if (!llmEnabled()) return null;
  try {
    const { data } = await structured({
      purpose: "topic_type",
      system: SYSTEM,
      user: `topic: ${topic}`,
      schema: TopicTypeSchema,
      maxTokens: 2000,
    });
    const aliases = [...new Set(data.aliases.map((a) => a.replace(/\s+/g, " ").trim().toLowerCase()))]
      .filter((a) => a && a !== topic)
      .slice(0, 6);
    // Terms under 3 characters ("de", "nrw" stays) would match too much text.
    const matchTerms = [...new Set(data.match_terms.map((a) => a.replace(/\s+/g, " ").trim().toLowerCase()))]
      .filter((a) => a.length >= 3 && a !== topic && !aliases.includes(a))
      .slice(0, MAX_MATCH_TERMS);
    return { type: data.type, aliases, matchTerms };
  } catch (err) {
    if (err instanceof BudgetExceededError || err instanceof LlmUnavailableError || err instanceof LlmOutputError) return null;
    log.warn({ err, topic }, "topic_type:classify_failed");
    return null;
  }
}
