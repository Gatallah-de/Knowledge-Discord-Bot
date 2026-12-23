// src/queue/schedule.ts: recurring digest posts, via BullMQ job schedulers.
import type { WindowOpt } from "../config/env.js";
import { getQueue } from "./client.js";
import { JOBS, type DigestPostJob } from "./jobs.js";

/** "daily-9:00" | "weekly-mon" | "weekly-fri" → cron (server time). Unknown → daily 09:00. */
export function toCronPattern(when: string): string {
  const w = when.toLowerCase();
  if (w.startsWith("daily")) {
    const m = w.match(/(\d{1,2}):(\d{2})/);
    const hh = m ? Math.min(23, Math.max(0, parseInt(m[1], 10))) : 9;
    const mm = m ? Math.min(59, Math.max(0, parseInt(m[2], 10))) : 0;
    return `${mm} ${hh} * * *`;
  }
  if (w.startsWith("weekly-mon")) return "0 9 * * 1";
  if (w.startsWith("weekly-fri")) return "0 9 * * 5";
  return "0 9 * * *";
}

export function digestSchedulerId(topic: string, window: WindowOpt, sources: string[]): string {
  return `digest:${topic.toLowerCase()}:${window}:${[...sources].sort().join(",")}`;
}

/** Create or update the schedule for this topic/window/sources. Returns the scheduler id. */
export async function scheduleDigest(p: { topic: string; sources: string[]; window: WindowOpt; pattern: string }) {
  const id = digestSchedulerId(p.topic, p.window, p.sources);
  const data: DigestPostJob = { topic: p.topic, sources: p.sources, window: p.window };
  await getQueue(JOBS.DIGEST_POST).upsertJobScheduler(
    id,
    { pattern: p.pattern },
    { name: JOBS.DIGEST_POST, data, opts: { removeOnComplete: 200, removeOnFail: 200 } },
  );
  return id;
}

export async function listDigestSchedules() {
  return getQueue(JOBS.DIGEST_POST).getJobSchedulers();
}

export async function unscheduleDigest(id: string): Promise<boolean> {
  return getQueue(JOBS.DIGEST_POST).removeJobScheduler(id);
}
