import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { describe, expect, it } from "vitest";
import { ConfigError, discordEnv, loadEnv } from "../../src/config/env.js";

const base = { PG_URL: "postgres://u:p@localhost:5432/db", REDIS_URL: "redis://localhost:6379" };

describe("loadEnv", () => {
  it("applies defaults", () => {
    const e = loadEnv(base);
    expect(e).toMatchObject({ NODE_ENV: "development", LOG_LEVEL: "info", DEFAULT_WINDOW: "24h", RETENTION_DAYS: 90 });
    expect(e).toMatchObject({ LLM_MODEL: "claude-haiku-5-5", LLM_MONTHLY_BUDGET_USD: 5, ASK_DAILY_LIMIT: 100 });
  });

  it("parses numbers, and treats empty strings as unset", () => {
    const e = loadEnv({
      ...base,
      RETENTION_DAYS: "30",
      DISCORD_TOKEN: "",
      ANTHROPIC_API_KEY: "",
    });
    expect(e.RETENTION_DAYS).toBe(30);
    expect(e.DISCORD_TOKEN).toBeUndefined();
    expect(e.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("takes a prefetch interval that divides 24, or 0", () => {
    expect(loadEnv(base).PREFETCH_EVERY_HOURS).toBe(3);
    for (const h of ["0", "1", "6", "24"]) expect(loadEnv({ ...base, PREFETCH_EVERY_HOURS: h }).PREFETCH_EVERY_HOURS).toBe(Number(h));
    for (const h of ["5", "25", "-1"]) expect(() => loadEnv({ ...base, PREFETCH_EVERY_HOURS: h })).toThrow(/PREFETCH_EVERY_HOURS/);
  });

  it("reports every problem at once, by variable name", () => {
    let err: unknown;
    try {
      loadEnv({ PG_URL: "mysql://x", DEV_GUILD_ID: "abc", LLM_MONTHLY_BUDGET_USD: "-1" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const msg = (err as Error).message;
    for (const key of ["PG_URL", "REDIS_URL", "DEV_GUILD_ID", "LLM_MONTHLY_BUDGET_USD"]) expect(msg).toContain(key);
  });
});

describe(".env.example", () => {
  it("validates as copied (empty values count as unset)", () => {
    const example = parse(readFileSync(new URL("../../.env.example", import.meta.url)));
    const e = loadEnv(example);
    expect(e.PG_URL).toContain(":55432/knowbot");
    expect(e.DISCORD_TOKEN).toBeUndefined();
  });

  it("documents every variable the schema knows", () => {
    const example = Object.keys(parse(readFileSync(new URL("../../.env.example", import.meta.url))));
    const schemaKeys = Object.keys(loadEnv(base));
    for (const k of schemaKeys) expect(example, k).toContain(k);
  });
});

describe("discordEnv", () => {
  it("requires the token and app id only when asked", () => {
    const e = loadEnv(base);
    expect(() => discordEnv(e)).toThrow(/DISCORD_TOKEN and DISCORD_APP_ID/);
    expect(() => discordEnv(loadEnv({ ...base, DISCORD_TOKEN: "t", DISCORD_APP_ID: "nope" }))).toThrow(/DISCORD_APP_ID/);
    expect(discordEnv(loadEnv({ ...base, DISCORD_TOKEN: "t", DISCORD_APP_ID: "123456789012345678" }))).toEqual({
      DISCORD_TOKEN: "t",
      DISCORD_APP_ID: "123456789012345678",
      DEV_GUILD_ID: undefined,
    });
  });
});
