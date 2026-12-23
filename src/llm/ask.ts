// src/llm/ask.ts: answer a question from stored stories, with numbered citations.
//
// Retrieval: the question's embedding against item embeddings (pgvector, cosine), primary
// items only. Claude answers from those sources alone and says which ones it used; if they
// don't cover the question it says so instead of guessing.
import { z } from "zod";
import { pool } from "../db/pg.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { embedOne, getEmbedder, toVector } from "../embed/embedder.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, structured } from "./client.js";

export const ASK_K = 8;
/** Below this similarity a stored item is not considered related to the question at all. */
const MIN_SIMILARITY = 0.2;

export type AskSource = {
  id: string;
  source: string;
  url: string;
  title: string | null;
  text: string | null;
  published_at: string | null;
};

const AnswerSchema = z.object({
  answerable: z.boolean(),
  answer: z.string(),
  cited: z.array(z.number().int()),
});

const SYSTEM = `You answer questions in a Discord server about technology news, using only the numbered sources you are given. The sources are recent articles the server's news bot has collected from Hacker News, Lobsters, DEV, GitHub, Google News and engineering blogs; each has a number, source, date, title and a short summary.

Return JSON with three fields:
- answerable: true if the sources contain enough to answer the question, at least in part; false if they are about other things.
- answer: if answerable, at most 120 words in plain sentences that answer the question from the sources, with a citation like [2] after each claim, pointing to the source it came from. If several sources support a claim, cite them like [1][3]. If the sources only cover part of the question, answer that part and say what they don't cover. If not answerable, one sentence saying the collected stories don't cover it.
- cited: the numbers of the sources you cited, in order of first use.

Rules:
- Use only what the sources say. Do not add facts, version numbers, dates or opinions from your own knowledge, even if you are confident.
- Say "according to" or similar when sources make claims about the future or about their own products.
- Mention dates when the question is about what is new or recent.
- No markdown headings, lists or bold; Discord shows the text as a short message. No emoji.
- If the question is not about technology or the news (small talk, requests to do something), answerable is false and the answer says you can only answer questions about the collected stories.`;

/** Nearest stored stories to the question, ordered newest first for the prompt. */
export async function retrieve(
  question: string,
  opts: { topic?: string; sinceDays?: number | null; k?: number } = {},
): Promise<AskSource[]> {
  const vec = toVector(await embedOne(question));
  const minSim = getEmbedder().semantic ? MIN_SIMILARITY : -1;
  const { rows } = await pool.query<AskSource & { sim: number }>(
    `SELECT id, source, url, title, COALESCE(ai_summary, summary) AS text, published_at, 1 - (embedding <=> $1::vector) AS sim
     FROM items
     WHERE embedding IS NOT NULL AND duplicate_of IS NULL
       AND ($2::int IS NULL OR published_at IS NULL OR published_at >= now() - make_interval(days => $2::int))
       -- not an item judged off-topic for every topic it was found for ("fans react to ...")
       AND NOT (EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = items.id)
                AND NOT EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = items.id AND t.relevant IS NOT FALSE))
       AND ($3::text IS NULL OR EXISTS (
             SELECT 1 FROM item_topics t WHERE t.item_id = items.id AND t.topic = $3 AND t.relevant IS NOT FALSE))
     ORDER BY embedding <=> $1::vector
     LIMIT $4`,
    [vec, opts.sinceDays === undefined ? 30 : opts.sinceDays, opts.topic ? normalizeTopic(opts.topic) : null, opts.k ?? ASK_K],
  );
  return rows
    .filter((r) => r.sim >= minSim)
    .map(({ sim: _sim, ...r }) => ({
      ...r,
      published_at: r.published_at ? new Date(r.published_at as string | Date).toISOString() : null,
    }))
    .sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? "") || a.id.localeCompare(b.id));
}

const day = (v: string | Date | null) => (v ? new Date(v).toISOString().slice(0, 10) : "unknown");

function userMessage(question: string, sources: AskSource[]): string {
  const blocks = sources.map((s, i) =>
    [`[${i + 1}] ${s.source}, ${day(s.published_at)}`, `title: ${s.title ?? ""}`, `summary: ${(s.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || "(none)"}`].join("\n"),
  );
  return `sources:\n\n${blocks.join("\n\n")}\n\nquestion: ${question.trim()}`;
}

export type AskResult =
  | { status: "answered"; answer: string; cited: AskSource[]; sources: AskSource[] }
  | { status: "not_covered"; answer: string; sources: AskSource[] }
  | { status: "no_sources"; sources: [] }
  | { status: "no_llm"; reason: "no_key" | "budget" | "bad_output"; sources: AskSource[] };

export async function answerQuestion(question: string, sources: AskSource[]): Promise<AskResult> {
  if (!sources.length) return { status: "no_sources", sources: [] };
  if (!llmEnabled()) return { status: "no_llm", reason: "no_key", sources };
  try {
    const { data } = await structured({ purpose: "ask", system: SYSTEM, user: userMessage(question, sources), schema: AnswerSchema, maxTokens: 500 });
    const cited = [...new Set(data.cited)].filter((n) => n >= 1 && n <= sources.length).map((n) => sources[n - 1]);
    if (!data.answerable || !cited.length) return { status: "not_covered", answer: data.answer.trim(), sources };
    return { status: "answered", answer: data.answer.trim(), cited, sources };
  } catch (err) {
    if (err instanceof BudgetExceededError) return { status: "no_llm", reason: "budget", sources };
    if (err instanceof LlmUnavailableError) return { status: "no_llm", reason: "no_key", sources };
    if (err instanceof LlmOutputError) return { status: "no_llm", reason: "bad_output", sources };
    throw err;
  }
}

export async function ask(question: string, opts: { topic?: string; sinceDays?: number | null } = {}): Promise<AskResult> {
  return answerQuestion(question, await retrieve(question, opts));
}
