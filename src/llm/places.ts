// src/llm/places.ts: is a place inside a topic that is a country or region?
//
// For a topic like "germany", an item about Berlin or Saxony-Anhalt is about Germany, though
// it never names it. Whether a place lies inside a region isn't in the item's analysis, so
// Claude is asked, one place per call, and every answer is cached: a topic that isn't a region
// ("react") costs one call, ever; a region costs one call per distinct place.
import { z } from "zod";
import { pool } from "../db/pg.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";
import { log } from "../util/logger.js";

export const PLACES_PROMPT_VERSION = "places-v1";

const PlaceSchema = z.object({ topic_is_region: z.boolean(), place_inside: z.boolean() });

const SYSTEM = `You answer two yes/no questions for a news digest bot that decides whether an item about a place belongs in a topic's digest.

You receive a topic (what a user asked a digest for) and a place named in a news item.

topic_is_region: true if the topic is a geographic area that exists today: a country, state, province, region, city or similar ("germany", "bavaria", "texas", "the alps"). False for anything else: technologies, companies, people, events, products, and words that are only sometimes places ("react", "amazon" the company, "jordan" the person).

place_inside: true only if topic_is_region is true and the place lies inside that area today: its cities, towns, states, districts, landmarks, rivers, airports, ports. False for places that merely share the name ("New Germany, Minnesota" is not in Germany), for former states ("East Germany", "Prussia"), for things named after the region that are not places, and for areas larger than or overlapping the topic ("Europe" is not inside Germany).

Return JSON: {"topic_is_region": boolean, "place_inside": boolean}.

Example: topic "germany", place "Saxony-Anhalt" → {"topic_is_region":true,"place_inside":true}
Example: topic "germany", place "New Germany" → {"topic_is_region":true,"place_inside":false}
Example: topic "kubernetes", place "Berlin" → {"topic_is_region":false,"place_inside":false}`;

const normPlace = (p: string) => p.replace(/\s+/g, " ").trim().toLowerCase();

async function cachedRegion(topic: string): Promise<boolean | null> {
  const { rows } = await pool.query<{ is_region: boolean }>(
    "SELECT is_region FROM region_topics WHERE prompt_version = $1 AND topic = $2",
    [PLACES_PROMPT_VERSION, topic],
  );
  return rows[0]?.is_region ?? null;
}

/** Is the place inside the topic, a region? null when unknown (Claude unavailable or over budget). */
export async function placeInside(topicRaw: string, placeRaw: string): Promise<boolean | null> {
  const topic = normalizeTopic(topicRaw);
  const place = normPlace(placeRaw);
  if (!place || place === topic) return null;
  const region = await cachedRegion(topic);
  if (region === false) return false;
  const { rows } = await pool.query<{ inside: boolean }>(
    "SELECT inside FROM place_checks WHERE prompt_version = $1 AND region = $2 AND place = $3",
    [PLACES_PROMPT_VERSION, topic, place],
  );
  if (rows[0]) return rows[0].inside;
  if (!llmEnabled()) return null;
  try {
    const { data } = await structured({
      purpose: "place_check",
      system: SYSTEM,
      user: `topic: ${topic}\nplace: ${placeRaw.replace(/\s+/g, " ").trim()}`,
      schema: PlaceSchema,
      maxTokens: 60,
    });
    const model = llmModel();
    await pool.query(
      `INSERT INTO region_topics (prompt_version, topic, is_region, model) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [PLACES_PROMPT_VERSION, topic, data.topic_is_region, model],
    );
    if (!data.topic_is_region) return false;
    await pool.query(
      `INSERT INTO place_checks (prompt_version, region, place, inside, model) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [PLACES_PROMPT_VERSION, topic, place, data.place_inside, model],
    );
    return data.place_inside;
  } catch (err) {
    if (err instanceof BudgetExceededError || err instanceof LlmUnavailableError || err instanceof LlmOutputError) return null;
    log.warn({ err, topic, place }, "places:check_failed");
    return null;
  }
}

/** Does any PLACE entity of the item lie inside the topic (a region)? Stops at the first that does. */
export async function anyPlaceInside(topic: string, entities: Array<{ text: string; type: string }> | null | undefined): Promise<boolean> {
  const places = [...new Set((entities ?? []).filter((e) => e.type === "PLACE").map((e) => e.text))];
  for (const p of places) if ((await placeInside(topic, p)) === true) return true;
  return false;
}
