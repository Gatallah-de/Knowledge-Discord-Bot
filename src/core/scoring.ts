import { pool } from "../db/pg.js";
import { sourcesConfig } from "../config/index.js";

/**
 * Scoring weights come from YAML (config/sources.yml → sourcesConfig.weights).
 * We validate and fall back to sane defaults if anything is missing.
 */
const DEFAULTS = { recency: 0.5, engagement: 0.4, crossSource: 0.1 } as const;

function validateWeights(w: any) {
  const num = (x: any) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
  const recency = num(w?.recency) ?? DEFAULTS.recency;
  const engagement = num(w?.engagement) ?? DEFAULTS.engagement;
  const crossSource = num(w?.crossSource) ?? DEFAULTS.crossSource;

  // Normalize to sum≈1 to avoid runaway weights if YAML is off.
  const sum = recency + engagement + crossSource;
  return sum > 0
    ? { recency: recency / sum, engagement: engagement / sum, crossSource: crossSource / sum }
    : { ...DEFAULTS };
}

let W = validateWeights(sourcesConfig?.weights);

/** Optional: call if you hot-reload config elsewhere */
export function refreshScoringWeights() {
  W = validateWeights(sourcesConfig?.weights);
}

/* ----------------------------- Helpers ----------------------------- */

function recencyFactor(publishedISO?: string | null) {
  if (!publishedISO) return 0.5; // unknown date → neutral
  const ageHours = Math.max(0, (Date.now() - new Date(publishedISO).getTime()) / 3.6e6);
  // half-life in hours (24h by default)
  const HALF_LIFE_H = 24;
  // Exponential decay to [0..1]
  return Math.pow(0.5, ageHours / HALF_LIFE_H);
}

function engagementFactor(source: string | null | undefined, engagement?: any) {
  const s = (source ?? "").toLowerCase();
  if (!engagement || typeof engagement !== "object") return 0;

  // Per-source rough caps (map to [0..1])
  if (s === "github" && Number.isFinite(engagement.stars)) {
    return Math.min(1, Number(engagement.stars) / 2000); // ~2k★ tops out
  }
  if ((s === "hn" || s === "hackernews") && Number.isFinite(engagement.score)) {
    return Math.min(1, Number(engagement.score) / 500); // ~500 points tops out
  }
  if (s === "reddit" && Number.isFinite(engagement.upvotes)) {
    return Math.min(1, Number(engagement.upvotes) / 5000); // ~5k upvotes tops out
  }
  // gnews / general web often lacks structured engagement
  return 0;
}

/* ------------------------ Core scoring logic ----------------------- */

/**
 * Compute a per-item score from:
 *  - recency (exponential decay),
 *  - source-specific engagement,
 *  - cross-source signal (how many distinct sources share the same canonical URL).
 *
 * Writes the score back to the DB.
 */
export async function rescoreItemById(itemId: string): Promise<void> {
  // Select only fields we actually need (avoid SELECT *)
  const { rows, rowCount } = await pool.query<{
    id: string;
    source: string | null;
    published_at: string | null;
    canonical_url: string | null;
    engagement: any;
  }>(
    `SELECT id, source, published_at, canonical_url, engagement
     FROM items
     WHERE id = $1
     LIMIT 1`,
    [itemId],
  );
  if (!rowCount) return;

  const it = rows[0];

  const r = recencyFactor(it.published_at);
  const e = engagementFactor(it.source, it.engagement);

  // Count distinct sources sharing the canonical URL.
  // We treat the "primary" rows (duplicate_of IS NULL) plus any rows explicitly
  // marked as duplicates of THIS item. This avoids double-counting other primaries.
  const { rows: crossRows } = await pool.query<{ n: string }>(
    `
    SELECT COUNT(DISTINCT source)::int AS n
    FROM items
    WHERE canonical_url IS NOT NULL
      AND LOWER(canonical_url) = LOWER($1)
      AND (duplicate_of IS NULL OR duplicate_of = $2)
    `,
    [it.canonical_url ?? "", it.id],
  );
  const n = Number(crossRows[0]?.n ?? 1);
  // Map n=1 → 0, n=2 → ~0.33, n>=4 → 1.0
  const cross = Math.min(1, Math.max(0, (n - 1) / 3));

  const score = W.recency * r + W.engagement * e + W.crossSource * cross;

  await pool.query(`UPDATE items SET score = $2, updated_at = now() WHERE id = $1`, [it.id, score]);
}

/**
 * Rescore a recent sliding window (default = last 168h / 7d).
 * Returns the number of rows processed.
 */
export async function rescoreRecent(hours = 168, limit = 500): Promise<number> {
  // Target only columns we need to compute score; then update each.
  const { rows } = await pool.query<{ id: string }>(
    `
    SELECT id
    FROM items
    WHERE published_at IS NULL
       OR published_at >= now() - ($1 || ' hours')::interval
    ORDER BY published_at DESC NULLS LAST, created_at DESC
    LIMIT $2
    `,
    [String(hours), limit],
  );

  for (const r of rows) {
    await rescoreItemById(r.id);
  }
  return rows.length;
}
