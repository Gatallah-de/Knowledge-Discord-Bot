// Record real Claude responses for the tests and the evaluation.
//
//   LLM_RECORD_DIR=test/fixtures/llm PG_URL=<scratch database> ANTHROPIC_API_KEY=... \
//     npx tsx scripts/recordLlm.ts
//
// Runs every evaluation item through the same analysis code the bot uses, with the client in
// recording mode. Only request and response bodies are written: no headers, so no key.
// Use a scratch database: the run writes llm_calls and item_analyses rows.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { env } from "../src/config/env.js";
import { closePool, pool } from "../src/db/pg.js";
import { runMigrations } from "../src/db/migrate.js";
import { analyzeContent } from "../src/llm/analyze.js";
import { spentThisMonthUsd } from "../src/llm/client.js";
import { evalInputs } from "../src/eval/dataset.js";

if (!env.LLM_RECORD_DIR) throw new Error("Set LLM_RECORD_DIR (e.g. test/fixtures/llm)");
if (!env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY");

await runMigrations(pool);
const items = evalInputs(JSON.parse(readFileSync("test/fixtures/eval/items.json", "utf8")));
let n = 0;
for (const it of items) {
  const r = await analyzeContent(it.hash, it.input);
  n++;
  console.log(`${n}/${items.length} ${it.id}: ${r.status}`);
}
console.log(`recorded ${n} analyses into ${env.LLM_RECORD_DIR}; this month's spend in this database: $${(await spentThisMonthUsd()).toFixed(6)}`);
await closePool();
