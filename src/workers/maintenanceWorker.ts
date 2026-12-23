// src/workers/maintenanceWorker.ts: periodic upkeep, driven by job schedulers.
import { env } from "../config/env.js";
import { rescoreRecent } from "../core/scoring.js";
import { GRAPH_WINDOW_DAYS } from "../core/graph.js";
import { pool } from "../db/pg.js";
import { enqueueEnrich, enqueueGraph, enqueueIngest } from "../queue/enqueue.js";
import { followedTopics } from "../core/subscriptions.js";
import { sourcesForTopic } from "../core/topicType.js";
import { getQueue, makeWorker } from "../queue/client.js";
import { JOBS, type MaintenanceJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";
import { RELEVANCE_RULE_VERSION, scoreItemTopics } from "../embed/relevance.js";
import { deleteOldSnapshots } from "../core/digestSnapshot.js";

/** Covers the longest digest window (30d). */
const RESCORE_HOURS = 30 * 24;
export const RESCORE_SCHEDULER_ID = "maintenance:rescore";
const BACKFILL_BATCH = 200;
/** Re-judging needs no Claude call (it reads stored analyses), so a run can do many. */
const REJUDGE_BATCH = 2000;

/**
 * Rescore recent stories, then queue graph rebuilds for topics seen within the graph
 * window, so stories that aged out of it stop counting. Followed topics are re-ingested, so
 * their daily posts (and /ask) work from fresh, analyzed items.
 */
export async function runMaintenance(
  job: MaintenanceJob,
): Promise<{ task: string; rescored: number; rejudged: number; graphs: number; ingests: number; backfilled: number }> {
  const started = Date.now();
  const rescored = await rescoreRecent(job.hours ?? RESCORE_HOURS);
  // Enriched items judged by an older relevance rule: judge them again from their stored
  // analysis, before the graph rebuilds below read the result.
  const stale = await pool.query<{ item_id: string }>(
    `SELECT DISTINCT t.item_id FROM item_topics t JOIN items i ON i.id = t.item_id
     WHERE t.judged_with IS DISTINCT FROM $1 AND i.analysis_source IS NOT NULL
     LIMIT ${REJUDGE_BATCH}`,
    [RELEVANCE_RULE_VERSION],
  );
  for (const r of stale.rows) await scoreItemTopics(r.item_id);
  const rejudged = stale.rows.length;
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
  for (const topic of followed) await enqueueIngest({ topic, sources: await sourcesForTopic(topic), window: "24h" });
  const backfilled = missing.rows.length;
  const snapshotsDeleted = await deleteOldSnapshots();
  log.info(
    { task: job.task, rescored, rejudged, graphs: rows.length, ingests: followed.length, backfilled, snapshotsDeleted, ms: Date.now() - started },
    "maintenance:done",
  );
  return { task: job.task, rescored, rejudged, graphs: rows.length, ingests: followed.length, backfilled };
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
