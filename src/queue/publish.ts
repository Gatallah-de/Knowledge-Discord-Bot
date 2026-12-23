// src/queue/publish.ts
import { makeQueue } from "./client.js";
import { JOBS, jobKey, type IngestJob } from "./jobs.js";

const { q, events } = makeQueue(JOBS.INGEST);

/** Deterministic job id: topic + window + sorted sources */
export function ingestJobId(j: IngestJob) {
  return jobKey("ingest", j.topic, j.window, [...j.sources].sort().join(","));
}

/** Publish an ingest job with sane defaults + backoff */
export async function publishIngest(j: IngestJob) {
  const jobId = ingestJobId(j);
  await q.add(JOBS.INGEST, j, {
    jobId,
    removeOnComplete: 200,
    removeOnFail: 200,
    attempts: 3,
    backoff: { type: "exponential", delay: 2000 },
  });
  return jobId;
}

/**
 * Best-effort wait for completion:
 *  1) Fast path: check current state.
 *  2) Otherwise: listen for `completed` up to timeout.
 */
export async function waitForIngest(jobId: string, timeoutMs = 2500): Promise<boolean> {
  // Fast path
  try {
    const job = await q.getJob(jobId);
    if (job) {
      const state = await job.getState(); // 'completed' | 'failed' | ...
      if (state === "completed") return true;
      if (state === "failed") return false;
    }
  } catch {
    // ignore and fall back to events
  }

  // No events available? Bail quickly.
  if (!events || typeof (events as any).on !== "function") {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;

    const cleanup = () => {
      try {
        // BullMQ v4 has .off
        if (typeof (events as any).off === "function") {
          (events as any).off("completed", onCompleted);
        } else if (typeof (events as any).removeListener === "function") {
          (events as any).removeListener("completed", onCompleted);
        }
      } catch { /* best-effort */ }
      clearTimeout(timer);
    };

    const onCompleted = (payload: any) => {
      // v4 payload has { jobId, returnvalue, prev, ... }
      const id = typeof payload === "object" && payload ? payload.jobId : payload;
      if (id === jobId && !settled) {
        settled = true;
        cleanup();
        resolve(true);
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(false);
      }
    }, timeoutMs);

    (events as any).on("completed", onCompleted);
  });
}
