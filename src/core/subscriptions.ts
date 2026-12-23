// src/core/subscriptions.ts: channels following topics, and their daily schedules.
//
// Each subscription has a BullMQ job scheduler "follow-<id>" that posts the topic's digest to
// the channel every day at hour_utc. syncFollowSchedules() reconciles schedulers with the table
// at startup, so a lost Redis or a deleted row never leaves the two out of step.
import { pool } from "../db/pg.js";
import { getQueue } from "../queue/client.js";
import { JOBS, type DigestPostJob } from "../queue/jobs.js";
import { normalizeTopic } from "./topicMatch.js";

export const MAX_FOLLOWS_PER_GUILD = 10;

export type Subscription = {
  id: string;
  guild_id: string;
  channel_id: string;
  topic: string;
  hour_utc: number;
  created_by: string;
  created_at: string;
  last_posted_at: string | null;
};

export const followSchedulerId = (id: string) => `follow-${id}`;

async function schedule(s: Subscription): Promise<void> {
  const data: DigestPostJob = { subscriptionId: s.id };
  await getQueue(JOBS.DIGEST_POST).upsertJobScheduler(
    followSchedulerId(s.id),
    { pattern: `0 ${s.hour_utc} * * *`, tz: "UTC" },
    { name: JOBS.DIGEST_POST, data, opts: { attempts: 3, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: 100, removeOnFail: 100 } },
  );
}

export type FollowResult = { status: "created" | "updated"; subscription: Subscription } | { status: "limit" };

/** Follow (or re-time) a topic in a channel. */
export async function follow(p: { guildId: string; channelId: string; topic: string; hourUtc: number; userId: string }): Promise<FollowResult> {
  const topic = normalizeTopic(p.topic);
  const existing = await pool.query<Subscription>("SELECT * FROM subscriptions WHERE channel_id = $1 AND topic = $2", [p.channelId, topic]);
  if (!existing.rows[0]) {
    const { rows } = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM subscriptions WHERE guild_id = $1", [p.guildId]);
    if (rows[0].n >= MAX_FOLLOWS_PER_GUILD) return { status: "limit" };
  }
  const { rows } = await pool.query<Subscription>(
    `INSERT INTO subscriptions (guild_id, channel_id, topic, hour_utc, created_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (channel_id, topic) DO UPDATE SET hour_utc = EXCLUDED.hour_utc
     RETURNING *`,
    [p.guildId, p.channelId, topic, p.hourUtc, p.userId],
  );
  await schedule(rows[0]);
  return { status: existing.rows[0] ? "updated" : "created", subscription: rows[0] };
}

/** Stop following; true if there was a subscription. */
export async function unfollow(p: { channelId: string; topic: string }): Promise<boolean> {
  const { rows } = await pool.query<{ id: string }>("DELETE FROM subscriptions WHERE channel_id = $1 AND topic = $2 RETURNING id", [
    p.channelId,
    normalizeTopic(p.topic),
  ]);
  for (const r of rows) await getQueue(JOBS.DIGEST_POST).removeJobScheduler(followSchedulerId(r.id));
  return rows.length > 0;
}

export async function removeSubscription(id: string): Promise<void> {
  await pool.query("DELETE FROM subscriptions WHERE id = $1", [id]);
  await getQueue(JOBS.DIGEST_POST).removeJobScheduler(followSchedulerId(id));
}

export async function listFollows(guildId: string): Promise<Subscription[]> {
  const { rows } = await pool.query<Subscription>("SELECT * FROM subscriptions WHERE guild_id = $1 ORDER BY channel_id, topic", [guildId]);
  return rows;
}

export async function getSubscription(id: string): Promise<Subscription | null> {
  const { rows } = await pool.query<Subscription>("SELECT * FROM subscriptions WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/** Topics any channel follows (kept fresh by maintenance). */
export async function followedTopics(): Promise<string[]> {
  const { rows } = await pool.query<{ topic: string }>("SELECT DISTINCT topic FROM subscriptions ORDER BY topic");
  return rows.map((r) => r.topic);
}

/** Make the digest schedulers match the table: add missing ones, drop orphans (incl. old /schedule ones). */
export async function syncFollowSchedules(): Promise<{ scheduled: number; removed: number }> {
  const q = getQueue(JOBS.DIGEST_POST);
  const { rows } = await pool.query<Subscription>("SELECT * FROM subscriptions");
  const wanted = new Set(rows.map((s) => followSchedulerId(s.id)));
  let removed = 0;
  for (const s of await q.getJobSchedulers(0, -1)) {
    if (s.key && !wanted.has(s.key)) {
      await q.removeJobScheduler(s.key);
      removed++;
    }
  }
  for (const s of rows) await schedule(s);
  return { scheduled: rows.length, removed };
}
