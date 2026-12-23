// src/core/votes.ts: 👍/👎 per digest story, stored per user (migration 0017).
//
// A vote belongs to a story's lead item and the digest's topic, so the same story voted on
// from two digests counts once per user, and pressing the other button changes the vote.
import { pool } from "../db/pg.js";
import { getSnapshot } from "./digestSnapshot.js";
import type { EvalFile, EvalItem } from "../eval/dataset.js";

export type Vote = 1 | -1;

export type VoteResult =
  | { status: "expired" }
  | { status: "recorded" | "changed" | "unchanged"; topic: string; leadItemId: string; story: number; title: string | null };

/** Record a user's vote on the story at index storyIndex (0-based, across pages) of a snapshot. */
export async function recordVote(p: { snapshotId: string; storyIndex: number; userId: string; vote: Vote }): Promise<VoteResult> {
  const snap = await getSnapshot(p.snapshotId);
  const lead = snap?.stories[p.storyIndex]?.ids[0];
  if (!snap || !lead) return { status: "expired" };
  const topic = snap.topic.trim().toLowerCase();
  const { rows } = await pool.query<{ previous: number | null }>(
    `WITH prev AS (SELECT vote FROM story_votes WHERE topic = $1 AND lead_item_id = $2 AND user_id = $3)
     INSERT INTO story_votes (topic, lead_item_id, user_id, vote, snapshot_id) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (topic, lead_item_id, user_id) DO UPDATE SET vote = EXCLUDED.vote, snapshot_id = EXCLUDED.snapshot_id, voted_at = now()
     RETURNING (SELECT vote FROM prev) AS previous`,
    [topic, lead, p.userId, p.vote, p.snapshotId],
  );
  const previous = rows[0]?.previous ?? null;
  const title = (await pool.query<{ title: string | null }>("SELECT title FROM items WHERE id = $1", [lead])).rows[0]?.title ?? null;
  const status = previous === null ? "recorded" : previous === p.vote ? "unchanged" : "changed";
  return { status, topic, leadItemId: lead, story: p.storyIndex + 1, title };
}

export type VoteStats = { up: number; down: number; voters: number; stories: number };

/** Votes cast within the last `days` days. */
export async function voteStats(days = 30): Promise<VoteStats> {
  const { rows } = await pool.query<VoteStats>(
    `SELECT count(*) FILTER (WHERE vote = 1)::int AS up, count(*) FILTER (WHERE vote = -1)::int AS down,
            count(DISTINCT user_id)::int AS voters, count(DISTINCT (topic, lead_item_id))::int AS stories
     FROM story_votes WHERE voted_at >= now() - ($1 || ' days')::interval`,
    [String(days)],
  );
  return rows[0];
}

export type VotedItem = EvalItem & { votes: { up: number; down: number } };

/**
 * Voted stories as labelled evaluation items: on-topic when 👍 outnumber 👎, off-topic when
 * 👎 do; ties are left out. Entities are left empty: the evaluation set's entity labels are
 * written by hand, so fill them in before adding an item to test/fixtures/eval/items.json.
 */
export async function exportVotes(): Promise<Omit<EvalFile, "items"> & { items: VotedItem[] }> {
  const { rows } = await pool.query<{ topic: string; id: string; source: string; title: string | null; summary: string | null; up: number; down: number }>(
    `SELECT v.topic, i.id, i.source, i.title, i.summary,
            count(*) FILTER (WHERE v.vote = 1)::int AS up, count(*) FILTER (WHERE v.vote = -1)::int AS down
     FROM story_votes v JOIN items i ON i.id = v.lead_item_id
     GROUP BY v.topic, i.id ORDER BY v.topic, max(v.voted_at) DESC`,
  );
  const items = rows
    .filter((r) => r.up !== r.down)
    .map((r) => ({
      id: `vote-${r.topic}-${r.id.slice(0, 10)}`,
      topic: r.topic,
      source: r.source,
      title: r.title ?? "",
      text: (r.summary ?? "").replace(/\s+/g, " ").trim(),
      relevant: r.up > r.down,
      entities: [],
      votes: { up: r.up, down: r.down },
    }));
  return {
    description:
      "Stories labelled by 👍/👎 votes in Discord (relevant: more 👍 than 👎; ties left out). Entities are empty: label them by hand before adding an item to items.json.",
    items,
  };
}
