// The Claude client's ledger and cost cap, against a stubbed Messages API (no network, no key).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { pool, closePool } from "../../src/db/pg.js";
import { runMigrations } from "../../src/db/migrate.js";
import { BudgetExceededError, configureLlm, LlmUnavailableError, spentThisMonthUsd, structured } from "../../src/llm/client.js";

const Schema = z.object({ answer: z.string() });
const req = { purpose: "test", system: "Answer in JSON.", user: "Say hi.", schema: Schema, maxTokens: 100 };

let sent = 0;
function stubFetch(reply: object, usage = { input_tokens: 1000, output_tokens: 100 }): typeof fetch {
  return (async () => {
    sent++;
    return new Response(
      JSON.stringify({
        id: "msg_stub", type: "message", role: "assistant", model: "claude-haiku-5-5",
        content: [{ type: "text", text: JSON.stringify(reply) }],
        stop_reason: "end_turn", stop_sequence: null,
        usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

beforeAll(async () => {
  await runMigrations(pool);
});
beforeEach(async () => {
  sent = 0;
  await pool.query("DELETE FROM llm_calls");
});
afterAll(async () => {
  configureLlm({});
  await closePool();
});

describe("structured()", () => {
  it("returns the parsed reply and records usage and cost", async () => {
    configureLlm({ apiKey: "test-key", fetch: stubFetch({ answer: "hi" }) });
    const r = await structured(req);
    expect(r.data).toEqual({ answer: "hi" });
    expect(r.costUsd).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6, 12);
    const { rows } = await pool.query("SELECT purpose, model, input_tokens, output_tokens, ok FROM llm_calls");
    expect(rows).toEqual([{ purpose: "test", model: "claude-haiku-5-5", input_tokens: 1000, output_tokens: 100, ok: true }]);
    expect(await spentThisMonthUsd()).toBeCloseTo(r.costUsd, 9);
  });

  it("rejects replies that don't match the schema, and records the failed call", async () => {
    configureLlm({ apiKey: "test-key", fetch: stubFetch({ wrong: 1 }) });
    await expect(structured(req)).rejects.toThrow();
    const { rows } = await pool.query("SELECT ok FROM llm_calls");
    expect(rows).toHaveLength(1);
  });

  it("refuses to call once the month's spend would pass the cap", async () => {
    configureLlm({ apiKey: "test-key", fetch: stubFetch({ answer: "hi" }), capUsd: 1 });
    await pool.query("INSERT INTO llm_calls (purpose, model, cost_usd) VALUES ('test', 'claude-haiku-5-5', 0.99999)");
    await expect(structured(req)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(sent).toBe(0);
  });

  it("only counts the current month", async () => {
    await pool.query("INSERT INTO llm_calls (purpose, model, cost_usd, created_at) VALUES ('test', 'claude-haiku-5-5', 3, now() - interval '40 days')");
    expect(await spentThisMonthUsd()).toBe(0);
  });

  it("is unavailable without a key", async () => {
    configureLlm({ apiKey: "" });
    await expect(structured(req)).rejects.toBeInstanceOf(LlmUnavailableError);
  });
});
