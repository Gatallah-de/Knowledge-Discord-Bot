// 👍/👎 per digest story: buttons numbered like the stories, one vote per user per story,
// the share of 👍 in /status, and voted stories exported as labelled evaluation items.
import type { ActionRowBuilder, ButtonBuilder } from "discord.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { closeQueues, closeRedis } from "../../src/queue/client.js";
import { configureLlm } from "../../src/llm/client.js";
import { toVector } from "../../src/embed/embedder.js";
import { RELEVANCE_RULE_VERSION } from "../../src/embed/relevance.js";
import { clearTopicTypeCache } from "../../src/core/topicType.js";
import { exportVotes, recordVote, voteStats } from "../../src/core/votes.js";
import { gatherStatus } from "../../src/core/status.js";
import { renderStatus } from "../../src/bot/commands/status.js";
import { buildDigest, buildDigestPage, parseVoteCustomId, voteCustomId } from "../../src/bot/digestView.js";
import { handleVoteButton } from "../../src/bot/voteButtons.js";

const TOPIC = "votetopic";
const basis = (k: number) => Array.from({ length: 384 }, (_, i) => (i === k ? 1 : 0));

async function insertJudged(id: string, k: number) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, summary, raw, content_hash, enriched_hash, score, published_at, embedding, analysis_source)
     VALUES ($1, 'gnews', $2, $3, $4, '{}', $1, $1, $5, now() - interval '2 hours', $6::vector, 'llm')`,
    [id, `https://example.com/${id}`, `Story ${id}`, `Text   of ${id}.`, 0.9 - k * 0.01, toVector(basis(k))],
  );
  await attachTopic(id, TOPIC);
  await pool.query("UPDATE item_topics SET relevant = true, judged_with = $2 WHERE item_id = $1", [id, RELEVANCE_RULE_VERSION]);
}

const labels = (rows: ActionRowBuilder<ButtonBuilder>[]) =>
  rows.map((r) => r.components.map((c) => c.toJSON() as { label?: string; emoji?: { name?: string }; custom_id: string }));

/** Press a vote button as a user, returning the ephemeral reply. */
async function press(customId: string, userId: string): Promise<string> {
  let content = "";
  await handleVoteButton({
    customId,
    user: { id: userId },
    reply: async (m: { content: string }) => void (content = m.content),
  } as never);
  return content;
}

beforeAll(async () => {
  await runMigrations(pool);
  configureLlm({ apiKey: "" });
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM story_votes; DELETE FROM digest_snapshots");
  await pool.query(
    "INSERT INTO topic_types (topic, type, decided_by, match_terms) VALUES ($1, 'news', 'user', '{}') ON CONFLICT (topic) DO UPDATE SET type = 'news', match_terms = '{}'",
    [TOPIC],
  );
  clearTopicTypeCache();
  for (let k = 0; k < 7; k++) await insertJudged(`v${k}`, k); // 7 stories: pages of 5 and 2
});
afterAll(async () => {
  configureLlm({});
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("vote buttons", () => {
  it("puts a 👍 row and a 👎 row under the stories, numbered like them", async () => {
    const d = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    const [paging, up, down] = labels(d.components);
    expect(paging.map((b) => b.label)).toEqual(["◀ Prev", "Refresh", "Next ▶"]);
    expect(up.map((b) => `${b.emoji?.name}${b.label}`)).toEqual(["👍1", "👍2", "👍3", "👍4", "👍5"]);
    expect(down.map((b) => `${b.emoji?.name}${b.label}`)).toEqual(["👎1", "👎2", "👎3", "👎4", "👎5"]);
    expect(up[0].custom_id).toBe(voteCustomId(d.snapshot, 0, "up"));

    const page2 = (await buildDigestPage(d.snapshot, 1))!;
    expect(labels(page2.components)[1].map((b) => b.label)).toEqual(["6", "7"]);
    expect(labels(page2.components)[2][1].custom_id).toBe(`vote:${d.snapshot}:6:down`);
  });

  it("parses only well-formed vote ids", () => {
    expect(parseVoteCustomId("vote:abcdefghijkl:6:down")).toEqual({ snapshot: "abcdefghijkl", storyIndex: 6, vote: -1 });
    expect(parseVoteCustomId("vote:abcdefghijkl:0:up")).toMatchObject({ vote: 1 });
    for (const bad of ["vote:short:0:up", "vote:abcdefghijkl:x:up", "vote:abcdefghijkl:0:meh", "digest:page:abcdefghijkl:0"]) {
      expect(parseVoteCustomId(bad)).toBeNull();
    }
  });

  it("stores one vote per user per story; the other button changes it", async () => {
    const d = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    expect(await press(voteCustomId(d.snapshot, 2, "up"), "alice")).toMatch(/^Your vote on story 3 \(“Story v2”\) is recorded: 👍/);
    expect(await press(voteCustomId(d.snapshot, 2, "up"), "alice")).toMatch(/is already 👍/);
    expect(await press(voteCustomId(d.snapshot, 2, "down"), "alice")).toMatch(/is changed to 👎/);
    await press(voteCustomId(d.snapshot, 2, "up"), "bob");
    // the same story from a later digest is the same story
    const again = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    expect(await press(voteCustomId(again.snapshot, 2, "down"), "alice")).toMatch(/is already 👎/);
    const { rows } = await pool.query("SELECT lead_item_id, user_id, vote FROM story_votes ORDER BY user_id");
    expect(rows).toEqual([
      { lead_item_id: "v2", user_id: "alice", vote: -1 },
      { lead_item_id: "v2", user_id: "bob", vote: 1 },
    ]);
  });

  it("says so when the digest has expired", async () => {
    expect(await press(voteCustomId("abcdefghijkl", 0, "up"), "alice")).toMatch(/expired/);
    expect(await recordVote({ snapshotId: "abcdefghijkl", storyIndex: 0, userId: "a", vote: 1 })).toEqual({ status: "expired" });
  });
});

describe("/status", () => {
  it("shows the share of 👍 over the last 30 days", async () => {
    const d = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    for (const [story, user, vote] of [
      [0, "alice", "up"],
      [1, "alice", "up"],
      [2, "alice", "down"],
      [0, "bob", "up"],
    ] as const) {
      await press(voteCustomId(d.snapshot, story, vote), user);
    }
    await pool.query("INSERT INTO story_votes (topic, lead_item_id, user_id, vote, voted_at) VALUES ($1, 'v6', 'old', -1, now() - interval '40 days')", [TOPIC]);
    expect(await voteStats()).toEqual({ up: 3, down: 1, voters: 2, stories: 3 });
    const field = renderStatus(await gatherStatus(null), { llm: false, uptimeSec: 60 }).data.fields!.find((f) => f.name.startsWith("Story votes"));
    expect(field?.value).toBe("75% 👍 · 3 👍, 1 👎 on 3 stories from 2 people");
  });

  it("invites votes when there are none", async () => {
    const field = renderStatus(await gatherStatus(null), { llm: false, uptimeSec: 60 }).data.fields!.find((f) => f.name.startsWith("Story votes"));
    expect(field?.value).toMatch(/^none yet/);
  });
});

describe("export", () => {
  it("labels voted stories by majority, leaving ties out and entities for a person to fill in", async () => {
    const d = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    await press(voteCustomId(d.snapshot, 0, "up"), "alice");
    await press(voteCustomId(d.snapshot, 0, "up"), "bob");
    await press(voteCustomId(d.snapshot, 1, "down"), "alice");
    await press(voteCustomId(d.snapshot, 2, "up"), "alice"); // a tie
    await press(voteCustomId(d.snapshot, 2, "down"), "bob");
    const file = await exportVotes();
    expect(file.description).toMatch(/label them by hand/);
    expect(file.items.map((i) => [i.title, i.relevant, i.votes])).toEqual(
      expect.arrayContaining([
        ["Story v0", true, { up: 2, down: 0 }],
        ["Story v1", false, { up: 0, down: 1 }],
      ]),
    );
    expect(file.items).toHaveLength(2);
    expect(file.items[0]).toMatchObject({ topic: TOPIC, source: "gnews", entities: [] });
    expect(file.items.find((i) => i.title === "Story v0")?.text).toBe("Text of v0.");
  });
});
