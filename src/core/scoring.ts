import { pool } from "../db/pg.js";
import { sourcesConfig } from "../config/index.js";
import { engagementFactor } from "./engagement.js";

/**
 * Scoring weights come from YAML (config/sources.yml → sourcesConfig.weights).
 * We validate and fall back to sane defaults if anything is missing.
 */
const DEFAULTS = { recency: 0.5, engagement: 0.4, crossSource: 0.1 } as const;

type Weights = { recency: number; engagement: number; crossSource: number };

function validateWeights(w: Partial<Weights> | undefined): Weights {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  const recency = num(w?.recency) ?? DEFAULTS.recency;
  const engagement = num(w?.engagement) ?? DEFAULTS.engagement;
  const crossSource = num(w?.crossSource) ?? DEFAULTS.crossSource;

  // Normalize to sum≈1 to avoid runaway weights if YAML is off.
  const sum = recency + engagement + crossSource;
  return sum > 0
    ? { recency: recency / sum, engagement: engagement / sum, crossSource: crossSource / sum }
    : { ...DEFAULTS };
}

const W = validateWeights(sourcesConfig?.weights);

/** Recency half-life. Scores decay with time, so they are refreshed on a schedule. */
const HALF_LIFE_H = 24;

export function recencyFactor(published: string | Date | null | undefined, now = new Date()): number {
  if (!published) return 0.5; // unknown date → neutral
  const ageHours = Math.max(0, (now.getTime() - new Date(published).getTime()) / 3.6e6);
  return Math.pow(0.5, ageHours / HALF_LIFE_H);
}

/** Distinct sources carrying a story → [0..1]: 1 → 0, 2 → 0.33, ≥4 → 1. */
export function crossSourceFactor(distinctSources: number): number {
  return Math.min(1, Math.max(0, (distinctSources - 1) / 3));
}

export type ScoreDetails = {
  recency: number;
  engagement: number;
  crossSource: number;
  sources: string[];
  scoredAt: string;
};

type Copy = { source: string; published_at: string | Date | null; engagement: Record<string, unknown> };

/**
 * Score a story from all its copies (the primary and its duplicates): recency of the
 * earliest copy, the best engagement of any copy, and how many sources carry it.
 */
export function scoreStory(copies: Copy[], now = new Date()): { score: number; details: ScoreDetails } {
  const times = copies.filter((c) => c.published_at).map((c) => new Date(c.published_at!).getTime());
  const earliest = times.length ? new Date(Math.min(...times)) : null;
  const sources = [...new Set(copies.map((c) => c.source))].sort();

  const recency = recencyFactor(earliest, now);
  const engagement = Math.max(0, ...copies.map((c) => engagementFactor(c.source, c.engagement)));
  const crossSource = crossSourceFactor(sources.length);
  const score = W.recency * recency + W.engagement * engagement + W.crossSource * crossSource;
  return { score, details: { recency, engagement, crossSource, sources, scoredAt: now.toISOString() } };
}

/**
 * Recompute the score of the story an item belongs to. A duplicate's story is scored
 * on its primary; duplicates themselves carry no score (they are never listed).
 */
export async function rescoreItemById(itemId: string, now = new Date()): Promise<void> {
  const { rows } = await pool.query<{ primary_id: string }>(
    "SELECT COALESCE(duplicate_of, id) AS primary_id FROM items WHERE id = $1",
    [itemId],
  );
  if (!rows[0]) return;
  const primaryId = rows[0].primary_id;
  if (primaryId !== itemId) {
    await pool.query("UPDATE items SET score = NULL, score_details = '{}' WHERE id = $1", [itemId]);
  }

  const { rows: copies } = await pool.query<Copy>(
    "SELECT source, published_at, engagement FROM items WHERE id = $1 OR duplicate_of = $1",
    [primaryId],
  );
  const { score, details } = scoreStory(copies, now);
  await pool.query("UPDATE items SET score = $2, score_details = $3::jsonb WHERE id = $1", [
    primaryId,
    score,
    JSON.stringify(details),
  ]);
}

/**
 * Rescore every primary item published within the last `hours`, in pages.
 * Returns the number of items rescored.
 */
export async function rescoreRecent(hours = 168, pageSize = 500, now = new Date()): Promise<number> {
  let done = 0;
  let after = "";
  for (;;) {
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM items
       WHERE duplicate_of IS NULL
         AND (published_at IS NULL OR published_at >= $1::timestamptz - ($2 || ' hours')::interval)
         AND id > $3
       ORDER BY id
       LIMIT $4`,
      [now.toISOString(), String(hours), after, pageSize],
    );
    for (const r of rows) await rescoreItemById(r.id, now);
    done += rows.length;
    if (rows.length < pageSize) return done;
    after = rows[rows.length - 1].id;
  }
}
