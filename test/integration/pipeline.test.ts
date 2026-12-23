// End-to-end pipeline through real Postgres + Redis + BullMQ workers.
// Sources are the real adapters, served recorded responses by a fake fetch.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { closeQueueEvents, closeQueues, closeRedis, DEFAULT_JOB_OPTS, getQueue, getQueueEvents } from "../../src/queue/client.js";
import { JOBS, jobKey } from "../../src/queue/jobs.js";
import { enqueueGraph } from "../../src/queue/enqueue.js";
import { publishIngest } from "../../src/queue/publish.js";
import { listDigestSchedules, scheduleDigest, unscheduleDigest } from "../../src/queue/schedule.js";
import { runIngest, startIngestWorker, type IngestResult } from "../../src/workers/ingestWorker.js";
import { enrichItem, startEnrichWorker } from "../../src/workers/enrichWorker.js";
import { startGraphWorker } from "../../src/workers/graphWorker.js";
import { startDigestPosterWorker } from "../../src/workers/digestPosterWorker.js";
import { stopWorkers } from "../../src/workers/index.js";
import { RESCORE_SCHEDULER_ID, runMaintenance, syncMaintenanceSchedules } from "../../src/workers/maintenanceWorker.js";
import { rescoreRecent } from "../../src/core/scoring.js";
import { hn } from "../../src/sources/hn.js";
import { devto } from "../../src/sources/devto.js";
import type { NormalizedItem, SourceAdapter } from "../../src/sources/types.js";
import { hashId } from "../../src/util/hashing.js";
import { FIXTURE_NOW, testContext } from "../helpers/fakeFetch.js";

const { ctx, requests } = testContext([
  { match: "https://hn.algolia.com/", file: "hn-search.json" },
  { match: "https://dev.to/api/articles", file: "devto-articles.json" },
]);

// Two fake sources publishing the same story (different tracking params) for the dedupe check.
const sameStory = (source: string, query: string): SourceAdapter => ({
  key: source,
  displayName: source,
  async search(): Promise<NormalizedItem[]> {
    return [
      {
        id: hashId([source, "same-story"]),
        source,
        url: `https://news.example/story/42?${query}`,
        title: "Dedupe story about deduplication",
        author: null,
        published_at: new Date(FIXTURE_NOW.getTime() - 3_600_000).toISOString(),
        engagement: {},
        summary: null,
        raw: {},
      },
    ];
  },
});

// Returns the same item whatever the topic; its title can be changed between runs.
let fixedTitle = "Fixed item";
const fixedItem: SourceAdapter = {
  key: "fixed",
  displayName: "fixed",
  async search(): Promise<NormalizedItem[]> {
    return [
      {
        id: "fixed-1",
        source: "fixed",
        url: "https://fixed.example/1",
        title: fixedTitle,
        author: null,
        published_at: new Date(FIXTURE_NOW.getTime() - 3_600_000).toISOString(),
        engagement: {},
        summary: null,
        raw: {},
      },
    ];
  },
};

const sources = new Map<string, SourceAdapter>([
  ["hn", hn],
  ["devto", devto],
  ["fake_a", sameStory("fake_a", "utm_source=newsletter")],
  ["fake_b", sameStory("fake_b", "fbclid=abc")],
  ["fixed", fixedItem],
]);

let workers: Worker[] = [];

async function waitForIdle(queueNames: string[], timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let quietPolls = 0;
  while (Date.now() < deadline) {
    const counts = await Promise.all(
      queueNames.map((n) => getQueue(n).getJobCounts("waiting", "active", "delayed", "prioritized")),
    );
    const pending = counts.reduce((sum, c) => sum + Object.values(c).reduce((a, b) => a + b, 0), 0);
    quietPolls = pending === 0 ? quietPolls + 1 : 0;
    if (quietPolls >= 3) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`queues not idle after ${timeoutMs}ms: ${queueNames.join(", ")}`);
}

async function ingest(topic: string, srcs: string[]): Promise<IngestResult | undefined> {
  const events = getQueueEvents(JOBS.INGEST);
  await events.waitUntilReady();
  const id = await publishIngest({ topic, sources: srcs, window: "7d" }, { minIntervalSeconds: 0 });
  const job = await getQueue(JOBS.INGEST).getJob(id);
  const result = (await job!.waitUntilFinished(events, 30_000)) as IngestResult | undefined;
  await waitForIdle([JOBS.ENRICH, JOBS.BUILD_GRAPH]);
  return result;
}

beforeAll(async () => {
  await runMigrations(pool);
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushall();
  await redis.quit();
  workers = [
    startIngestWorker({ sources, context: () => ctx, enabled: () => [...sources.keys()] }),
    startEnrichWorker(),
    startGraphWorker(),
    startDigestPosterWorker(),
  ];
});

afterAll(async () => {
  await stopWorkers(workers);
  await closeQueueEvents();
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("ingest → enrich → graph", () => {
  let result: IngestResult | undefined;

  beforeAll(async () => {
    result = await ingest("rust", ["hn", "devto"]);
  });

  it("ingests from each requested source, applying the time window", () => {
    expect(result?.counts.hn).toMatchObject({ fetched: 3, kept: 3 });
    expect(result?.counts.devto).toMatchObject({ fetched: 3, kept: 3 });
    expect(result?.counts.hn.error).toBeUndefined();
  });

  it("stores enriched, scored items tagged with the topic", async () => {
    const { rows } = await pool.query(
      `SELECT i.source, i.canonical_hash, i.score FROM items i JOIN item_topics t ON t.item_id = i.id
       WHERE t.topic = 'rust' ORDER BY i.source`,
    );
    expect(rows).toHaveLength(6);
    for (const r of rows) {
      expect(r.canonical_hash).toMatch(/^[0-9a-f]{40}$/);
      expect(r.score).toBeGreaterThan(0);
    }
  });

  it("builds the topic's MENTIONS graph", async () => {
    const topicNode = hashId(["topic", "rust"]);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM edges WHERE src = $1 AND relation = 'MENTIONS'`,
      [topicNode],
    );
    expect(rows[0].n).toBeGreaterThan(0);
  });

  it("records no failed jobs", async () => {
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM failed_jobs");
    expect(rows[0].n).toBe(0);
  });

  it("re-ingests when the same topic is requested again", async () => {
    const before = requests.length;
    await ingest("rust", ["hn", "devto"]);
    expect(requests.length).toBeGreaterThan(before);
  });

  it("links cross-source duplicates of the same story", async () => {
    await ingest("dedupe", ["fake_a", "fake_b"]);
    const { rows } = await pool.query(
      `SELECT source, duplicate_of FROM items WHERE source IN ('fake_a', 'fake_b') ORDER BY source`,
    );
    expect(rows.filter((r) => r.duplicate_of !== null)).toHaveLength(1);
  });

  it("scores the story on its primary, counting both sources", async () => {
    const { rows } = await pool.query(
      `SELECT duplicate_of, score, score_details FROM items WHERE source IN ('fake_a', 'fake_b')`,
    );
    const primary = rows.find((r) => r.duplicate_of === null)!;
    const dup = rows.find((r) => r.duplicate_of !== null)!;
    expect(primary.score_details.sources).toEqual(["fake_a", "fake_b"]);
    expect(primary.score_details.crossSource).toBeGreaterThan(0);
    expect(dup.score).toBeNull();
  });
});

describe("re-ingesting an item", () => {
  const deps = { sources, context: () => ctx, enabled: () => [...sources.keys()] };
  const run = (topic: string) => runIngest({ topic, sources: ["fixed"], window: "7d" }, deps);
  const enrichedHash = async () =>
    (await pool.query("SELECT enriched_hash FROM items WHERE id = 'fixed-1'")).rows[0]?.enriched_hash;

  it("accumulates topics instead of overwriting them", async () => {
    await run("Alpha");
    await run("  beta ");
    await waitForIdle([JOBS.ENRICH, JOBS.BUILD_GRAPH]);
    const { rows } = await pool.query("SELECT topic FROM item_topics WHERE item_id = 'fixed-1' ORDER BY 1");
    expect(rows.map((r) => r.topic)).toEqual(["alpha", "beta"]);
  });

  it("keeps enrichment and skips re-analysis when the content is unchanged", async () => {
    const before = await enrichedHash();
    expect(before).toBeTruthy();
    const r = await run("alpha");
    expect(r.counts.fixed).toMatchObject({ kept: 1, queuedEnrich: 0 });
    const { rows } = await pool.query("SELECT canonical_hash FROM items WHERE id = 'fixed-1'");
    expect(rows[0].canonical_hash).toMatch(/^[0-9a-f]{40}$/); // not wiped by the upsert
    expect(await enrichedHash()).toBe(before);
  });

  it("queues enrichment again when the content changed", async () => {
    fixedTitle = "Fixed item, edited";
    const r = await run("alpha");
    expect(r.counts.fixed).toMatchObject({ kept: 1, queuedEnrich: 1 });
  });
});

describe("duplicate detection", () => {
  const insert = (id: string, url: string) =>
    pool.query("INSERT INTO items (id, source, url, title, raw, content_hash) VALUES ($1, 'x', $2, 'Same', '{}', 'h')", [id, url]);

  it("picks exactly one primary when copies of a story are enriched concurrently", async () => {
    const ids = ["race-1", "race-2", "race-3", "race-4"];
    for (const [n, id] of ids.entries()) await insert(id, `https://race.example/p?utm_source=${n}`);
    // Hold each update for a moment, so every lookup runs before any update commits.
    await pool.query(`
      CREATE FUNCTION test_slow() RETURNS trigger AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_slow BEFORE UPDATE ON items FOR EACH ROW WHEN (NEW.id LIKE 'race-%') EXECUTE FUNCTION test_slow();`);
    try {
      await Promise.all(ids.map(() => pool.query("SELECT 1"))); // open enough connections up front
      await Promise.all(ids.map((id) => enrichItem(id)));
    } finally {
      await pool.query("DROP TRIGGER test_slow ON items; DROP FUNCTION test_slow();");
    }
    const { rows } = await pool.query("SELECT id, duplicate_of FROM items WHERE id = ANY($1) ORDER BY id", [ids]);
    const primaries = rows.filter((r) => r.duplicate_of === null);
    expect(primaries).toHaveLength(1);
    for (const r of rows) if (r.duplicate_of) expect(r.duplicate_of).toBe(primaries[0].id);
  });

  it("deletes duplicates along with their primary", async () => {
    const { rows } = await pool.query("SELECT id FROM items WHERE id LIKE 'race-%' AND duplicate_of IS NULL");
    await pool.query("DELETE FROM items WHERE id = $1", [rows[0].id]);
    const left = await pool.query("SELECT count(*)::int AS n FROM items WHERE id LIKE 'race-%'");
    expect(left.rows[0].n).toBe(0);
  });
});

describe("rescoring", () => {
  it("lowers stored scores as items age", async () => {
    const score = async () => (await pool.query("SELECT score FROM items WHERE id = 'fixed-1'")).rows[0].score;
    const before = await score();
    const tomorrow = new Date(Date.now() + 24 * 3_600_000);
    expect(await rescoreRecent(24 * 30, 2, tomorrow)).toBeGreaterThan(2); // pages through all items
    expect(await score()).toBeLessThan(before);
    await rescoreRecent(24 * 30);
    expect(await score()).toBeCloseTo(before, 2);
  });

  it("runs as a maintenance job", async () => {
    expect(await runMaintenance({ task: "rescore" })).toMatchObject({ task: "rescore" });
  });

  it("keeps one rescore scheduler, updated or removed to match the config", async () => {
    const q = getQueue(JOBS.MAINTENANCE);
    await syncMaintenanceSchedules(30);
    await syncMaintenanceSchedules(15);
    const all = await q.getJobSchedulers();
    expect(all.map((x) => x.key)).toEqual([RESCORE_SCHEDULER_ID]);
    expect(Number(all[0].every)).toBe(15 * 60_000);
    await syncMaintenanceSchedules(0);
    expect(await q.getJobSchedulers()).toEqual([]);
  });
});

describe("job deduplication", () => {
  it("serves a repeated ingest within the refresh interval from the earlier job", async () => {
    const j = { topic: "throttled", sources: ["fixed"], window: "7d" as const };
    const opts = { minIntervalSeconds: 2 };
    const first = await publishIngest(j, opts);
    await (await getQueue(JOBS.INGEST).getJob(first))!.waitUntilFinished(getQueueEvents(JOBS.INGEST), 30_000);
    expect(await publishIngest({ ...j, sources: ["FIXED"] }, opts)).toBe(first);
    await new Promise((r) => setTimeout(r, 2_100));
    expect(await publishIngest(j, opts)).not.toBe(first);
    await waitForIdle([JOBS.INGEST, JOBS.ENRICH, JOBS.BUILD_GRAPH]);
  });

  it("collapses a burst of graph requests into at most one running and one pending job", async () => {
    const q = getQueue(JOBS.BUILD_GRAPH);
    const ids = new Set<string>();
    for (let n = 0; n < 25; n++) ids.add((await enqueueGraph("Rust")).id!);
    expect(ids.size).toBeLessThanOrEqual(2);
    await waitForIdle([JOBS.BUILD_GRAPH]);
    const done = await q.getJobs(["completed"], 0, 500);
    expect(done.filter((job) => ids.has(job.id!)).length).toBe(ids.size);
  });
});

describe("digests", () => {
  let server: Server;
  let received: unknown[] = [];
  let webhookUrl = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        received.push(JSON.parse(body));
        res.writeHead(204).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    webhookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("posts the top items for a topic to the webhook", async () => {
    received = [];
    const events = getQueueEvents(JOBS.DIGEST_POST);
    await events.waitUntilReady();
    const job = await getQueue(JOBS.DIGEST_POST).add(JOBS.DIGEST_POST, {
      topic: "rust",
      sources: ["hn", "devto"],
      window: "30d",
      webhookUrl,
    });
    await job.waitUntilFinished(events, 15_000);
    expect(received).toHaveLength(1);
    const embed = (received[0] as { embeds: Array<{ title: string; description: string; footer: { text: string } }> }).embeds[0];
    expect(embed.title).toContain("rust");
    expect(embed.description).toMatch(/^\*\*1\.\*\* \[/);
    expect(embed.footer.text).toContain("total: 6");
  });

  it("schedules digests idempotently with a job scheduler", async () => {
    const p = { topic: "Rust", sources: ["hn", "devto"], window: "24h" as const, pattern: "0 9 * * 1" };
    const id = await scheduleDigest(p);
    await scheduleDigest({ ...p, sources: ["devto", "hn"], pattern: "30 8 * * *" });
    const schedules = await listDigestSchedules();
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({ key: id, pattern: "30 8 * * *" });
    expect(await unscheduleDigest(id)).toBe(true);
    expect(await listDigestSchedules()).toHaveLength(0);
  });
});

describe("failures", () => {
  beforeAll(async () => {
    // Make any enrichment of item 'boom' fail inside Postgres.
    await pool.query(`
      CREATE OR REPLACE FUNCTION test_boom() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_boom BEFORE UPDATE ON items
        FOR EACH ROW WHEN (NEW.id = 'boom') EXECUTE FUNCTION test_boom();
      INSERT INTO items (id, source, url, title, raw) VALUES ('boom', 'hn', 'https://boom.example', 'Boom', '{}');
    `);
  });

  afterAll(async () => {
    await pool.query(`DROP TRIGGER test_boom ON items; DROP FUNCTION test_boom(); DELETE FROM items WHERE id = 'boom';`);
  });

  it("retries failing enrich jobs, then records them once in failed_jobs", async () => {
    const events = getQueueEvents(JOBS.ENRICH);
    await events.waitUntilReady();
    const job = await getQueue(JOBS.ENRICH).add(
      JOBS.ENRICH,
      { itemId: "boom" },
      { ...DEFAULT_JOB_OPTS, jobId: jobKey("enrich", "boom"), backoff: { type: "fixed", delay: 100 } },
    );
    await expect(job.waitUntilFinished(events, 20_000)).rejects.toThrow(/boom/);
    const finished = await getQueue(JOBS.ENRICH).getJob(job.id!);
    expect(finished?.attemptsMade).toBe(3);
    await new Promise((r) => setTimeout(r, 300)); // failed handler persists asynchronously
    const { rows } = await pool.query(`SELECT error FROM failed_jobs WHERE queue = 'enrich' AND job_id = $1`, [job.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].error).toContain("boom");
  });
});
