// src/core/stories.ts: a topic's items grouped into stories.
//
// Two kinds of grouping:
// - copies of the same URL across sources were already linked by enrichment (duplicate_of);
// - different articles about the same event ("React 20 ships a compiler" on HN, "React
//   Compiler on by default" on DEV) are grouped here by embedding similarity.
// Same-story pairs score 0.57–0.82 with all-MiniLM-L6-v2, merely related ones 0.26–0.43; but
// two different events of one kind can score as high ("Germany names U-18 women's roster" and
// "Germany announces World Juniors roster": 0.57). So below SAME_WORDING, two articles also have
// to share something they are specifically about, or Claude has to say they cover the same event
// (sameStory, decideAmbiguous).
import type { WindowOpt } from "../config/env.js";
import { pool } from "../db/pg.js";
import { findTopItemsPaged, type Item } from "../db/items.js";
import { cosine } from "../embed/embedder.js";
import { resolveTopic, type TopicInfo } from "./topicType.js";
import { cachedSameEvent, sameEvent, type EventArticle } from "../llm/sameEvent.js";

export const STORY_SIMILARITY = 0.55;
/** At or above this, two articles are worded alike (copies, syndicated text): one story. */
export const SAME_WORDING = 0.8;
const MAX_MEMBERS = 5;
/** New same-event questions to Claude per grouping, at most; pairs past it stay apart. */
export const MAX_EVENT_CHECKS = 30;

export type StoryItem = Item & { vec: number[] | null; copy_sources: string[] };
export type Story = { lead: StoryItem; members: StoryItem[] };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Names that say nothing about which event an item covers: the topic, its other names and match terms. */
export function topicExclusions(t: Pick<TopicInfo, "topic" | "aliases" | "matchTerms">): Set<string> {
  return new Set([t.topic, ...t.aliases, ...t.matchTerms].map(norm).filter(Boolean));
}

/**
 * What an item is specifically about, for telling events apart: Claude's entities, minus
 * places (an event's setting, shared by unrelated news), the topic's own names and the item's
 * publisher. null when Claude didn't analyze the item.
 */
export function storyEntities(item: Pick<StoryItem, "analysis_source" | "entities" | "author" | "raw">, exclude: Set<string>): Set<string> | null {
  if (item.analysis_source !== "llm" || !Array.isArray(item.entities)) return null;
  const publishers = [item.author, (item.raw as { feed?: string } | null)?.feed].filter((p): p is string => !!p).map(norm);
  return new Set(
    item.entities
      .filter((e) => e.type !== "PLACE")
      .map((e) => norm(e.text))
      .filter((t) => t && !exclude.has(t) && !publishers.includes(t)),
  );
}

type Pairable = Pick<StoryItem, "analysis_source" | "entities" | "author" | "raw">;

function shareSpecific(a: Pairable, b: Pairable, exclude: Set<string>): boolean | null {
  const ea = storyEntities(a, exclude);
  const eb = storyEntities(b, exclude);
  if (!ea || !eb) return null;
  for (const e of ea) if (eb.has(e)) return true;
  return false;
}

/** Whether this pair needs Claude's same-event answer: similar but not alike, both analyzed, nothing specific in common. */
export function needsEventCheck(a: Pairable, b: Pairable, similarity: number, exclude: Set<string>, threshold = STORY_SIMILARITY): boolean {
  return similarity >= threshold && similarity < SAME_WORDING && shareSpecific(a, b, exclude) === false;
}

/**
 * Whether two articles at this similarity are the same story: alike enough in wording, or
 * similar and about something specific in common, or similar and, says Claude (`decided`), about
 * the same event. Articles Claude didn't analyze go by similarity alone; without an answer from
 * Claude, a pair stays apart.
 */
export function sameStory(
  a: Pairable,
  b: Pairable,
  similarity: number,
  exclude: Set<string> = new Set(),
  threshold = STORY_SIMILARITY,
  decided?: boolean,
): boolean {
  if (similarity < threshold) return false;
  if (similarity >= SAME_WORDING) return true;
  const shared = shareSpecific(a, b, exclude);
  if (shared === null || shared) return true;
  return decided ?? false;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const eventArticle = (i: StoryItem): EventArticle => ({ hash: i.content_hash ?? i.id, source: i.source, title: i.title, text: i.ai_summary ?? i.summary });

/**
 * Claude's same-event answers for the pairs grouping can't decide alone (needsEventCheck), by
 * pair of item ids. Cached answers are used for every pair; new questions are asked for the
 * most similar pairs first, at most `maxCalls`.
 */
export async function decideAmbiguous(items: StoryItem[], exclude: Set<string>, maxCalls = MAX_EVENT_CHECKS): Promise<Map<string, boolean>> {
  const pairs: Array<{ a: StoryItem; b: StoryItem; sim: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (!a.vec) continue;
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (!b.vec) continue;
      const sim = cosine(a.vec, b.vec);
      if (needsEventCheck(a, b, sim, exclude)) pairs.push({ a, b, sim });
    }
  }
  pairs.sort((x, y) => y.sim - x.sim);
  const decided = new Map<string, boolean>();
  const toAsk: typeof pairs = [];
  for (const p of pairs) {
    const c = await cachedSameEvent(eventArticle(p.a), eventArticle(p.b));
    if (c !== undefined) decided.set(pairKey(p.a.id, p.b.id), c);
    else if (toAsk.length < maxCalls) toAsk.push(p);
  }
  for (let k = 0; k < toAsk.length; k += 4) {
    await Promise.all(
      toAsk.slice(k, k + 4).map(async (p) => {
        const r = await sameEvent(eventArticle(p.a), eventArticle(p.b));
        if (r !== null) decided.set(pairKey(p.a.id, p.b.id), r);
      }),
    );
  }
  return decided;
}

/** Greedy grouping in score order: an item joins the story it is most similar to, if it is the same story. */
export function clusterStories(
  items: StoryItem[],
  threshold = STORY_SIMILARITY,
  exclude: Set<string> = new Set(),
  decided: Map<string, boolean> = new Map(),
): Story[] {
  const stories: Story[] = [];
  for (const item of items) {
    let best: Story | null = null;
    let bestSim = threshold;
    if (item.vec) {
      for (const s of stories) {
        if (s.members.length >= MAX_MEMBERS) continue;
        for (const m of s.members) {
          if (!m.vec) continue;
          const sim = cosine(item.vec, m.vec);
          if (sim >= bestSim && sameStory(item, m, sim, exclude, threshold, decided.get(pairKey(item.id, m.id)))) {
            bestSim = sim;
            best = s;
          }
        }
      }
    }
    if (best) best.members.push(item);
    else stories.push({ lead: item, members: [item] });
  }
  return stories;
}

/** Every source a story appeared on: its members and their cross-source copies. */
export function storySources(s: Story): string[] {
  return [...new Set(s.members.flatMap((m) => [m.source, ...m.copy_sources]))];
}

const parseVec = (v: string | null): number[] | null => (v ? (JSON.parse(v) as number[]) : null);

/** The topic's top items (up to `pool`), grouped into stories, best first. */
export async function loadStories(
  topic: string,
  sources: string[] | undefined,
  window: WindowOpt,
  poolSize = 60,
): Promise<Story[]> {
  const { items } = await findTopItemsPaged(topic, poolSize, 0, sources, window);
  const members = await withCopies(items);
  const exclude = topicExclusions(await resolveTopic(topic));
  return clusterStories(members, STORY_SIMILARITY, exclude, await decideAmbiguous(members, exclude));
}

/** Items as story members: their embedding, and the other sources that carried the same URL. */
async function withCopies(items: Item[]): Promise<StoryItem[]> {
  if (!items.length) return [];
  const copies = await pool.query<{ primary_id: string; sources: string[] }>(
    `SELECT duplicate_of AS primary_id, array_agg(DISTINCT source) AS sources
     FROM items WHERE duplicate_of = ANY($1) GROUP BY duplicate_of`,
    [items.map((i) => i.id)],
  );
  const copyMap = new Map(copies.rows.map((r) => [r.primary_id, r.sources]));
  return items.map((i) => ({ ...i, vec: parseVec(i.embedding), copy_sources: copyMap.get(i.id) ?? [] }));
}

/**
 * Stories exactly as grouped before (lead first), from their item ids: what a digest snapshot
 * showed, whatever was collected or judged since. Items deleted since are left out.
 */
export async function loadStoriesByIds(groups: string[][]): Promise<Story[]> {
  const ids = [...new Set(groups.flat())];
  if (!ids.length) return [];
  const { rows } = await pool.query<Item>("SELECT * FROM items WHERE id = ANY($1)", [ids]);
  const byId = new Map((await withCopies(rows)).map((i) => [i.id, i]));
  return groups
    .map((g) => g.map((id) => byId.get(id)).filter((i): i is StoryItem => !!i))
    .filter((members) => members.length > 0)
    .map((members) => ({ lead: members[0], members }));
}
