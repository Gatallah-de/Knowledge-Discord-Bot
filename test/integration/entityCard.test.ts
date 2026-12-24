// /entity: the card (summary from recorded Claude responses, related entities, latest stories),
// the summary cache, and autocomplete.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { buildTopicGraph, setItemEntities } from "../../src/core/graph.js";
import { entityCard, findEntity, suggestEntities } from "../../src/core/entityCard.js";
import { renderCard } from "../../src/bot/commands/entity.js";
import { attachTopic } from "../../src/db/items.js";
import { configureLlm } from "../../src/llm/client.js";
import { replayFetch } from "../../src/llm/record.js";
import { ENTITY_NAME, ENTITY_STORIES, ENTITY_TOPIC } from "../scenarios.js";

const NOW = new Date();
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const others: Record<string, Array<{ text: string; type: string }>> = {
  "entity-1": [{ text: "Saxony-Anhalt", type: "PLACE" }, { text: "CDU", type: "ORG" }],
  "entity-2": [{ text: "Bundestag", type: "ORG" }, { text: "Federal Constitutional Court", type: "ORG" }],
  "entity-3": [{ text: "Federal Constitutional Court", type: "ORG" }],
};

beforeAll(async () => {
  await runMigrations(pool);
  configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm") });
  await pool.query("DELETE FROM entity_summaries");
  // The scenario's stories, newest first, as stored items mentioning the AfD (by its alias in the first).
  for (const [k, s] of ENTITY_STORIES.entries()) {
    const entities = [{ text: k === 0 ? "AfD" : ENTITY_NAME, type: "ORG" }, { text: "Germany", type: "PLACE" }, ...others[s.id]];
    await pool.query(
      `INSERT INTO items (id, source, url, title, raw, published_at, ai_summary, entities, analysis_source)
       VALUES ($1, $2, $3, $4, '{}', $5, $6, $7, 'llm')`,
      [s.id, s.source, `https://entity.example/${s.id}`, s.title, hoursAgo(2 + k), s.text, JSON.stringify(entities)],
    );
    await attachTopic(s.id, ENTITY_TOPIC);
    await setItemEntities(s.id, entities);
  }
  await buildTopicGraph(ENTITY_TOPIC);
});

afterAll(async () => {
  configureLlm({});
  await pool.query("DELETE FROM items WHERE id LIKE 'entity-%'");
  await closePool();
});

describe("entityCard", () => {
  it("summarizes what the stories say, with related entities and the latest 3 stories", async () => {
    const c = await entityCard("afd", ENTITY_TOPIC, "7d", { now: NOW });
    expect(c).not.toBeNull();
    expect(c!.label).toBe(ENTITY_NAME);
    expect(c!.category).toBe("organization");
    expect(c!.storyCount).toBe(3);
    expect(c!.latest.map((s) => s.id)).toEqual(["entity-1", "entity-2", "entity-3"]);
    expect(c!.related[0]).toEqual({ label: "Federal Constitutional Court", stories: 2 });
    expect(c!.related.map((r) => r.label)).not.toContain("Germany"); // the topic
    expect(c!.summary.status).toBe("written");
    if (c!.summary.status !== "skipped") expect(c!.summary.summary).toMatch(/Alternative for Germany|AfD/);
  });

  it("reuses the summary while the stories stay the same", async () => {
    const c = await entityCard(ENTITY_NAME, ENTITY_TOPIC, "7d", { now: NOW });
    expect(c!.summary.status).toBe("cached");
  });

  it("is null for an entity the topic's stories don't mention in the window", async () => {
    expect(await entityCard(ENTITY_NAME, ENTITY_TOPIC, "24h", { now: new Date(NOW.getTime() + 3 * 86_400_000) })).toBeNull();
    expect(await entityCard("Nobody In Particular", ENTITY_TOPIC, "7d", { now: NOW })).toBeNull();
  });

  it("renders a card within Discord's limits", async () => {
    const e = renderCard((await entityCard(ENTITY_NAME, ENTITY_TOPIC, "7d", { now: NOW }))!).toJSON();
    expect(e.title).toBe(ENTITY_NAME);
    expect(e.description).toContain("**Latest stories**");
    expect(e.description!.match(/^• \[/gm)).toHaveLength(3);
    expect(e.fields?.[0].name).toBe("Related");
  });
});

describe("names", () => {
  it("finds the entity by an alias or any casing", async () => {
    expect((await findEntity("AFD"))?.label).toBe(ENTITY_NAME);
    expect((await findEntity("alternative for germany"))?.label).toBe(ENTITY_NAME);
  });

  it("suggests the topic's entity names matching what was typed", async () => {
    expect(await suggestEntities("fed", ENTITY_TOPIC)).toEqual(["Federal Constitutional Court"]);
    expect(await suggestEntities("", ENTITY_TOPIC)).toContain(ENTITY_NAME);
    expect(await suggestEntities("100%_", ENTITY_TOPIC)).toEqual([]); // wildcards are literal
  });
});
