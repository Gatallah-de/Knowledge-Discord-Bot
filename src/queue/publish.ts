// src/queue/publish.ts
import { makeQueue } from "./client.js";
import { JOBS, type IngestJob } from "./jobs.js";
import { enqueueIngest } from "./enqueue.js";


/** Publish an ingest; returns the id of the job serving it (possibly an earlier one). */
export function publishIngest(j: IngestJob, opts?: { minIntervalSeconds?: number }): Promise<string> {
  return enqueueIngest(j, opts);
}

/**
 * Best-effort wait for completion:
 *  1) Fast path: check current state.
 *  2) Otherwise: listen for `completed` up to timeout.
 */
export async function waitForIngest(jobId: string, timeoutMs = 2500): Promise<boolean> {
  // Created on first use, so importing this module opens no Redis connection.
  const { q, events } = makeQueue(JOBS.INGEST);
  // Fast path
  try {
    const job = await q.getJob(jobId);
    if (!job) return true; // finished and already trimmed by removeOnComplete
    const state = await job.getState();
    if (state === "completed") return true;
    if (state === "failed") return false;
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
