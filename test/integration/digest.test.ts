// The digest view: stories grouped by embedding, Claude summaries for multi-article stories
// (replayed from test/fixtures/llm), and the cache that keeps re-renders free.
import type { ActionRowBuilder, ButtonBuilder, EmbedBuilder } from "discord.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { toVector } from "../../src/embed/embedder.js";
import { buildDigest, buildDigestPage } from "../../src/bot/digestView.js";
import { deleteOldSnapshots } from "../../src/core/digestSnapshot.js";
import { RELEVANCE_RULE_VERSION } from "../../src/embed/relevance.js";
import { waitForJudgement } from "../../src/db/items.js";
import { clearTopicTypeCache } from "../../src/core/topicType.js";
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
  // judged on-topic, as enrichment leaves it (tests of "not checked yet" undo this)
  await pool.query("UPDATE item_topics SET relevant = true, judged_with = $2 WHERE item_id = $1", [p.id, RELEVANCE_RULE_VERSION]);
}

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM story_summaries; DELETE FROM llm_calls; DELETE FROM digest_snapshots");
  // The topic's type is known, so the only Claude calls here are story summaries.
  await pool.query(
    "INSERT INTO topic_types (topic, type, decided_by, match_terms) VALUES ($1, 'tech', 'user', '{}') ON CONFLICT (topic) DO UPDATE SET type = 'tech', match_terms = '{}'",
    [STORY_TOPIC],
  );
  clearTopicTypeCache();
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

describe("paging", () => {
  // Eight stories, so two pages: the React 20 story, TanStack, and six more.
  beforeEach(async () => {
    for (let k = 2; k < 8; k++) {
      await insert({ id: `more-${k}`, source: "gnews", url: `https://news.example/${k}`, title: `Story ${k}`, text: `Text ${k}.`, hash: `more-${k}`, score: 0.4 - k * 0.01, vec: basis(k) });
    }
  });

  const press = async (customId: string) => {
    const { handleButton } = await import("../../src/bot/commands/digest.js");
    const replies: Array<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> = [];
    const followUps: string[] = [];
    await handleButton({
      customId,
      deferUpdate: async () => {},
      editReply: async (m: never) => void replies.push(m),
      followUp: async (m: { content: string }) => void followUps.push(m.content),
    } as never);
    return { reply: replies[0], followUps };
  };
  /** [prev, refresh, next] custom ids of a digest message. */
  const buttonIds = (rows: ActionRowBuilder<ButtonBuilder>[]) =>
    rows[0].components.map((c) => (c.toJSON() as { custom_id: string }).custom_id);

  it("Next then Prev shows exactly the first page again, whatever changed in between", async () => {
    const first = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(first.embed.data.footer?.text).toContain("8 stories from 10 articles");
    expect(first.embed.data.footer?.text).toContain("page 1/2");

    // What happened live: Claude's relevance check judged most items off-topic after the
    // first page was shown, and new items arrived.
    await pool.query("UPDATE item_topics SET relevant = false WHERE item_id LIKE 'more-%' OR item_id = 'other'");
    await insert({ id: "late", source: "hn", url: "https://example.com/late", title: "A late top story", text: "New.", hash: "late", score: 0.99, vec: basis(9) });

    const [, , next] = buttonIds(first.components);
    const page2 = await press(next);
    expect(page2.reply.embeds[0].data.footer?.text).toContain("8 stories from 10 articles");
    expect(page2.reply.embeds[0].data.footer?.text).toContain("page 2/2");
    expect(page2.reply.embeds[0].data.description).toContain("**6. [Story 5]");

    const [prev] = buttonIds(page2.reply.components);
    const back = await press(prev);
    expect(back.reply.embeds[0].data.description).toBe(first.embed.data.description);
    expect(back.reply.embeds[0].data.footer?.text).toBe(first.embed.data.footer?.text);
    expect(back.reply.embeds[0].data.description).not.toContain("A late top story");
  });

  it("Refresh takes a new result set, which its own buttons then keep", async () => {
    const first = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    await pool.query("UPDATE item_topics SET relevant = false WHERE item_id LIKE 'more-%'");
    const fresh = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(fresh.snapshot).not.toBe(first.snapshot);
    expect(fresh.embed.data.footer?.text).toContain("2 stories from 4 articles");
    expect((await buildDigestPage(first.snapshot, 1))?.embed.data.footer?.text).toContain("8 stories from 10 articles");
  });

  it("marks stories Claude hadn't judged yet, and keeps the mark while paging", async () => {
    await pool.query("UPDATE item_topics SET relevant = NULL, judged_with = NULL WHERE item_id = 'other'");
    const first = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    const text = first.embed.data.description!;
    const [headline, meta] = text.split("\n\n")[1].split("\n");
    expect(headline).toContain("**2. [TanStack Router 2 is out]");
    expect(meta).toContain("⏳ not checked yet");
    expect(text.match(/not checked yet/g)).toHaveLength(1);
    expect(first.embed.data.footer?.text).toContain("1 not checked yet: Refresh shortly");

    // judged off-topic meanwhile: the shown result set keeps it, marked as it was shown
    await pool.query("UPDATE item_topics SET relevant = false, judged_with = $1 WHERE item_id = 'other'", [RELEVANCE_RULE_VERSION]);
    const again = await buildDigestPage(first.snapshot, 0);
    expect(again?.embed.data.description).toBe(text);
    // Refresh drops it, and nothing is unchecked any more
    const fresh = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(fresh.embed.data.description).not.toContain("TanStack");
    expect(fresh.embed.data.footer?.text).not.toContain("not checked");
  });

  it("waits for the relevance judgement, up to a limit", async () => {
    expect(await waitForJudgement(STORY_TOPIC, undefined, "24h", 50)).toBe(true);
    await pool.query("UPDATE item_topics SET judged_with = NULL WHERE item_id = 'other'");
    const started = Date.now();
    expect(await waitForJudgement(STORY_TOPIC, undefined, "24h", 300, 100)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    setTimeout(() => void pool.query("UPDATE item_topics SET judged_with = 'x' WHERE item_id = 'other'"), 150);
    expect(await waitForJudgement(STORY_TOPIC, undefined, "24h", 2000, 50)).toBe(true);
  });

  it("says so when a digest's snapshot has expired", async () => {
    const first = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    await pool.query("UPDATE digest_snapshots SET created_at = now() - interval '31 days'");
    expect(await deleteOldSnapshots()).toBe(1);
    expect(await buildDigestPage(first.snapshot, 1)).toBeNull();
    const r = await press(`digest:page:${first.snapshot}:1`);
    expect(r.reply).toBeUndefined();
    expect(r.followUps[0]).toMatch(/expired/);
  });

  it("still pages messages posted before snapshots, by taking one", async () => {
    const r = await press("digest:page:react::24h:1");
    expect(r.reply.embeds[0].data.footer?.text).toContain("page 2/2");
    expect(buttonIds(r.reply.components)[0]).toMatch(/^digest:page:[\w-]{12}:0$/);
  });
});

describe("page size", () => {
  // Stories of three Google News articles each, with the long redirect URLs Google News uses
  // (150–700 characters) and long titles: five of them don't fit in one embed.
  const longUrl = (n: number) => `https://news.google.com/rss/articles/CBMi${"A".repeat(560)}${n}?oc=5`;
  beforeEach(async () => {
    await pool.query("DELETE FROM items");
    for (let k = 0; k < 9; k++) {
      for (let m = 0; m < 3; m++) {
        const id = `big-${k}-${m}`;
        await pool.query(
          `INSERT INTO items (id, source, url, title, summary, raw, content_hash, enriched_hash, score, published_at, embedding)
           VALUES ($1, 'gnews', $2, $3, $4, '{}', $1, $1, $5, now() - interval '2 hours', $6::vector)`,
          [id, longUrl(k * 10 + m), `Story ${k}: a long headline about the same event that goes on and on, article ${m} of three`, `Text ${k}.`, 0.9 - k * 0.01 - m * 0.001, toVector(basis(k))],
        );
        await attachTopic(id, STORY_TOPIC);
        await pool.query("UPDATE item_topics SET relevant = true, judged_with = $2 WHERE item_id = $1", [id, RELEVANCE_RULE_VERSION]);
      }
    }
    configureLlm({ apiKey: "" }); // no Claude: summaries are the articles' own text
  });

  it("fits every page in Discord's limit, moving stories to the next page, never cutting a link", async () => {
    const first = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    expect(first.stories).toBe(9);
    const seen: number[] = [];
    let pages = 1;
    for (let p = 0; p < pages; p++) {
      const d = p === 0 ? first : (await buildDigestPage(first.snapshot, p))!;
      pages = Number(/page \d+\/(\d+)/.exec(d.embed.data.footer!.text)![1]);
      const text = d.embed.data.description!;
      expect(text.length).toBeLessThanOrEqual(4096);
      // every link complete: as many "](" as "[", each URL closed
      expect((text.match(/\[/g) ?? []).length).toBe((text.match(/\]\(https:[^)\s]+\)/g) ?? []).length);
      const numbers = [...text.matchAll(/^\*\*(\d+)\. \[/gm)].map((m) => Number(m[1]));
      expect(numbers.length).toBeLessThan(5); // these stories are too big for five a page
      // vote buttons carry the stories' numbers
      const up = (d.components[1]?.components ?? []).map((c) => (c.toJSON() as { label: string }).label);
      expect(up).toEqual(numbers.map(String));
      seen.push(...numbers);
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]); // each story once, in order
    expect(pages).toBeGreaterThan(2);
  });

  it("keeps the visible text of related links short", async () => {
    const d = await buildDigest({ topic: STORY_TOPIC, sources: [], window: "24h", page: 0 });
    const also = d.embed.data.description!.split("\n").find((l) => l.startsWith("Also: "))!;
    for (const m of also.matchAll(/\[([^\]]+)\]\(/g)) expect(m[1].length).toBeLessThanOrEqual(60);
  });
});
