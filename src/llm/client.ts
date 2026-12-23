// src/llm/client.ts: the one way the bot calls Claude.
//
// - Model: env.LLM_MODEL (default claude-haiku-5-5, the small, cheap one).
// - Cost cap: before every call, this month's spend (llm_calls) plus the call's worst-case
//   cost must stay under LLM_MONTHLY_BUDGET_USD; otherwise BudgetExceededError, and callers
//   fall back to the non-LLM path. Concurrent calls can overshoot the cap by at most their
//   own worst-case cost (well under a cent each).
// - Every call, failed or not, is written to llm_calls with its token usage and cost.
// - The system prompt is marked for prompt caching, so repeated calls pay ~10% for it.
// - Structured outputs: the reply is validated against a zod schema.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { env } from "../config/env.js";
import { pool } from "../db/pg.js";
import { log } from "../util/logger.js";
import { costUsd, maxCostUsd } from "./pricing.js";
import { recordingFetch } from "./record.js";

export class LlmUnavailableError extends Error {
  constructor() {
    super("ANTHROPIC_API_KEY is not set");
    this.name = "LlmUnavailableError";
  }
}

export class BudgetExceededError extends Error {
  constructor(
    public spentUsd: number,
    public capUsd: number,
  ) {
    super(`Monthly LLM budget reached: $${spentUsd.toFixed(4)} of $${capUsd.toFixed(2)}`);
    this.name = "BudgetExceededError";
  }
}

export class LlmOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmOutputError";
  }
}

type Overrides = { apiKey?: string; fetch?: typeof fetch; capUsd?: number; model?: string };
let overrides: Overrides = {};
let client: Anthropic | null | undefined;

/** Tests: use a replaying fetch, a fake key and/or a different cap. Resets the client. */
export function configureLlm(o: Overrides): void {
  overrides = o;
  client = undefined;
}

function getClient(): Anthropic | null {
  if (client !== undefined) return client;
  const apiKey = overrides.apiKey ?? env.ANTHROPIC_API_KEY;
  if (!apiKey) return (client = null);
  const f = overrides.fetch ?? (env.LLM_RECORD_DIR ? recordingFetch(env.LLM_RECORD_DIR) : undefined);
  client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000, ...(f ? { fetch: f } : {}) });
  return client;
}

export function llmModel(): string {
  return overrides.model ?? env.LLM_MODEL;
}

export function llmEnabled(): boolean {
  return getClient() !== null;
}

export function monthlyCapUsd(): number {
  return overrides.capUsd ?? env.LLM_MONTHLY_BUDGET_USD;
}

/** Spend recorded since the start of the current month (UTC). */
export async function spentThisMonthUsd(now = new Date()): Promise<number> {
  const { rows } = await pool.query<{ s: string }>(
    `SELECT COALESCE(SUM(cost_usd), 0)::text AS s FROM llm_calls
     WHERE created_at >= date_trunc('month', $1::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [now.toISOString()],
  );
  return Number(rows[0].s);
}

async function record(row: {
  purpose: string;
  model: string;
  usage?: Anthropic.Usage;
  ok: boolean;
  error?: string;
}): Promise<number> {
  const u = row.usage;
  const cost = u ? costUsd(row.model, u) : 0;
  await pool.query(
    `INSERT INTO llm_calls (purpose, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_usd, ok, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      row.purpose,
      row.model,
      u?.input_tokens ?? 0,
      u?.output_tokens ?? 0,
      u?.cache_creation_input_tokens ?? 0,
      u?.cache_read_input_tokens ?? 0,
      cost,
      row.ok,
      row.error ?? null,
    ],
  );
  return cost;
}

const estimateTokens = (s: string) => Math.ceil(s.length / 3);

export type StructuredRequest<S extends z.ZodType> = {
  purpose: string;
  /** Stable instructions (cached). Keep per-request content out of it. */
  system: string;
  /** The per-request content. */
  user: string;
  schema: S;
  maxTokens: number;
};

/** One Claude call whose reply must match `schema`. */
export async function structured<S extends z.ZodType>(
  req: StructuredRequest<S>,
): Promise<{ data: z.infer<S>; costUsd: number }> {
  const c = getClient();
  if (!c) throw new LlmUnavailableError();
  const model = llmModel();

  const spent = await spentThisMonthUsd();
  const worst = maxCostUsd(model, estimateTokens(req.system + req.user) + 300, req.maxTokens);
  if (spent + worst > monthlyCapUsd()) throw new BudgetExceededError(spent, monthlyCapUsd());

  let msg;
  try {
    msg = await c.messages.parse({
      model,
      max_tokens: req.maxTokens,
      // Short extraction and summarizing tasks: no extended thinking, low effort.
      thinking: { type: "disabled" },
      output_config: { effort: "low", format: zodOutputFormat(req.schema) },
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: req.user }],
    });
  } catch (err) {
    await record({ purpose: req.purpose, model, ok: false, error: (err as Error).message?.slice(0, 500) });
    throw err;
  }

  const bad =
    msg.stop_reason === "refusal"
      ? "refused"
      : msg.stop_reason === "max_tokens"
        ? "hit max_tokens"
        : msg.parsed_output == null
          ? "unparseable output"
          : null;
  const cost = await record({ purpose: req.purpose, model, usage: msg.usage, ok: !bad, error: bad ?? undefined });
  if (bad) throw new LlmOutputError(`Claude ${req.purpose} call ${bad}`);
  log.debug({ purpose: req.purpose, usage: msg.usage, cost }, "llm:call");
  return { data: msg.parsed_output as z.infer<S>, costUsd: cost };
}
