import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, pool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { closeQueues, closeRedis } from "../../src/queue/client.js";
import { configureLlm } from "../../src/llm/client.js";
import { gatherStatus } from "../../src/core/status.js";
import { renderStatus } from "../../src/bot/commands/status.js";

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  await pool.query("DELETE FROM items; DELETE FROM llm_calls; DELETE FROM subscriptions");
  configureLlm({ capUsd: 5 });
});
afterAll(async () => {
  configureLlm({});
  await closeQueues();
  await closeRedis();
  await closePool();
});

describe("/status", () => {
  it("reports stored stories, Claude spend against the cap, follows and queues", async () => {
    await pool.query(
      `INSERT INTO items (id, source, url, title, raw, analysis_source, created_at) VALUES
        ('s1', 'hn', 'https://e.x/1', 'a', '{}', 'llm', now() - interval '1 hour'),
        ('s2', 'hn', 'https://e.x/2', 'b', '{}', 'heuristic', now() - interval '3 days')`,
    );
    await pool.query(
      `INSERT INTO llm_calls (purpose, model, cost_usd, created_at) VALUES
        ('analyze', 'claude-haiku-5-5', 0.0002, now()), ('ask', 'claude-haiku-5-5', 0.0003, now())`,
    );
    await pool.query("INSERT INTO subscriptions (guild_id, channel_id, topic, hour_utc, created_by) VALUES ('g1', 'c1', 'react', 9, 'u')");

    const s = await gatherStatus("g1");
    expect(s.items).toMatchObject({ total: 2, last24h: 1, analyzed: 1, embedded: 0 });
    expect(s.llm).toMatchObject({ capUsd: 5, callsToday: 2 });
    expect(s.llm.spentUsd).toBeCloseTo(0.0005, 9);
    expect(s.follows).toBe(1);
    expect(s.queues.map((q) => q.name)).toContain("ingest");
    expect((await gatherStatus("other")).follows).toBe(0);

    const fields = renderStatus(s, { llm: true, uptimeSec: 3720 }).data.fields!;
    expect(fields.find((f) => f.name === "Claude")?.value).toBe("$0.0005 of $5.00 this month\ntoday: 2 calls, $0.0005");
    expect(fields.find((f) => f.name === "Stories")?.value).toContain("50% analyzed by Claude");
    expect(fields.find((f) => f.name === "This server")?.value).toBe("1 followed topic · up 1h 2m");
  });
});
