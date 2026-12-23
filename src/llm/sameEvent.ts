// src/llm/sameEvent.ts: do two articles cover the same event?
//
// Story grouping asks this only for pairs whose embedding similarity is in between (same-story
// and different-event pairs both score there) and that share nothing specific in Claude's
// entities. Every answer is cached per pair of contents, so a pair is asked once.
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";
import { log } from "../util/logger.js";

export const SAME_EVENT_PROMPT_VERSION = "same-event-v1";

const SameSchema = z.object({ same_event: z.boolean() });

const SYSTEM = `You decide whether two news articles cover the same story, for a digest bot that groups articles into stories.

You receive two articles, each with its source, title and the short text the source provides.

same_event: true if both report on the same specific event, release, announcement, decision or finding, even when they are worded differently, written in different languages, or one adds details or analysis the other lacks. False if they are about different events, even of the same kind, about the same country, organization or product, or published on the same day: two different team rosters, two different elections, two releases of different products, a release and an unrelated tutorial.

Return JSON: {"same_event": boolean}.

Example: "React 20 ships a compiler" and "Notes on the React 20 release" → {"same_event":true}
Example: "Germany names U-18 women's team for the World Championship" and "Germany announces roster for the World Juniors" → {"same_event":false}`;

export type EventArticle = { hash: string; source: string; title: string | null; text: string | null };

const clip = (s: string | null, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const describe = (a: EventArticle) => `source: ${a.source}\ntitle: ${clip(a.title, 300)}\ntext: ${clip(a.text, 600)}`;

/** Cached answer for the pair, or undefined if it was never asked. */
export async function cachedSameEvent(a: EventArticle, b: EventArticle): Promise<boolean | undefined> {
  const [x, y] = [a.hash, b.hash].sort();
  const { rows } = await pool.query<{ same: boolean }>(
    "SELECT same FROM story_pair_checks WHERE prompt_version = $1 AND hash_a = $2 AND hash_b = $3",
    [SAME_EVENT_PROMPT_VERSION, x, y],
  );
  return rows[0]?.same;
}

/** Do the two articles cover the same event? null when unknown (Claude unavailable or over budget). */
export async function sameEvent(a: EventArticle, b: EventArticle): Promise<boolean | null> {
  if (a.hash === b.hash) return true;
  const cached = await cachedSameEvent(a, b);
  if (cached !== undefined) return cached;
  if (!llmEnabled()) return null;
  // Ask in a fixed order, so the request (and its recording) doesn't depend on the caller's.
  const [first, second] = a.hash < b.hash ? [a, b] : [b, a];
  try {
    const { data } = await structured({
      purpose: "same_event",
      system: SYSTEM,
      user: `Article 1\n${describe(first)}\n\nArticle 2\n${describe(second)}`,
      schema: SameSchema,
      maxTokens: 40,
    });
    await pool.query(
      `INSERT INTO story_pair_checks (prompt_version, hash_a, hash_b, same, model) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [SAME_EVENT_PROMPT_VERSION, first.hash, second.hash, data.same_event, llmModel()],
    );
    return data.same_event;
  } catch (err) {
    if (err instanceof BudgetExceededError || err instanceof LlmUnavailableError || err instanceof LlmOutputError) return null;
    log.warn({ err }, "same_event:check_failed");
    return null;
  }
}
