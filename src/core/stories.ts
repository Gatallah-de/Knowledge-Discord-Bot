// src/core/stories.ts: a topic's items grouped into stories.
//
// Two kinds of grouping:
// - copies of the same URL across sources were already linked by enrichment (duplicate_of);
// - different articles about the same event ("React 20 ships a compiler" on HN, "React
//   Compiler on by default" on DEV) are grouped here by embedding similarity.
// Same-story pairs score 0.57–0.82 with all-MiniLM-L6-v2, merely related ones 0.26–0.43.
import type { WindowOpt } from "../config/env.js";
import { pool } from "../db/pg.js";
import { findTopItemsPaged, type Item } from "../db/items.js";
import { cosine } from "../embed/embedder.js";

export const STORY_SIMILARITY = 0.55;
const MAX_MEMBERS = 5;

export type StoryItem = Item & { vec: number[] | null; copy_sources: string[] };
export type Story = { lead: StoryItem; members: StoryItem[] };

/** Greedy grouping in score order: an item joins the story it is most similar to, if close enough. */
export function clusterStories(items: StoryItem[], threshold = STORY_SIMILARITY): Story[] {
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
          if (sim >= bestSim) {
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
  return clusterStories(await withCopies(items));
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
