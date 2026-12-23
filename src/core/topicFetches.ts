// src/core/topicFetches.ts: when each topic was last fetched with all of its type's sources.
//
// Followed topics are prefetched every PREFETCH_EVERY_HOURS (src/workers/maintenanceWorker.ts),
// so their items are fetched and analyzed before anyone asks. /digest serves a topic fetched
// within that interval straight from stored items; Refresh still fetches and waits.
import { env, type WindowOpt } from "../config/env.js";
import { pool } from "../db/pg.js";

/** How long a fetch counts as fresh: the prefetch interval plus slack for a slow run. */
export function freshForMs(): number {
  return env.PREFETCH_EVERY_HOURS > 0 ? env.PREFETCH_EVERY_HOURS * 3_600_000 + 30 * 60_000 : env.INGEST_MIN_INTERVAL_SECONDS * 1000;
}

export async function recordFetch(topic: string, window: WindowOpt): Promise<void> {
  await pool.query(
    `INSERT INTO topic_fetches (topic, time_window, fetched_at) VALUES ($1, $2, now())
     ON CONFLICT (topic, time_window) DO UPDATE SET fetched_at = now()`,
    [topic, window],
  );
}

/** When the topic was last fetched for exactly this window (sources search per window), or null. */
export async function lastFetch(topic: string, window: WindowOpt): Promise<Date | null> {
  const { rows } = await pool.query<{ fetched_at: Date }>("SELECT fetched_at FROM topic_fetches WHERE topic = $1 AND time_window = $2", [
    topic,
    window,
  ]);
  return rows[0]?.fetched_at ?? null;
}

export function isFresh(at: Date | null, now = Date.now()): boolean {
  return at !== null && now - at.getTime() < freshForMs();
}

/** "12 min ago", "3 h ago": for digest footers. */
export function fetchedAgo(at: Date, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - at.getTime()) / 60_000));
  return min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
}
