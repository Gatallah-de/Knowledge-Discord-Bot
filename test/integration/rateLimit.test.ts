import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeRedis, redis } from "../../src/queue/client.js";
import { hit, takeDailyAsk } from "../../src/bot/rateLimit.js";

beforeEach(async () => {
  const keys = await redis().keys("ratelimit:*");
  if (keys.length) await redis().del(...keys);
});
afterAll(async () => {
  await closeRedis();
});

describe("rate limits", () => {
  it("allows `limit` uses per window, then reports when to retry", async () => {
    const results = [];
    for (let n = 0; n < 5; n++) results.push(await hit("ratelimit:test:u1", 4, 60));
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, false]);
    expect(results[4].retryAfterSec).toBeGreaterThan(0);
    expect(results[4].retryAfterSec).toBeLessThanOrEqual(60);
    expect((await hit("ratelimit:test:u2", 4, 60)).ok).toBe(true); // per key
  });

  it("starts a new window when the old one expires", async () => {
    await hit("ratelimit:test:short", 1, 1);
    expect((await hit("ratelimit:test:short", 1, 1)).ok).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await hit("ratelimit:test:short", 1, 1)).ok).toBe(true);
  });

  it("caps /ask per UTC day across the whole bot (ASK_DAILY_LIMIT, default 100)", async () => {
    const day = new Date("2026-12-24T10:00:00Z");
    for (let n = 0; n < 100; n++) expect(await takeDailyAsk(day)).toBe(true);
    expect(await takeDailyAsk(day)).toBe(false);
    expect(await takeDailyAsk(new Date("2026-12-25T00:00:01Z"))).toBe(true);
  });
});
