// src/llm/storySummary.ts: one summary for a story covered by several articles.
//
// Cached in story_summaries by the members' content hashes (sorted) and the prompt version: a
// digest page shown again, refreshed or posted to a followed channel costs nothing extra.
// Single-article stories use the item's own summary from analysis and never come here.
import { createHash } from "node:crypto";
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";

export const STORY_PROMPT_VERSION = "story-v1";

const StorySchema = z.object({ summary: z.string() });

const SYSTEM = `You write the summary line for one story in a technology news digest posted to Discord.

A story is a group of articles from different sources (Hacker News, Lobsters, DEV, GitHub, Google News, engineering blogs) that cover the same event, release or project. You receive the digest's topic and, for each article, its source, title and the short summary or text the source provides.

Return JSON with one field, summary: two sentences at most, 50 words at most, that say what happened and, if the articles say so, why it matters to developers working with the topic.

Rules:
- Combine what the articles say; do not summarize them one by one, and do not mention the sources or how many articles there are.
- Use only facts present in the articles. Never invent version numbers, dates, benchmark figures, quotes or reactions. If the articles disagree, say what they agree on.
- Plain, neutral wording. No hype, no "exciting", no "This story", no emoji, no markdown.
- If an article does not seem to be about the same thing as the others, ignore it.
- Keep product and technology names in their canonical spelling (WebAssembly, Node.js, PostgreSQL).`;

export type StoryArticle = { source: string; title: string | null; text: string | null; contentHash: string };

export function storyKey(articles: StoryArticle[]): string {
  const parts = articles.map((a) => a.contentHash).sort();
  return createHash("sha256").update(`${STORY_PROMPT_VERSION}\n${parts.join("\n")}`).digest("hex");
}

function userMessage(topic: string, articles: StoryArticle[]): string {
  const lines = [`topic: ${topic}`, ""];
  articles.forEach((a, i) => {
    const text = (a.text ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
    lines.push(`article ${i + 1}`, `source: ${a.source}`, `title: ${a.title ?? ""}`, `text: ${text || "(none)"}`, "");
  });
  return lines.join("\n").trim();
}

/** The story's summary, from the cache or Claude; null when Claude is unavailable or over budget. */
export async function summarizeStory(topic: string, articles: StoryArticle[]): Promise<string | null> {
  const key = storyKey(articles);
  const cached = await pool.query<{ summary: string }>("SELECT summary FROM story_summaries WHERE key = $1", [key]);
  if (cached.rows[0]) return cached.rows[0].summary;
  if (!llmEnabled()) return null;
  try {
    const { data } = await structured({
      purpose: "story_summary",
      system: SYSTEM,
      user: userMessage(topic, articles),
      schema: StorySchema,
      maxTokens: 300,
    });
    const summary = data.summary.trim();
    await pool.query(
      "INSERT INTO story_summaries (key, model, summary) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING",
      [key, llmModel(), summary],
    );
    return summary;
  } catch (err) {
    if (err instanceof BudgetExceededError || err instanceof LlmUnavailableError || err instanceof LlmOutputError) return null;
    throw err;
  }
}
