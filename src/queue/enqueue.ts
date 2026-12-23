// src/queue/enqueue.ts
//
// The only place jobs are added, so each queue's deduplication policy lives in one spot.
//
// Jobs get BullMQ-generated ids. Custom ids would block a refresh for as long as the
// finished job is retained (removeOnComplete), so duplicates are handled with
// deduplication keys instead, which are released when a job finishes:
//
// - ingest: a request is dropped while the same ingest is queued or running, and, unless
//   minIntervalSeconds is 0, for that long after it started (protects source rate limits).
// - enrich, graph: keepLastIfActive, so there is at most one running and one pending job
//   per key. A request arriving mid-run is never lost (the pending job sees the new
//   state), and a burst of requests collapses into a single follow-up run.
import type { Job } from "bullmq";
import { env } from "../config/env.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { DEFAULT_JOB_OPTS, getQueue } from "./client.js";
import { JOBS, jobKey, type EnrichJob, type GraphJob, type IngestJob } from "./jobs.js";

/** Deduplication key for an ingest: topic + window + sorted sources. */
export function ingestKey(j: IngestJob): string {
  const sources = [...new Set(j.sources.map((s) => s.toLowerCase()))].sort().join(",");
  return jobKey("ingest", normalizeTopic(j.topic), j.window, sources);
}

/**
 * Queue an ingest. Returns the id of the job that serves the request: the new job, or
 * the existing one it was deduplicated against (BullMQ returns that id from add()).
 */
export async function enqueueIngest(
  j: IngestJob,
  { minIntervalSeconds = env.INGEST_MIN_INTERVAL_SECONDS }: { minIntervalSeconds?: number } = {},
): Promise<string> {
  const id = ingestKey(j);
  const job = await getQueue(JOBS.INGEST).add(JOBS.INGEST, j, {
    ...DEFAULT_JOB_OPTS,
    deduplication: minIntervalSeconds > 0 ? { id, ttl: minIntervalSeconds * 1000 } : { id },
  });
  return job.id!;
}

export function enqueueEnrich(itemId: string): Promise<Job<EnrichJob>> {
  return getQueue(JOBS.ENRICH).add(JOBS.ENRICH, { itemId }, {
    ...DEFAULT_JOB_OPTS,
    deduplication: { id: jobKey("enrich", itemId), keepLastIfActive: true },
  });
}

export function enqueueGraph(topic: string, opts: Omit<GraphJob, "topic"> = {}): Promise<Job<GraphJob>> {
  const t = normalizeTopic(topic);
  return getQueue(JOBS.BUILD_GRAPH).add(JOBS.BUILD_GRAPH, { ...opts, topic: t }, {
    ...DEFAULT_JOB_OPTS,
    deduplication: { id: jobKey("graph", t), keepLastIfActive: true },
  });
}
