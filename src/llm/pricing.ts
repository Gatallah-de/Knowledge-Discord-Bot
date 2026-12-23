// src/llm/pricing.ts: list prices in USD per million tokens (Claude API, first-party).
export type Price = { input: number; output: number; cacheWrite: number; cacheRead: number };

const PRICES: Record<string, Price> = {
  // Cache writes (5-minute TTL) cost 1.25x input, cache reads 0.1x input.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};

export function priceOf(model: string): Price {
  const p = PRICES[model];
  if (!p) throw new Error(`No price configured for model ${model} (src/llm/pricing.ts)`);
  return p;
}

export type TokenUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

export function costUsd(model: string, u: TokenUsage): number {
  const p = priceOf(model);
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead) /
    1_000_000
  );
}

/** Upper bound for a call: every input token uncached, every allowed output token used. */
export function maxCostUsd(model: string, inputTokens: number, maxOutputTokens: number): number {
  const p = priceOf(model);
  return (inputTokens * Math.max(p.input, p.cacheWrite) + maxOutputTokens * p.output) / 1_000_000;
}
