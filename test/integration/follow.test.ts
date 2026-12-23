// /follow: subscriptions, their daily job schedulers, and posting digests to channels.
import { UnrecoverableError } from "bullmq";
import { DiscordAPIError } from "discord.js";
import type { RESTPostAPIChannelMessageJSONBody } from "discord-api-types/v10";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { closeQueues, closeRedis, getQueue } from "../../src/queue/client.js";
import { JOBS } from "../../src/queue/jobs.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { toVector } from "../../src/embed/embedder.js";
import {
  follow, followSchedulerId, listFollows, MAX_FOLLOWS_PER_GUILD, syncFollowSchedules, unfollow,
} from "../../src/core/subscriptions.js";
import { postFollowDigest, setChannelPoster } from "../../src/workers/digestPosterWorker.js";
import { runPrefetch } from "../../src/workers/maintenanceWorker.js";
import { STORY_ARTICLES, STORY_TOPIC } from "../scenarios.js";

const GUILD = "100000000000000001";
const CHANNEL = "200000000000000001";
const posts: Array<{ channelId: string; body: RESTPostAPIChannelMessageJSONBody }> = [];
const q = () => getQueue(JOBS.DIGEST_POST);
const apiError = (code: number, status: number) =>
  new DiscordAPIError({ code, message: `error ${code}` }, code, status, "POST", "/channels/x/messages", {});

async function seedStory() {
  for (const [n, a] of STORY_ARTICLES.entries()) {
    await pool.query(
      `INSERT INTO items (id, source, url, title, summary, raw, content_hash, enriched_hash, score, published_at, embedding)
       VALUES ($1, $2, $3, $4, $5, '{}', $6, $6, $7, now() - interval '2 hours', $8::vector)`,
      [a.id, a.source, a.url, a.title, a.text, a.contentHash, 0.9 - n * 0.1, toVector(Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)))],
    );
    await attachTopic(a.id, STORY_TOPIC);
  }
}

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  await pool.query("DELETE FROM subscriptions; DELETE FROM items; DELETE FROM story_summaries");
  for (const s of await q().getJobSchedulers(0, -1)) await q().removeJobScheduler(s.key);
  posts.length = 0;
  setChannelPoster(async (channelId, body) => {
    posts.push({ channelId, body });
  });
  configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm") });
});
afterAll(async () => {
  setChannelPoster(undefined);
  configureLlm({});
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("subscriptions", () => {
  it("follows a topic with a daily UTC scheduler, and re-times instead of duplicating", async () => {
    const a = await follow({ guildId: GUILD, channelId: CHANNEL, topic: " React ", hourUtc: 9, userId: "u" });
    expect(a).toMatchObject({ status: "created", subscription: { topic: "react", hour_utc: 9 } });
    const b = await follow({ guildId: GUILD, channelId: CHANNEL, topic: "react", hourUtc: 17, userId: "u" });
    expect(b.status).toBe("updated");
    const schedulers = await q().getJobSchedulers(0, -1);
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({ key: followSchedulerId(a.status !== "limit" ? a.subscription.id : ""), pattern: "0 17 * * *", tz: "UTC" });
    expect(await listFollows(GUILD)).toHaveLength(1);
  });

  it("unfollows and removes the scheduler", async () => {
    await follow({ guildId: GUILD, channelId: CHANNEL, topic: "rust", hourUtc: 9, userId: "u" });
    expect(await unfollow({ channelId: CHANNEL, topic: "Rust" })).toBe(true);
    expect(await unfollow({ channelId: CHANNEL, topic: "rust" })).toBe(false);
    expect(await q().getJobSchedulers(0, -1)).toHaveLength(0);
  });

  it(`allows ${MAX_FOLLOWS_PER_GUILD} topics per server`, async () => {
    for (let n = 0; n < MAX_FOLLOWS_PER_GUILD; n++) {
      expect((await follow({ guildId: GUILD, channelId: CHANNEL, topic: `t${n}`, hourUtc: 9, userId: "u" })).status).toBe("created");
    }
    expect((await follow({ guildId: GUILD, channelId: CHANNEL, topic: "one-more", hourUtc: 9, userId: "u" })).status).toBe("limit");
  });

  it("reconciles schedulers with the table at startup, dropping orphans", async () => {
    const r = await follow({ guildId: GUILD, channelId: CHANNEL, topic: "react", hourUtc: 9, userId: "u" });
    for (const s of await q().getJobSchedulers(0, -1)) await q().removeJobScheduler(s.key); // Redis lost
    await q().upsertJobScheduler("digest:rust:24h:hn", { pattern: "0 9 * * *" }, { name: JOBS.DIGEST_POST, data: {} }); // old /schedule
    expect(await syncFollowSchedules()).toEqual({ scheduled: 1, removed: 1 });
    expect((await q().getJobSchedulers(0, -1)).map((s) => s.key)).toEqual([followSchedulerId(r.status !== "limit" ? r.subscription.id : "")]);
  });

  it("keeps followed topics fresh by prefetching them", async () => {
    await follow({ guildId: GUILD, channelId: CHANNEL, topic: "react", hourUtc: 9, userId: "u" });
    expect(await runPrefetch()).toEqual({ task: "prefetch", ingests: 1 });
  });
});

describe("posting", () => {
  it("posts the digest, with stories, summary and buttons, to the channel", async () => {
    await seedStory();
    const r = await follow({ guildId: GUILD, channelId: CHANNEL, topic: STORY_TOPIC, hourUtc: 9, userId: "u" });
    if (r.status === "limit") throw new Error("limit");
    expect(await postFollowDigest(r.subscription.id)).toEqual({ status: "posted", stories: 1 });
    expect(posts).toHaveLength(1);
    expect(posts[0].channelId).toBe(CHANNEL);
    const embed = posts[0].body.embeds![0];
    expect(embed.title).toBe("Daily digest: react");
    expect(embed.description).toMatch(/^\*\*1\. \[React 20 ships a compiler[\s\S]*\n> /);
    expect(posts[0].body.components).toHaveLength(3); // Prev/Refresh/Next, then 👍 and 👎 for the one story
    const { rows } = await pool.query("SELECT last_posted_at FROM subscriptions WHERE id = $1", [r.subscription.id]);
    expect(rows[0].last_posted_at).not.toBeNull();
  });

  it("skips days with nothing to show", async () => {
    const r = await follow({ guildId: GUILD, channelId: CHANNEL, topic: "cobol", hourUtc: 9, userId: "u" });
    if (r.status === "limit") throw new Error("limit");
    expect(await postFollowDigest(r.subscription.id)).toEqual({ status: "skipped", reason: "empty" });
    expect(posts).toHaveLength(0);
  });

  it("unfollows a deleted channel, and gives up without retrying when it lacks permission", async () => {
    await seedStory();
    const r = await follow({ guildId: GUILD, channelId: CHANNEL, topic: STORY_TOPIC, hourUtc: 9, userId: "u" });
    if (r.status === "limit") throw new Error("limit");
    setChannelPoster(async () => {
      throw apiError(50013, 403);
    });
    await expect(postFollowDigest(r.subscription.id)).rejects.toBeInstanceOf(UnrecoverableError);
    setChannelPoster(async () => {
      throw apiError(10003, 404);
    });
    expect(await postFollowDigest(r.subscription.id)).toEqual({ status: "skipped", reason: "channel_gone" });
    expect(await listFollows(GUILD)).toHaveLength(0);
    expect(await q().getJobSchedulers(0, -1)).toHaveLength(0);
  });
});
