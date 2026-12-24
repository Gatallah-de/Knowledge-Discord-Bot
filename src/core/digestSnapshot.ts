// src/core/digestSnapshot.ts: the stories a digest message showed, kept so that paging
// through it never changes the result set (see migration 0013).
import { randomBytes } from "node:crypto";
import type { WindowOpt } from "../config/env.js";
import { pool } from "../db/pg.js";
import type { Story } from "./stories.js";

/** Long enough to cover a daily post being paged the next week. */
export const SNAPSHOT_KEEP_DAYS = 30;

export type SnapshotQuery = {
  topic: string;
  sources: string[];
  window: WindowOpt;
  title?: string | null;
  topicType?: string | null;
  /** When the topic was last fetched with its type's sources (src/core/topicFetches.ts). */
  fetchedAt?: Date | null;
};
/**
 * unchecked: when the snapshot was taken, Claude hadn't judged whether the story is on-topic.
 * page: the page it is shown on, laid out by size when the snapshot was taken (older snapshots: none).
 */
export type SnapshotStory = { ids: string[]; unchecked?: boolean; page?: number };
export type Snapshot = SnapshotQuery & { id: string; stories: SnapshotStory[]; createdAt: Date };

export async function saveSnapshot(q: SnapshotQuery, stories: Story[], unchecked: Set<string> = new Set(), pages?: number[]): Promise<Snapshot> {
  const id = randomBytes(9).toString("base64url"); // 12 characters, fits a button's custom id
  const rows: SnapshotStory[] = stories.map((s, n) => {
    const ids = s.members.map((m) => m.id);
    return { ids, ...(ids.some((i) => unchecked.has(i)) ? { unchecked: true } : {}), ...(pages ? { page: pages[n] } : {}) };
  });
  const { rows: r } = await pool.query<{ created_at: Date }>(
    `INSERT INTO digest_snapshots (id, topic, sources, time_window, title, stories, topic_type, fetched_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING created_at`,
    [id, q.topic, q.sources, q.window, q.title ?? null, JSON.stringify(rows), q.topicType ?? null, q.fetchedAt ?? null],
  );
  return { ...q, id, stories: rows, createdAt: r[0].created_at };
}

export async function getSnapshot(id: string): Promise<Snapshot | null> {
  const { rows } = await pool.query<{
    topic: string;
    sources: string[];
    time_window: WindowOpt;
    title: string | null;
    stories: SnapshotStory[];
    created_at: Date;
    topic_type: string | null;
    fetched_at: Date | null;
  }>("SELECT topic, sources, time_window, title, stories, created_at, topic_type, fetched_at FROM digest_snapshots WHERE id = $1", [id]);
  const r = rows[0];
  if (!r) return null;
  return {
    id,
    topic: r.topic,
    sources: r.sources,
    window: r.time_window,
    title: r.title,
    topicType: r.topic_type,
    fetchedAt: r.fetched_at,
    stories: r.stories,
    createdAt: r.created_at,
  };
}

export async function deleteOldSnapshots(days = SNAPSHOT_KEEP_DAYS): Promise<number> {
  const r = await pool.query("DELETE FROM digest_snapshots WHERE created_at < now() - ($1 || ' days')::interval", [String(days)]);
  return r.rowCount ?? 0;
}
