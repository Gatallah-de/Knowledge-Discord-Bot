// src/workers/maintenanceWorker.ts: periodic upkeep, driven by job schedulers.
import { env } from "../config/env.js";
import { rescoreRecent } from "../core/scoring.js";
import { getQueue, makeWorker } from "../queue/client.js";
import { JOBS, type MaintenanceJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";

/** Covers the longest digest window (30d). */
const RESCORE_HOURS = 30 * 24;
export const RESCORE_SCHEDULER_ID = "maintenance:rescore";

export async function runMaintenance(job: MaintenanceJob): Promise<{ task: string; rescored: number }> {
  const started = Date.now();
  const rescored = await rescoreRecent(job.hours ?? RESCORE_HOURS);
  log.info({ task: job.task, rescored, ms: Date.now() - started }, "maintenance:done");
  return { task: job.task, rescored };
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
