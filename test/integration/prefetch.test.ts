// Background prefetch: followed topics are fetched every PREFETCH_EVERY_HOURS, each complete
// fetch is recorded, and /digest serves a recently fetched topic at once from stored items.
import type { EmbedBuilder } from "discord.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { closeQueues, closeRedis, getQueue } from "../../src/queue/client.js";
import { JOBS } from "../../src/queue/jobs.js";
import { configureLlm } from "../../src/llm/client.js";
import { toVector } from "../../src/embed/embedder.js";
import { RELEVANCE_RULE_VERSION } from "../../src/embed/relevance.js";
import { clearTopicTypeCache, sourcesForType } from "../../src/core/topicType.js";
import { follow } from "../../src/core/subscriptions.js";
import { fetchedAgo, freshForMs, isFresh, lastFetch } from "../../src/core/topicFetches.js";
import { runIngest } from "../../src/workers/ingestWorker.js";
import { PREFETCH_SCHEDULER_ID, RESCORE_SCHEDULER_ID, prefetchPattern, runPrefetch, syncMaintenanceSchedules } from "../../src/workers/maintenanceWorker.js";
import { buildDigest } from "../../src/bot/digestView.js";
import type { NormalizedItem, SourceAdapter } from "../../src/sources/types.js";

const TOPIC = "prefetchtopic";
const basis = (k: number) => Array.from({ length: 384 }, (_, i) => (i === k ? 1 : 0));

/** A fake for each of the tech type's sources, each returning one fresh item. */
function fakeSources(): Map<string, SourceAdapter> {
  return new Map(
    sourcesForType("tech").map((key) => [
      key,
      {
        key,
        displayName: key,
        async search({ topic }): Promise<NormalizedItem[]> {
          return [
            {
              id: `${key}-1`,
              source: key,
              url: `https://${key}.example/${topic}`,
              title: `${topic} on ${key}`,
              author: null,
              published_at: new Date(Date.now() - 3_600_000).toISOString(),
              engagement: {},
              summary: null,
              raw: {},
            },
          ];
        },
      },
    ]),
  );
}
const deps = (sources = fakeSources()) => ({ sources, enabled: () => [...sources.keys()] });

async function insertJudged(id: string, k: number) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, summary, raw, content_hash, enriched_hash, score, published_at, embedding, analysis_source)
     VALUES ($1, 'hn', $2, $3, NULL, '{}', $1, $1, 0.5, now() - interval '2 hours', $4::vector, 'claude')`,
    [id, `https://example.com/${id}`, `Story ${id}`, toVector(basis(k))],
  );
  await attachTopic(id, TOPIC);
  await pool.query("UPDATE item_topics SET relevant = true, judged_with = $2 WHERE item_id = $1", [id, RELEVANCE_RULE_VERSION]);
}

/** Run /digest as Discord would, returning the reply and how long it took. */
async function digestCommand(topic: string) {
  const { execute } = await import("../../src/bot/commands/digest.js");
  let reply: { embeds: EmbedBuilder[] } | undefined;
  const started = Date.now();
  await execute({
    user: { id: `prefetch-${Math.random()}` },
    options: { getString: (n: string) => (n === "topic" ? topic : null) },
    reply: async () => {},
    deferReply: async () => {},
    editReply: async (m: { embeds: EmbedBuilder[] }) => void (reply = m),
  } as never);
  return { reply: reply!, ms: Date.now() - started };
}

beforeAll(async () => {
  await runMigrations(pool);
  configureLlm({ apiKey: "" }); // the topic's type is stored; nothing here needs Claude
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM topic_fetches; DELETE FROM subscriptions; DELETE FROM digest_snapshots");
  await pool.query(
    "INSERT INTO topic_types (topic, type, decided_by, match_terms) VALUES ($1, 'tech', 'user', '{}') ON CONFLICT (topic) DO UPDATE SET type = 'tech', match_terms = '{}'",
    [TOPIC],
  );
  clearTopicTypeCache();
  await getQueue(JOBS.INGEST).obliterate({ force: true });
});
afterAll(async () => {
  configureLlm({});
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("fetch records", () => {
  it("records a fetch with all of the type's sources", async () => {
    await runIngest({ topic: TOPIC, sources: sourcesForType("tech"), window: "24h" }, deps());
    const at = await lastFetch(TOPIC, "24h");
    expect(isFresh(at)).toBe(true);
    expect(await lastFetch(TOPIC, "7d")).toBeNull(); // sources search per window
  });

  it("doesn't count a fetch from some of the sources, or one where every source failed", async () => {
    await runIngest({ topic: TOPIC, sources: ["hn"], window: "24h" }, deps());
    expect(await lastFetch(TOPIC, "24h")).toBeNull();

    const failing = new Map([...fakeSources()].map(([k, s]) => [k, { ...s, search: async () => Promise.reject(new Error("down")) }]));
    await runIngest({ topic: TOPIC, sources: sourcesForType("tech"), window: "24h" }, deps(failing));
    expect(await lastFetch(TOPIC, "24h")).toBeNull();
  });

  it("counts as fresh for the prefetch interval plus slack", () => {
    const now = Date.now();
    expect(freshForMs()).toBe(3 * 3_600_000 + 30 * 60_000);
    expect(isFresh(new Date(now - 3 * 3_600_000), now)).toBe(true);
    expect(isFresh(new Date(now - 4 * 3_600_000), now)).toBe(false);
    expect(isFresh(null, now)).toBe(false);
    expect(fetchedAgo(new Date(now - 42 * 60_000), now)).toBe("42 min ago");
    expect(fetchedAgo(new Date(now - 150 * 60_000), now)).toBe("3 h ago");
  });
});

describe("prefetch", () => {
  it("fetches every followed topic with its type's sources", async () => {
    await follow({ guildId: "g", channelId: "c1", topic: TOPIC, hourUtc: 9, userId: "u" });
    await follow({ guildId: "g", channelId: "c2", topic: TOPIC, hourUtc: 18, userId: "u" }); // same topic, once
    expect(await runPrefetch()).toEqual({ task: "prefetch", ingests: 1 });
    const jobs = await getQueue(JOBS.INGEST).getJobs(["waiting", "delayed", "prioritized"]);
    expect(jobs.map((j) => j.data)).toEqual([{ topic: TOPIC, sources: sourcesForType("tech"), window: "24h" }]);
  });

  it("runs on its own schedule, every 3 hours on the hour (UTC), which 0 removes", async () => {
    const q = getQueue(JOBS.MAINTENANCE);
    await syncMaintenanceSchedules(30, 3);
    const all = await q.getJobSchedulers();
    expect(Object.fromEntries(all.map((s) => [s.key, s.pattern ?? Number(s.every)]))).toEqual({
      [RESCORE_SCHEDULER_ID]: 30 * 60_000,
      [PREFETCH_SCHEDULER_ID]: "0 */3 * * *",
    });
    const next = new Date(Number(all.find((s) => s.key === PREFETCH_SCHEDULER_ID)!.next));
    expect([next.getUTCHours() % 3, next.getUTCMinutes(), next.getUTCSeconds()]).toEqual([0, 0, 0]);
    expect(prefetchPattern(24)).toBe("0 0 * * *");
    await syncMaintenanceSchedules(30, 0);
    expect((await q.getJobSchedulers()).map((s) => s.key)).toEqual([RESCORE_SCHEDULER_ID]);
    await syncMaintenanceSchedules(0, 0);
  });
});

describe("/digest on a prefetched topic", () => {
  beforeEach(async () => {
    for (let k = 0; k < 3; k++) await insertJudged(`p-${k}`, k);
  });

  it("answers at once from stored items, and fetches newer ones in the background", async () => {
    await pool.query("INSERT INTO topic_fetches (topic, time_window, fetched_at) VALUES ($1, '24h', now() - interval '40 minutes')", [TOPIC]);
    const { reply, ms } = await digestCommand(TOPIC);
    // the slow path waits up to 2.5 s for the fetch alone (no ingest worker runs here)
    expect(ms).toBeLessThan(1500);
    expect(reply.embeds[0].data.footer?.text).toContain("3 stories");
    expect(reply.embeds[0].data.footer?.text).toContain("fetched 40 min ago");
    expect(await getQueue(JOBS.INGEST).getJobCounts("waiting", "delayed", "prioritized")).not.toEqual({ waiting: 0, delayed: 0, prioritized: 0 });
  });

  it("waits for a fresh fetch when the last one is too old", async () => {
    await pool.query("INSERT INTO topic_fetches (topic, time_window, fetched_at) VALUES ($1, '24h', now() - interval '5 hours')", [TOPIC]);
    const { ms } = await digestCommand(TOPIC);
    expect(ms).toBeGreaterThanOrEqual(2400);
  });

  it("shows the fetch age on every page and in the daily post, but not for a fetch just made", async () => {
    await pool.query("INSERT INTO topic_fetches (topic, time_window, fetched_at) VALUES ($1, '24h', now() - interval '2 hours')", [TOPIC]);
    const d = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 }, { title: `Daily digest: ${TOPIC}` });
    expect(d.embed.data.footer?.text).toContain("fetched 2 h ago");
    await pool.query("UPDATE topic_fetches SET fetched_at = now()");
    const now = await buildDigest({ topic: TOPIC, sources: [], window: "24h", page: 0 });
    expect(now.embed.data.footer?.text).not.toContain("fetched");
  });
});
