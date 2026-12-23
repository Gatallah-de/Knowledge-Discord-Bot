// src/config/env.ts
// Single, validated source of runtime configuration. Import `env` instead of reading process.env.
import { z } from "zod";

export const WINDOWS = ["24h", "7d", "30d"] as const;
export type WindowOpt = (typeof WINDOWS)[number];

/** Empty strings (as left by a copied .env.example) count as unset. */
const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (17–20 digits)");

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  PG_URL: z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" }),
  REDIS_URL: z.url({ protocol: /^rediss?$/, error: "must be a redis:// URL" }),

  // Discord: validated lazily by discordEnv(), so scripts and workers can run without a token.
  DISCORD_TOKEN: optionalString,
  DISCORD_APP_ID: optionalString,
  DEV_GUILD_ID: optionalString.pipe(snowflake.optional()),

  GITHUB_TOKEN: optionalString,
  /** Claude API key. Without it, enrichment falls back to heuristics and /ask is disabled. */
  ANTHROPIC_API_KEY: optionalString,
  LLM_MODEL: z.string().min(1).default("claude-haiku-5-5"),
  /** Hard monthly cap on Claude spend, in USD, enforced before every call. */
  LLM_MONTHLY_BUDGET_USD: z.coerce.number().min(0).max(1000).default(5),
  /** Development: write every Claude request/response to this directory (scripts/recordLlm.ts). */
  LLM_RECORD_DIR: optionalString,
  /** "local": all-MiniLM-L6-v2 in-process. "hash": deterministic test stand-in. */
  EMBED_PROVIDER: z.enum(["local", "hash"]).default("local"),
  /** Where the embedding model is cached (the Docker image ships it in /app/models). */
  EMBED_CACHE_DIR: optionalString,
  /** Allow downloading the embedding model on first use (off in the Docker image). */
  EMBED_ALLOW_DOWNLOAD: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),

  DEFAULT_WINDOW: z.enum(WINDOWS).default("24h"),
  /** If set, logs are also written to <LOG_DIR>/bot.<date>.N.log, rotated daily. */
  LOG_DIR: optionalString,
  /** Rotated log files kept in LOG_DIR. */
  LOG_KEEP_FILES: z.coerce.number().int().min(1).max(365).default(14),
  RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  /** A repeated ingest of the same topic/window/sources within this many seconds reuses the last one. 0 = always refetch. */
  /** How often stored scores are recomputed (recency decays). 0 = never. */
  /** Per user: commands allowed per minute (digest, graph, ask each counted separately). */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100).default(4),
  /** Whole bot: /ask questions answered by Claude per UTC day. */
  ASK_DAILY_LIMIT: z.coerce.number().int().min(0).max(10000).default(100),
  /** Queue dashboard (src/dashboard): port inside its container, and optional basic-auth password. */
  DASHBOARD_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DASHBOARD_PASSWORD: optionalString,
  RESCORE_EVERY_MINUTES: z.coerce.number().int().min(0).max(1440).default(30),
  INGEST_MIN_INTERVAL_SECONDS: z.coerce.number().int().min(0).max(86_400).default(600),
  /** Followed topics are fetched (and their new items analyzed) every N hours on the hour, UTC; 0 = never. */
  PREFETCH_EVERY_HOURS: z.coerce
    .number()
    .int()
    .min(0)
    .refine((h) => h === 0 || 24 % h === 0, "must divide 24 (1, 2, 3, 4, 6, 8, 12, 24) or be 0")
    .default(3),
});

export type Env = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
}

/** Parse and validate an environment object. Pure: exported for tests. */
export function loadEnv(source: Record<string, string | undefined>): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(`Invalid configuration:\n${formatIssues(parsed.error)}\nSee .env.example.`);
  }
  return parsed.data;
}

export type DiscordEnv = { DISCORD_TOKEN: string; DISCORD_APP_ID: string; DEV_GUILD_ID?: string };

/** Discord credentials, required only by the bot process. */
export function discordEnv(e: Env = env): DiscordEnv {
  const missing = (["DISCORD_TOKEN", "DISCORD_APP_ID"] as const).filter((k) => !e[k]);
  if (missing.length) {
    throw new ConfigError(`Missing ${missing.join(" and ")}: required to run the bot. See .env.example.`);
  }
  if (!/^\d{17,20}$/.test(e.DISCORD_APP_ID!)) {
    throw new ConfigError("DISCORD_APP_ID: must be a Discord ID (17–20 digits)");
  }
  return { DISCORD_TOKEN: e.DISCORD_TOKEN!, DISCORD_APP_ID: e.DISCORD_APP_ID!, DEV_GUILD_ID: e.DEV_GUILD_ID };
}

export const env: Env = loadEnv(process.env);
