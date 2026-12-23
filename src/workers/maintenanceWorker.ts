// src/workers/maintenanceWorker.ts: periodic upkeep, driven by job schedulers.
import { env } from "../config/env.js";
import { rescoreRecent } from "../core/scoring.js";
import { GRAPH_WINDOW_DAYS } from "../core/graph.js";
import { pool } from "../db/pg.js";
import { enqueueEnrich, enqueueGraph, enqueueIngest } from "../queue/enqueue.js";
import { followedTopics } from "../core/subscriptions.js";
import { defaultSources } from "../config/index.js";
import { getQueue, makeWorker } from "../queue/client.js";
import { JOBS, type MaintenanceJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";

/** Covers the longest digest window (30d). */
const RESCORE_HOURS = 30 * 24;
export const RESCORE_SCHEDULER_ID = "maintenance:rescore";
const BACKFILL_BATCH = 200;

/**
 * Rescore recent stories, then queue graph rebuilds for topics seen within the graph
 * window, so stories that aged out of it stop counting. Followed topics are re-ingested, so
 * their daily posts (and /ask) work from fresh, analyzed items.
 */
export async function runMaintenance(
  job: MaintenanceJob,
): Promise<{ task: string; rescored: number; graphs: number; ingests: number; backfilled: number }> {
  const started = Date.now();
  const rescored = await rescoreRecent(job.hours ?? RESCORE_HOURS);
  const { rows } = await pool.query<{ topic: string }>(
    "SELECT DISTINCT topic FROM item_topics WHERE last_seen_at >= now() - ($1 || ' days')::interval",
    [String(GRAPH_WINDOW_DAYS)],
  );
  for (const r of rows) await enqueueGraph(r.topic);
  // Items from the last 30 days without an analysis or embedding (enriched before M3, or the
  // embedding failed): enrich them again, a batch per run. Analyses are cached, so a retry is free.
  const missing = await pool.query<{ id: string }>(
    `SELECT id FROM items WHERE (analysis_source IS NULL OR embedding IS NULL)
       AND created_at >= now() - interval '30 days' ORDER BY created_at DESC LIMIT ${BACKFILL_BATCH}`,
  );
  for (const r of missing.rows) await enqueueEnrich(r.id);
  const followed = await followedTopics();
  for (const topic of followed) await enqueueIngest({ topic, sources: defaultSources(), window: "24h" });
  const backfilled = missing.rows.length;
  log.info({ task: job.task, rescored, graphs: rows.length, ingests: followed.length, backfilled, ms: Date.now() - started }, "maintenance:done");
  return { task: job.task, rescored, graphs: rows.length, ingests: followed.length, backfilled };
}

/** Create, update or remove the recurring jobs to match the config (idempotent). */
export async function syncMaintenanceSchedules(everyMinutes = env.RESCORE_EVERY_MINUTES): Promise<void> {
  const q = getQueue(JOBS.MAINTENANCE);
  if (everyMinutes <= 0) {
    await q.removeJobScheduler(RESCORE_SCHEDULER_ID);
    return;
  }
  const data: MaintenanceJob = { task: "rescore" };
  await q.upsertJobScheduler(
    RESCORE_SCHEDULER_ID,
    { every: everyMinutes * 60_000 },
    { name: "rescore", data, opts: { removeOnComplete: 50, removeOnFail: 50 } },
  );
}

export function startMaintenanceWorker() {
  return makeWorker<MaintenanceJob>(JOBS.MAINTENANCE, ({ data }) => runMaintenance(data));
}
