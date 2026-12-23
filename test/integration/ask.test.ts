// /ask: retrieval over stored embeddings, Claude's cited answer (replayed), and the fallbacks.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { embedOne, toVector } from "../../src/embed/embedder.js";
import { ask, retrieve } from "../../src/llm/ask.js";
import { renderAnswer } from "../../src/bot/commands/ask.js";
import { ASK_OFF_TOPIC, ASK_QUESTION, ASK_SOURCES } from "../scenarios.js";

let replay: ReturnType<typeof replayFetch>;

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM llm_calls");
  for (const s of ASK_SOURCES) {
    await pool.query(
      `INSERT INTO items (id, source, url, title, summary, raw, published_at, embedding)
       VALUES ($1, $2, $3, $4, $5, '{}', $6, $7::vector)`,
      [s.id, s.source, s.url, s.title, s.text, s.published_at, toVector(await embedOne(`${s.title}. ${s.text}`))],
    );
  }
  await attachTopic("ask-k8s", "kubernetes");
  replay = replayFetch("test/fixtures/llm");
  configureLlm({ apiKey: "replay-only", fetch: replay });
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("retrieve", () => {
  it("returns the nearest stories, newest first", async () => {
    const r = await retrieve(ASK_QUESTION, { sinceDays: null });
    expect(r.map((s) => s.id)).toEqual(ASK_SOURCES.map((s) => s.id));
  });

  it("skips stories judged off-topic everywhere they were found", async () => {
    await attachTopic("ask-rust", "react");
    await pool.query("UPDATE item_topics SET relevant = false WHERE item_id = 'ask-rust'");
    expect((await retrieve(ASK_QUESTION, { sinceDays: null })).map((s) => s.id)).not.toContain("ask-rust");
  });

  it("can be limited to a topic and to recent stories", async () => {
    expect((await retrieve(ASK_QUESTION, { topic: "kubernetes", sinceDays: null })).map((s) => s.id)).toEqual(["ask-k8s"]);
    await pool.query(
      "UPDATE items SET published_at = CASE WHEN id = 'ask-rust' THEN now() - interval '2 days' ELSE now() - interval '60 days' END",
    );
    expect((await retrieve(ASK_QUESTION, { sinceDays: 30 })).map((s) => s.id)).toEqual(["ask-rust"]);
  });
});

describe("ask", () => {
  it("answers with citations that point at the right stories", async () => {
    const r = await ask(ASK_QUESTION, { sinceDays: null });
    expect(r.status).toBe("answered");
    if (r.status !== "answered") return;
    expect(r.answer).toMatch(/\[1\]/);
    expect(r.cited.map((s) => s.id)).toEqual(["ask-react-hn", "ask-react-lobsters"]);
    const text = renderAnswer(ASK_QUESTION, r).data.description!;
    expect(text).toContain("**Sources**\n[1] [React 20 ships a compiler that removes most useMemo calls](https://example.com/react-20-compiler) · HN, 2026-12-03");
    expect(text).toContain("[2] [Notes on the React 20 release]");
    const { rows } = await pool.query("SELECT purpose, ok FROM llm_calls");
    expect(rows).toEqual([{ purpose: "ask", ok: true }]);
  });

  it("says so when the stories don't cover the question", async () => {
    const r = await ask(ASK_OFF_TOPIC, { sinceDays: null });
    expect(r.status).toBe("not_covered");
    expect(renderAnswer(ASK_OFF_TOPIC, r).data.description).toContain("**Closest stories**");
  });

  it("lists the closest stories without Claude", async () => {
    configureLlm({ apiKey: "" });
    const r = await ask(ASK_QUESTION, { sinceDays: null });
    expect(r.status).toBe("no_llm");
    expect(renderAnswer(ASK_QUESTION, r).data.description).toMatch(/^Answers need a Claude API key/);
    expect(replay.calls).toHaveLength(0);
  });

  it("asks nothing when no stories are stored", async () => {
    await pool.query("DELETE FROM items");
    expect((await ask(ASK_QUESTION, { sinceDays: null })).status).toBe("no_sources");
    expect(replay.calls).toHaveLength(0);
  });
});
