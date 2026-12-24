// src/llm/storySummary.ts: one summary for a story covered by several articles.
//
// Cached in story_summaries by the members' content hashes (sorted) and the prompt version: a
// digest page shown again, refreshed or posted to a followed channel costs nothing extra.
// Single-article stories use the item's own summary from analysis and never come here.
import { createHash } from "node:crypto";
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";
import { resolveTopic, type TopicType } from "../core/topicType.js";

export const STORY_PROMPT_VERSION = "story-v2";

const StorySchema = z.object({ summary: z.string() });

/** The digest's kind, its sources, and what a summary adds to what happened, per topic type. */
const FRAMING: Record<TopicType, { digest: string; sources: string; why: string }> = {
  tech: {
    digest: "a technology news digest",
    sources: "Hacker News, Lobsters, DEV, GitHub, Google News, engineering blogs",
    why: "and, if the articles say so, why it matters to developers working with the topic",
  },
  news: {
    digest: "a news digest",
    sources: "Google News and news sites such as Tagesschau, Deutsche Welle, BBC News and Al Jazeera",
    why: "and, if the articles say so, its context or consequences: who is affected, what happens next",
  },
  gaming: {
    digest: "a gaming news digest",
    sources: "Google News and gaming sites such as Eurogamer, PC Gamer and Rock Paper Shotgun",
    why: "and, if the articles say so, what it means for players: platforms, dates, prices",
  },
  science: {
    digest: "a science and space news digest",
    sources: "Google News and science sites such as Quanta Magazine, NASA and ScienceDaily",
    why: "and, if the articles say so, what was found or achieved and why it matters to the field",
  },
  other: {
    digest: "a news digest",
    sources: "Google News, Hacker News and other news sources",
    why: "and, if the articles say so, why it matters",
  },
};

/** The summary prompt for a topic of this type: neutral for anything but tech. */
export function storySystemPrompt(type: TopicType): string {
  const f = FRAMING[type];
  return `You write the summary line for one story in ${f.digest} posted to Discord.

A story is a group of articles from different sources (${f.sources}) that cover the same event, release or announcement. You receive the digest's topic and, for each article, its source, title and the short summary or text the source provides.

Return JSON with one field, summary: two sentences at most, 50 words at most, that say what happened ${f.why}.

Rules:
- Combine what the articles say; do not summarize them one by one, and do not mention the sources or how many articles there are.
- Use only facts present in the articles. Never invent numbers, dates, names, quotes or reactions. If the articles disagree, say what they agree on.
- Summarize the story; never comment on it. Do not say whether it is relevant to the topic, interesting or about technology, and do not say what the articles lack (never "Not a software story" or "Neither item contains technology content").
- Plain, neutral wording. No hype, no "exciting", no "This story", no emoji, no markdown.
- If an article does not seem to be about the same thing as the others, ignore it.
- Keep names in their canonical spelling (WebAssembly, Node.js, PostgreSQL, Baden-Württemberg).`;
}

export type StoryArticle = { source: string; title: string | null; text: string | null; contentHash: string };

/** Cache key: the prompt version, the topic's type (it picks the prompt) and the articles. */
export function storyKey(articles: StoryArticle[], type: TopicType = "tech"): string {
  const parts = articles.map((a) => a.contentHash).sort();
  return createHash("sha256").update(`${STORY_PROMPT_VERSION}:${type}\n${parts.join("\n")}`).digest("hex");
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
export async function summarizeStory(topic: string, articles: StoryArticle[], type?: TopicType): Promise<string | null> {
  const t = type ?? (await resolveTopic(topic)).type;
  const key = storyKey(articles, t);
  const cached = await pool.query<{ summary: string }>("SELECT summary FROM story_summaries WHERE key = $1", [key]);
  if (cached.rows[0]) return cached.rows[0].summary;
  if (!llmEnabled()) return null;
  try {
    const { data } = await structured({
      purpose: "story_summary",
      system: storySystemPrompt(t),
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
