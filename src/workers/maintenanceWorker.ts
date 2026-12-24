// src/workers/maintenanceWorker.ts: periodic upkeep, driven by job schedulers.
import { env } from "../config/env.js";
import { rescoreRecent } from "../core/scoring.js";
import { GRAPH_WINDOW_DAYS, deleteOrphanEntityNodes, markForRelink, relinkItems } from "../core/graph.js";
import { pruneAliases } from "../core/entityNames.js";
import { pool } from "../db/pg.js";
import { enqueueEnrich, enqueueGraph, enqueueIngest } from "../queue/enqueue.js";
import { followedTopics } from "../core/subscriptions.js";
import { sourcesForTopic } from "../core/topicType.js";
import { getQueue, makeWorker } from "../queue/client.js";
import { JOBS, type MaintenanceJob, type PrefetchJob, type RescoreJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";
import { RELEVANCE_RULE_VERSION, scoreItemTopics } from "../embed/relevance.js";
import { deleteOldSnapshots } from "../core/digestSnapshot.js";

/** Covers the longest digest window (30d). */
const RESCORE_HOURS = 30 * 24;
export const RESCORE_SCHEDULER_ID = "maintenance:rescore";
export const PREFETCH_SCHEDULER_ID = "maintenance:prefetch";
const BACKFILL_BATCH = 200;
/** Re-judging needs no Claude call (it reads stored analyses), so a run can do many. */
const REJUDGE_BATCH = 2000;
/** Relinking reads stored entities only. */
const RELINK_BATCH = 2000;

/**
 * Rescore recent stories, then queue graph rebuilds for topics seen within the graph
 * window, so stories that aged out of it stop counting.
 */
export async function runMaintenance(
  job: RescoreJob,
): Promise<{ task: string; rescored: number; rejudged: number; graphs: number; backfilled: number }> {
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
  // Items linked to entity nodes by an older rule, or under a name that has become an alias:
  // link them again from their stored entities (no Claude call), before the rebuilds below.
  // Aliases the alias rule rejects ("Next", "memo"): removed, and the items merged under them relinked.
  const pruned = await pruneAliases();
  if (pruned.canonicalKeys.length) await markForRelink(pruned.canonicalKeys);
  const relinked = await relinkItems(RELINK_BATCH);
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
  const backfilled = missing.rows.length;
  const snapshotsDeleted = await deleteOldSnapshots();
  // Nodes left behind by relinking go once the graph rebuilds have dropped their edges (a later run).
  const orphanNodes = await deleteOrphanEntityNodes();
  log.info(
    { task: job.task, rescored, rejudged, aliasesPruned: pruned.removed.length, relinked, graphs: rows.length, backfilled, snapshotsDeleted, orphanNodes, ms: Date.now() - started },
    "maintenance:done",
  );
  return { task: job.task, rescored, rejudged, graphs: rows.length, backfilled };
}

/**
 * Fetch every followed topic with its type's sources. New items are analyzed and judged by
 * the enrich workers right away, so the daily post and /digest find them ready.
 */
export async function runPrefetch(_job: PrefetchJob = { task: "prefetch" }): Promise<{ task: "prefetch"; ingests: number }> {
  const followed = await followedTopics();
  for (const topic of followed) await enqueueIngest({ topic, sources: await sourcesForTopic(topic), window: "24h" });
  log.info({ topics: followed }, "prefetch:queued");
  return { task: "prefetch", ingests: followed.length };
}

/** Cron pattern for every N hours on the hour (N divides 24; checked in env.ts). */
export const prefetchPattern = (hours: number) => (hours >= 24 ? "0 0 * * *" : `0 */${hours} * * *`);

/** Create, update or remove the recurring jobs to match the config (idempotent). */
export async function syncMaintenanceSchedules(
  everyMinutes = env.RESCORE_EVERY_MINUTES,
  prefetchEveryHours = env.PREFETCH_EVERY_HOURS,
): Promise<void> {
  const q = getQueue(JOBS.MAINTENANCE);
  const opts = { removeOnComplete: 50, removeOnFail: 50 };
  if (everyMinutes <= 0) await q.removeJobScheduler(RESCORE_SCHEDULER_ID);
  else {
    const data: MaintenanceJob = { task: "rescore" };
    await q.upsertJobScheduler(RESCORE_SCHEDULER_ID, { every: everyMinutes * 60_000 }, { name: "rescore", data, opts });
  }
  // On fixed UTC hours (00:00, 03:00, ... for 3), so a restart never moves the next run:
  // `every` would count from when the scheduler was created.
  if (prefetchEveryHours <= 0) await q.removeJobScheduler(PREFETCH_SCHEDULER_ID);
  else {
    const data: MaintenanceJob = { task: "prefetch" };
    await q.upsertJobScheduler(PREFETCH_SCHEDULER_ID, { pattern: prefetchPattern(prefetchEveryHours), tz: "UTC" }, { name: "prefetch", data, opts });
  }
}

export function startMaintenanceWorker() {
  return makeWorker<MaintenanceJob>(JOBS.MAINTENANCE, ({ data }) => (data.task === "prefetch" ? runPrefetch(data) : runMaintenance(data)));
}
