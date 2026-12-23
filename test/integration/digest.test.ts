// The digest view: stories grouped by embedding, Claude summaries for multi-article stories
// (replayed from test/fixtures/llm), and the cache that keeps re-renders free.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { toVector } from "../../src/embed/embedder.js";
import { buildDigest } from "../../src/bot/digestView.js";
import { STORY_ARTICLES, STORY_TOPIC } from "../scenarios.js";

const basis = (k: number) => Array.from({ length: 384 }, (_, i) => (i === k ? 1 : 0));
let replay: ReturnType<typeof replayFetch>;

async function insert(p: { id: string; source: string; url: string; title: string; text: string; hash: string; score: number; vec: number[] }) {
  await pool.query(
    `INSERT INTO items (id, source, url, title, summary, raw, content_hash, enriched_hash, score, published_at, embedding)
     VALUES ($1, $2, $3, $4, $5, '{}', $6, $6, $7, now() - interval '2 hours', $8::vector)`,
    [p.id, p.source, p.url, p.title, p.text, p.hash, p.score, toVector(p.vec)],
  );
  await attachTopic(p.id, STORY_TOPIC);
}

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM story_summaries; DELETE FROM llm_calls");
  replay = replayFetch("test/fixtures/llm");
  configureLlm({ apiKey: "replay-only", fetch: replay });
  for (const [n, a] of STORY_ARTICLES.entries()) {
    await insert({ id: a.id, source: a.source, url: a.url, title: a.title!, text: a.text!, hash: a.contentHash, score: 0.9 - n * 0.1, vec: basis(0) });
  }
  await insert({ id: "other", source: "hn", url: "https://example.com/other", title: "TanStack Router 2 is out", text: "Type-safe routing.", hash: "other", score: 0.5, vec: basis(1) });
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("buildDigest", () => {
  it("groups the three React 20 articles into one story with one Claude summary", async () => {
    const d = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(d.stories).toBe(2);
    const text = d.embed.data.description!;
    expect(text).toMatch(/^\*\*1\. \[React 20 ships a compiler/);
    expect(text).toContain("HN, DEV, Lobsters");
    expect(text).toMatch(/\n> .*compiler/i);
    expect(text).toContain("Also: [React Compiler is now on by default");
    expect(text).toContain("**2. [TanStack Router 2 is out]");
    expect(d.embed.data.footer?.text).toContain("2 stories from 4 articles");
    expect(replay.calls).toHaveLength(1);
  });

  it("serves the summary from the cache when the digest is shown again", async () => {
    await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(replay.calls).toHaveLength(1);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM llm_calls WHERE purpose = 'story_summary'");
    expect(rows[0].n).toBe(1);
  });

  it("still renders without Claude, using the articles' own text", async () => {
    configureLlm({ apiKey: "" });
    const d = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(d.embed.data.description).toContain("**1. [React 20 ships a compiler");
  });

  it("filters by source and pages through stories", async () => {
    const d = await buildDigest({ topic: STORY_TOPIC, sources: ["devto"], window: "24h", page: 5 });
    expect(d.stories).toBe(1);
    expect(d.embed.data.footer?.text).toContain("page 1/1");
  });
});
