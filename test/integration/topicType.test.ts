// Topic types: classified once by Claude (replayed from test/fixtures/llm), stored, and
// correctable; the type picks the sources and how relevance is judged.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { clearTopicTypeCache, resolveTopic, setTopicType, sourcesForTopic } from "../../src/core/topicType.js";
import { applyTypeOption } from "../../src/bot/commands/digest.js";
import { attachTopic } from "../../src/db/items.js";

let replay: ReturnType<typeof replayFetch>;

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  replay = replayFetch("test/fixtures/llm");
  configureLlm({ apiKey: "replay-only", fetch: replay });
  await pool.query("DELETE FROM topic_types; DELETE FROM items");
  clearTopicTypeCache();
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("resolveTopic", () => {
  it("classifies a topic with Claude once, with its other names, and stores it", async () => {
    const t = await resolveTopic("Germany");
    expect(t).toMatchObject({ topic: "germany", type: "news", decidedBy: "claude" });
    expect(t.aliases).toEqual(expect.arrayContaining(["deutschland", "ألمانيا"]));
    clearTopicTypeCache();
    await resolveTopic("germany");
    expect(replay.calls).toHaveLength(1);
    const { rows } = await pool.query("SELECT type, decided_by FROM topic_types WHERE topic = 'germany'");
    expect(rows).toEqual([{ type: "news", decided_by: "claude" }]);
  });

  it("tells gaming and science topics from software", async () => {
    expect((await resolveTopic("zelda")).type).toBe("gaming");
    expect((await resolveTopic("jwst")).type).toBe("science");
    expect((await resolveTopic("kubernetes")).type).toBe("tech");
  });

  it("falls back to tech without Claude, and doesn't store that", async () => {
    configureLlm({ apiKey: "" });
    expect(await resolveTopic("germany")).toMatchObject({ type: "tech", decidedBy: "fallback" });
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM topic_types");
    expect(rows[0].n).toBe(0);
  });

  it("picks the sources of the topic's type", async () => {
    expect(await sourcesForTopic("germany")).toEqual(["gnews", "rss"]);
    expect(await sourcesForTopic("kubernetes")).toEqual(["hn", "github", "lobsters", "devto", "rss"]);
  });
});

describe("the type option", () => {
  it("stores a user's correction, which a later classification doesn't undo", async () => {
    await resolveTopic("germany");
    expect(await setTopicType("germany", "other")).toBe(true);
    expect(await setTopicType("germany", "other")).toBe(false);
    clearTopicTypeCache();
    expect(await resolveTopic("germany")).toMatchObject({ type: "other", decidedBy: "user" });
    expect((await resolveTopic("germany")).aliases).toContain("deutschland");
  });

  it("re-judges the topic's items under the new type", async () => {
    // A news item about a game: as a news topic "zelda" must be an equal entity; as gaming,
    // a game named after it counts.
    await pool.query(
      `INSERT INTO items (id, source, url, title, raw, analysis_source, technologies, entities)
       VALUES ('totk', 'gnews', 'https://x.example/totk', 'Tears of the Kingdom sells 25 million', '{}', 'llm', '{}',
               '[{"text": "The Legend of Zelda: Tears of the Kingdom", "type": "PRODUCT"}]')`,
    );
    await attachTopic("totk", "zelda");
    await setTopicType("zelda", "news");
    await applyTypeOption("zelda", "news"); // no change: nothing to re-judge
    await pool.query("UPDATE item_topics SET relevant = false WHERE item_id = 'totk'");
    await applyTypeOption("zelda", "gaming");
    const { rows } = await pool.query("SELECT relevant FROM item_topics WHERE item_id = 'totk'");
    expect(rows[0].relevant).toBe(true);
  });
});
