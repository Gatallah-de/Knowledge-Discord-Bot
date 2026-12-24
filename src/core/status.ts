// src/core/status.ts: what /status reports.
import { pool } from "../db/pg.js";
import { getQueue } from "../queue/client.js";
import { JOBS } from "../queue/jobs.js";
import { monthlyCapUsd, spentThisMonthUsd } from "../llm/client.js";
import { voteStats, type VoteStats } from "./votes.js";

export type QueueCounts = { name: string; waiting: number; active: number; delayed: number; failed: number };

export type Status = {
  queues: QueueCounts[];
  items: { total: number; last24h: number; analyzed: number; filtered: number; embedded: number; lastIngestAt: string | null };
  llm: { spentUsd: number; capUsd: number; callsToday: number; costTodayUsd: number };
  follows: number;
  /** 👍/👎 on digest stories in the last 30 days. */
  votes: VoteStats;
};

export async function gatherStatus(guildId: string | null): Promise<Status> {
  const queues = await Promise.all(
    Object.values(JOBS).map(async (name) => {
      const c = await getQueue(name).getJobCounts("waiting", "active", "delayed", "failed");
      return { name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 };
    }),
  );
  const [items, calls, follows, spentUsd, votes] = await Promise.all([
    pool.query<{ total: number; last24h: number; analyzed: number; filtered: number; embedded: number; last: Date | null }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS last24h,
              count(*) FILTER (WHERE analysis_source = 'llm')::int AS analyzed,
              count(*) FILTER (WHERE analysis_source = 'filtered')::int AS filtered,
              count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedded,
              max(created_at) AS last
       FROM items`,
    ),
    pool.query<{ n: number; usd: string }>(
      "SELECT count(*)::int AS n, COALESCE(sum(cost_usd), 0)::text AS usd FROM llm_calls WHERE created_at >= date_trunc('day', now())",
    ),
    pool.query<{ n: number }>("SELECT count(*)::int AS n FROM subscriptions WHERE $1::text IS NULL OR guild_id = $1", [guildId]),
    spentThisMonthUsd(),
    voteStats(30),
  ]);
  const i = items.rows[0];
  return {
    queues,
    items: { total: i.total, last24h: i.last24h, analyzed: i.analyzed, filtered: i.filtered, embedded: i.embedded, lastIngestAt: i.last ? new Date(i.last).toISOString() : null },
    llm: { spentUsd, capUsd: monthlyCapUsd(), callsToday: calls.rows[0].n, costTodayUsd: Number(calls.rows[0].usd) },
    follows: follows.rows[0].n,
    votes,
  };
}
