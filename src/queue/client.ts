// src/queue/client.ts
import { Queue, Worker, QueueEvents, type JobsOptions, type Processor, type WorkerOptions } from "bullmq";
import * as IORedis from "ioredis";
import { env } from "../config/env.js";
import { pool } from "../db/pg.js";
import { log } from "../util/logger.js";

// Strong typing aliases
type Redis = IORedis.Redis;
type RedisOptions = IORedis.RedisOptions;

// Resolve a constructable Redis ctor under NodeNext/CJS/Esm
const RedisCtor: new (url: string, opts?: RedisOptions) => Redis =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ((IORedis as any).default ?? (IORedis as any)) as new (url: string, opts?: RedisOptions) => Redis;

/**
 * Centralized Redis connection handling
 */
const baseRedisOpts: RedisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  reconnectOnError: (err: Error) => {
    const transient = ["READONLY", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN"];
    const msg = (err?.message ?? "").toUpperCase();
    return transient.some((s) => msg.includes(s));
  },
};

let sharedConn: Redis | null = null;
function getConn(): Redis {
  if (!sharedConn) {
    sharedConn = new RedisCtor(env.REDIS_URL, baseRedisOpts);
    sharedConn.on("error", (e) => console.error("[redis] error", e));
  }
  return sharedConn;
}

/** The shared connection, for small keys outside BullMQ (rate limits). */
export function redis(): Redis {
  return getConn();
}

// Optional dedicated sub-conn for events (prevents blocking)
let eventsConn: Redis | null = null;
function getEventsConn(): Redis {
  if (!eventsConn) {
    eventsConn = new RedisCtor(env.REDIS_URL, baseRedisOpts);
    eventsConn.on("error", (e) => console.error("[redis-events] error", e));
  }
  return eventsConn;
}

/** Shared default job options */
export const DEFAULT_JOB_OPTS: JobsOptions = {
  removeOnComplete: 200,
  removeOnFail: 200,
  attempts: 3,
  backoff: { type: "exponential", delay: 2000 },
};

/** Cache queues/events per name so we don’t create duplicates. */
const queues = new Map<string, Queue>();
const eventsMap = new Map<string, QueueEvents>();

export function getQueue(name: string): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: getConn() });
    queues.set(name, q);
  }
  return q;
}

export function getQueueEvents(name: string): QueueEvents {
  let ev = eventsMap.get(name);
  if (!ev) {
    ev = new QueueEvents(name, { connection: getEventsConn() });
    ev.on("error", (e) => console.error(`[queue:${name}] events error`, e));
    eventsMap.set(name, ev);
  }
  return ev;
}

/** Queue + events bundle (events optional to use) */
export function makeQueue(name: string) {
  return { q: getQueue(name), events: getQueueEvents(name) };
}

/**
 * Persist failed jobs into DB for later inspection.
 *   CREATE TABLE failed_jobs (
 *     id BIGSERIAL PRIMARY KEY,
 *     queue TEXT NOT NULL,
 *     job_id TEXT,
 *     payload JSONB NOT NULL,
 *     error TEXT NOT NULL,
 *     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
 *   );
 */
async function persistFailedJob(queueName: string, job: any, err: any) {
  try {
    await pool.query(
      `INSERT INTO failed_jobs (queue, job_id, payload, error)
       VALUES ($1, $2, $3, $4)`,
      [
        queueName,
        job?.id ?? null,
        job?.data ?? {},
        (err?.stack || err?.message || String(err)).slice(0, 10000),
      ],
    );
  } catch (e) {
    console.error(`[queue:${queueName}] failed to persist failed_job`, e);
  }
}

/** Worker with sensible defaults. */
export function makeWorker<T>(
  name: string,
  handler: Processor<T, any, string>,
  opts: Partial<WorkerOptions> = {},
) {
  const mergedOpts: WorkerOptions = {
    concurrency: opts?.concurrency ?? 4,
    lockDuration: opts?.lockDuration ?? 30_000,
    ...opts,
    connection: getConn(),
  };

  const worker = new Worker<T>(name, async (job) => handler(job), mergedOpts);

  worker.on("error", (err) => {
    console.error(`[queue:${name}] worker error`, err);
  });

  worker.on("failed", async (job, err) => {
    if (!job) return;
    // "failed" fires on every attempt; only record the job once it has run out of retries.
    const final = job.attemptsMade >= (job.opts.attempts ?? 1);
    log.warn({ queue: name, jobId: job.id, attempt: job.attemptsMade, final, err: err?.message }, "job failed");
    if (final) await persistFailedJob(name, job, err);
  });

  worker.on("completed", (job) => {
    if (env.NODE_ENV !== "production") {
      console.log(`[queue:${name}] job completed id=${job?.id}`);
    }
  });

  return worker;
}

/** Helper to add a job with defaults. */
export async function addJob<T extends object>(
  queueName: string,
  data: T,
  jobId?: string,
  options?: JobsOptions,
  jobName?: string,
) {
  const q = getQueue(queueName);
  await q.add(jobName ?? queueName, data as any, {
    jobId,
    ...DEFAULT_JOB_OPTS,
    ...(options ?? {}),
  });
  return q;
}

/** Graceful shutdown helpers */
export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close().catch(() => {})));
  queues.clear();
}

export async function closeQueueEvents() {
  await Promise.all([...eventsMap.values()].map((ev) => ev.close().catch(() => {})));
  eventsMap.clear();
}

export async function closeRedis() {
  await Promise.all([
    sharedConn?.quit().catch(() => {}),
    eventsConn?.quit().catch(() => {}),
  ]);
  sharedConn = null;
  eventsConn = null;
}
