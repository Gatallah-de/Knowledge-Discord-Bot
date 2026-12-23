// src/queue/jobs.ts

/** Queue names (bullmq) */
export const JOBS = {
  INGEST: "ingest",
  ENRICH: "enrich",
  BUILD_GRAPH: "build_graph",
  DIGEST_POST: "digest_post",
  MAINTENANCE: "maintenance",
} as const;

export type JobName = typeof JOBS[keyof typeof JOBS];

export type WindowOpt = "24h" | "7d" | "30d";

/** ---- Job payloads ---- */

/** Ingest a topic from selected sources within a window */
export type IngestJob = {
  topic: string;            // e.g., "react"
  sources: string[];        // e.g., ["hn", "github"]
  window: WindowOpt;        // "24h" | "7d" | "30d"
};

/** Enrich a single item already in DB */
export type EnrichJob = {
  itemId: string;
};

/** Build/refresh the entity co-occurrence graph for a topic */
export type GraphJob = {
  topic: string;            // required
  limit?: number;           // defaulted by worker
  hoursBack?: number;       // defaulted by worker
  window?: WindowOpt;       // defaulted by worker
  sources?: string[];       // optional source filter
};

/** Post a followed topic's digest to its channel (from the follow-<id> schedulers) */
export type DigestPostJob = {
  subscriptionId: string;
};

/** Periodic upkeep; the job name selects the task. */
export type RescoreJob = { task: "rescore"; hours?: number };
/** Fetch every followed topic, so its items are analyzed before anyone asks. */
export type PrefetchJob = { task: "prefetch" };
export type MaintenanceJob = RescoreJob | PrefetchJob;

/** Union for generic helpers */
export type JobPayload = IngestJob | EnrichJob | GraphJob | DigestPostJob | MaintenanceJob;

/** ---- Type guards (optional helpers) ---- */
export function isIngestJob(data: unknown): data is IngestJob {
  const d = data as IngestJob;
  return typeof d?.topic === "string" &&
         Array.isArray(d?.sources) &&
         (d?.window === "24h" || d?.window === "7d" || d?.window === "30d");
}

export function isEnrichJob(data: unknown): data is EnrichJob {
  return typeof (data as EnrichJob)?.itemId === "string";
}

export function isGraphJob(data: unknown): data is GraphJob {
  return typeof (data as GraphJob)?.topic === "string";
}

export function isDigestPostJob(data: unknown): data is DigestPostJob {
  return typeof (data as DigestPostJob)?.subscriptionId === "string";
}

/**
 * Deterministic custom job id from parts. BullMQ rejects ids containing ":" (outside its
 * legacy repeat format), so parts are URI-encoded (which escapes ":" and "|") and joined with "|".
 */
export function jobKey(...parts: Array<string | number>): string {
  return parts.map((p) => encodeURIComponent(String(p))).join("|");
}
