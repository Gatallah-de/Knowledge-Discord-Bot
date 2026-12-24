// src/llm/analyze.ts: summary, entities and technologies for one news item, by Claude.
//
// Results are cached in item_analyses by (content hash, prompt version): an item is sent to
// Claude at most once per version of this prompt, however often it is ingested or enriched.
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";

/** Bump when SYSTEM or the schema changes: items are then re-analyzed once. */
export const ANALYZE_PROMPT_VERSION = "analyze-v3";

export const ENTITY_TYPES = ["TECH", "PRODUCT", "ORG", "PERSON", "PROJECT", "EVENT", "PLACE"] as const;

export const AnalysisSchema = z.object({
  summary: z.string(),
  entities: z.array(z.object({ text: z.string(), type: z.enum(ENTITY_TYPES), aliases: z.array(z.string()) })),
  technologies: z.array(z.string()),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

const SYSTEM = `You analyze items from news feeds (technology sources such as Hacker News, Lobsters, DEV, GitHub and engineering blogs, and general, gaming and science news from Google News and news sites) for a Discord bot that builds topic digests and an entity graph.

For each item you receive its source, title, URL, its publisher when known, and, when available, the text the source provides. Return JSON with three fields.

summary: one or two plain sentences, at most 45 words, saying what the item is about: what happened, what was announced or found, or what it offers. Describe the item itself, for any reader: never comment on whether it is about technology, relevant or interesting, or on what it lacks (never "It has no technology content" or "of limited interest to developers"). Use only what the item says; never invent version numbers, dates, benchmarks or quotes. If there is too little text to say more than the title, restate the title as a sentence. No marketing tone, no "This article".

entities: the named things the item is about, each with a type:
- TECH: languages, frameworks, libraries, runtimes, protocols, standards, databases (React, Rust, WebAssembly, PostgreSQL, HTTP/3, Kubernetes).
- PRODUCT: commercial products and services (GitHub Copilot, AWS Lambda, iPhone).
- ORG: companies, foundations, agencies, communities (Google, the Rust Foundation, CNCF).
- PERSON: people named in the item.
- PROJECT: open-source repositories or tools that are not well-known technologies (a repo name on GitHub).
- EVENT: conferences, releases treated as events, incidents (KubeCon, the CrowdStrike outage).
- PLACE: countries, cities, regions, when relevant.
Use the canonical spelling and casing (WebAssembly, not webassembly or WASM; Node.js; PostgreSQL). Merge duplicates. Leave out generic words (software, update, developer, release, tutorial, guide, performance), the source itself (Hacker News, DEV), the publisher or news outlet carrying the item (Deutsche Welle, tagesschau, 11Alive.com), news agencies it cites (Reuters, AP, dpa, Anadolu Agency) and the author of a blog post, unless the item is about them. At most 12 entities; most items have 2 to 6.
Each entity has aliases: the other names the same thing is commonly known by, such as its abbreviation or full name, or its name in the item's language (Alternative for Germany: ["AfD", "Alternative für Deutschland"]; Deutsche Welle: ["DW"]; Kubernetes: ["K8s"]). Only well-established names for exactly this thing, never a related or broader one; most entities have none ([]).

technologies: lowercase names of the software technologies the item is substantially about, for topic matching: "react", "rust", "kubernetes", "postgresql", "webassembly", "python", "go". Include a technology only if the item is about it, not if it is mentioned in passing. Ordinary words that happen to share a name do not count: "markets react to rate cuts" is not about react, "rust on old cars" is not about rust, a python snake is not about python. If the item is not about software at all, return an empty list.

Example input:
source: hn
title: Show HN: A tiny WebAssembly runtime written in Rust
url: https://github.com/user1/wasmlet
text: wasmlet runs WASI modules in under 1 MB of memory. Built for embedded Linux boards.

Example output:
{"summary":"wasmlet is a small WebAssembly runtime written in Rust that runs WASI modules in under 1 MB of memory, aimed at embedded Linux boards.","entities":[{"text":"wasmlet","type":"PROJECT","aliases":[]},{"text":"WebAssembly","type":"TECH","aliases":["Wasm"]},{"text":"Rust","type":"TECH","aliases":[]},{"text":"WASI","type":"TECH","aliases":["WebAssembly System Interface"]}],"technologies":["webassembly","rust","wasi"]}`;

/** lang: the feed's language (sources.yml), when it isn't English. */
export type AnalyzeInput = { source: string; title: string | null; url: string; summary: string | null; lang?: string | null; publisher?: string | null };

const LANGUAGES: Record<string, string> = { de: "German", ar: "Arabic", fr: "French", es: "Spanish" };

export function userMessage(i: AnalyzeInput): string {
  const text = (i.summary ?? "").replace(/\s+/g, " ").trim().slice(0, 1500);
  const lines = [`source: ${i.source}`, ...(i.publisher ? [`publisher: ${i.publisher}`] : []), `title: ${i.title ?? ""}`, `url: ${i.url}`, text ? `text: ${text}` : "text: (none)"];
  // Digests are in English: an item in another language is summarized in English, and its
  // entities get their usual English names, so they match topics and the graph. English
  // items send exactly the request they always did (and hit the same cache entries).
  if (i.lang && i.lang !== "en") {
    lines.push(`note: the item is in ${LANGUAGES[i.lang] ?? i.lang}; write the summary in English and give entities their usual English names.`);
  }
  return lines.join("\n");
}

function clean(a: Analysis): Analysis {
  const seen = new Set<string>();
  const entities = a.entities
    .map((e) => ({ text: e.text.trim(), type: e.type, aliases: [...new Set((e.aliases ?? []).map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== e.text.trim().toLowerCase()))] }))
    .filter((e) => e.text && !seen.has(e.text.toLowerCase()) && seen.add(e.text.toLowerCase()))
    .slice(0, 12);
  const technologies = [...new Set(a.technologies.map((t) => t.trim().toLowerCase()).filter(Boolean))];
  return { summary: a.summary.trim(), entities, technologies };
}

export type AnalyzeOutcome =
  | { status: "cached" | "analyzed"; analysis: Analysis }
  | { status: "skipped"; reason: "no_key" | "budget" | "bad_output" };

/** Analysis for this content: from the cache, else from Claude; "skipped" means use the fallback. */
export async function analyzeContent(contentHash: string, input: AnalyzeInput): Promise<AnalyzeOutcome> {
  const cached = await pool.query<{ result: Analysis }>(
    "SELECT result FROM item_analyses WHERE content_hash = $1 AND prompt_version = $2",
    [contentHash, ANALYZE_PROMPT_VERSION],
  );
  if (cached.rows[0]) return { status: "cached", analysis: cached.rows[0].result };
  if (!llmEnabled()) return { status: "skipped", reason: "no_key" };

  try {
    const { data } = await structured({
      purpose: "analyze",
      system: SYSTEM,
      user: userMessage(input),
      schema: AnalysisSchema,
      maxTokens: 600,
    });
    const analysis = clean(data);
    await pool.query(
      `INSERT INTO item_analyses (content_hash, prompt_version, model, result) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [contentHash, ANALYZE_PROMPT_VERSION, llmModel(), JSON.stringify(analysis)],
    );
    return { status: "analyzed", analysis };
  } catch (err) {
    if (err instanceof BudgetExceededError) return { status: "skipped", reason: "budget" };
    if (err instanceof LlmUnavailableError) return { status: "skipped", reason: "no_key" };
    if (err instanceof LlmOutputError) return { status: "skipped", reason: "bad_output" };
    throw err; // API/network errors: let the job retry
  }
}
