// src/workers/index.ts
import type { Worker } from "bullmq";
import { startIngestWorker } from "./ingestWorker.js";
import { startEnrichWorker } from "./enrichWorker.js";
import { startGraphWorker } from "./graphWorker.js";
import { startDigestPosterWorker } from "./digestPosterWorker.js";
import { startMaintenanceWorker } from "./maintenanceWorker.js";

/** Start every pipeline worker in this process. */
export function startWorkers(): Worker[] {
  return [
    startIngestWorker(),
    startEnrichWorker(),
    startGraphWorker(),
    startDigestPosterWorker(),
    startMaintenanceWorker(),
  ];
}

export async function stopWorkers(workers: Worker[]): Promise<void> {
  await Promise.all(workers.map((w) => w.close()));
}
