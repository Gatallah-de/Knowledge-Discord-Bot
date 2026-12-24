// src/llm/entitySummary.ts: what a topic's stories say about one entity, for /entity.
//
// Cached per entity, topic and window (entity_summaries). The cache entry remembers which
// stories it was written from; it is reused until that set changes.
import { createHash } from "node:crypto";
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";

export const ENTITY_PROMPT_VERSION = "entity-v1";
/** Stories sent to Claude, at most: the newest ones. */
export const ENTITY_SUMMARY_STORIES = 12;

const EntitySchema = z.object({ summary: z.string() });

export const ENTITY_SYSTEM = `You write the summary on an entity card in a Discord news bot. An entity is a person, organization, place, product, technology or event that the bot's stories mention.

You receive the entity's name, the topic of the stories, and up to 12 recent stories that mention the entity: for each, its source, title and the short summary or text the source provides.

Return JSON with one field, summary: two or three sentences, at most 70 words, saying what the stories say about this entity: what it did or announced, what happened to it, or how it figures in the news about the topic. If it is only mentioned in passing, say briefly in what context.

Rules:
- Use only facts present in the stories. Never invent numbers, dates, names, quotes or reactions.
- Combine the stories; do not summarize them one by one, and do not mention the sources or how many stories there are.
- Summarize; never comment. Do not say whether the entity is relevant, interesting or important.
- Plain, neutral wording. No hype, no emoji, no markdown. Keep names in their canonical spelling.`;

export type EntityStory = { id: string; source: string; title: string | null; text: string | null };

/** Which stories a summary was written from (and with which prompt). */
export function entityStoriesKey(stories: EntityStory[]): string {
  const ids = stories.map((s) => s.id).sort();
  return createHash("sha256").update(`${ENTITY_PROMPT_VERSION}\n${ids.join("\n")}`).digest("hex");
}

export function entityUserMessage(name: string, topic: string, stories: EntityStory[]): string {
  const lines = [`entity: ${name}`, `topic: ${topic}`, ""];
  stories.forEach((s, i) => {
    const text = (s.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    lines.push(`story ${i + 1}`, `source: ${s.source}`, `title: ${s.title ?? ""}`, `text: ${text || "(none)"}`, "");
  });
  return lines.join("\n").trim();
}

export type EntitySummary =
  | { status: "cached" | "written"; summary: string }
  | { status: "skipped"; reason: "no_key" | "budget" | "bad_output" | "no_stories" };

/** The summary for these stories (newest first): cached, else written by Claude and stored. */
export async function summarizeEntity(p: {
  entityId: string;
  name: string;
  topic: string;
  window: string;
  stories: EntityStory[];
}): Promise<EntitySummary> {
  const stories = p.stories.slice(0, ENTITY_SUMMARY_STORIES);
  if (!stories.length) return { status: "skipped", reason: "no_stories" };
  const key = entityStoriesKey(stories);
  const cached = await pool.query<{ summary: string }>(
    "SELECT summary FROM entity_summaries WHERE entity_id = $1 AND topic = $2 AND time_window = $3 AND stories_key = $4",
    [p.entityId, p.topic, p.window, key],
  );
  if (cached.rows[0]) return { status: "cached", summary: cached.rows[0].summary };
  if (!llmEnabled()) return { status: "skipped", reason: "no_key" };
  try {
    const { data } = await structured({
      purpose: "entity_summary",
      system: ENTITY_SYSTEM,
      user: entityUserMessage(p.name, p.topic, stories),
      schema: EntitySchema,
      maxTokens: 300,
    });
    const summary = data.summary.trim();
    await pool.query(
      `INSERT INTO entity_summaries (entity_id, topic, time_window, stories_key, prompt_version, model, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (entity_id, topic, time_window) DO UPDATE
       SET stories_key = EXCLUDED.stories_key, prompt_version = EXCLUDED.prompt_version, model = EXCLUDED.model,
           summary = EXCLUDED.summary, updated_at = now()`,
      [p.entityId, p.topic, p.window, key, ENTITY_PROMPT_VERSION, llmModel(), summary],
    );
    return { status: "written", summary };
  } catch (err) {
    if (err instanceof BudgetExceededError) return { status: "skipped", reason: "budget" };
    if (err instanceof LlmUnavailableError) return { status: "skipped", reason: "no_key" };
    if (err instanceof LlmOutputError) return { status: "skipped", reason: "bad_output" };
    throw err;
  }
}
