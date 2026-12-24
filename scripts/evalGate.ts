// npm run eval:gate: score Claude's analysis on the labelled set (test/fixtures/eval) and fail if
// entity precision, recall or F1, or relevance precision, recall or accuracy, dropped more than
// 2 points below src/eval/baseline.json. Claude's answers are replayed from test/fixtures/llm,
// so it is deterministic, costs nothing and needs no key; it needs a Postgres (PG_URL).
//
//   npm run eval:gate              check against the baseline (CI)
//   npm run eval:gate -- --update  store the current scores as the new baseline
import "dotenv/config";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { closePool, pool } from "../src/db/pg.js";
import { runMigrations } from "../src/db/migrate.js";
import { configureLlm } from "../src/llm/client.js";
import { replayFetch } from "../src/llm/record.js";
import { runEval } from "../src/eval/run.js";
import { BASELINE_FILE, MAX_DROP_POINTS, compareScores, gateScores, gateTable, type Baseline } from "../src/eval/gate.js";

const update = process.argv.includes("--update");
await runMigrations(pool);
configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm"), capUsd: 1000 });
const r = await runEval({ embeddings: false });
await closePool();
const scores = gateScores(r);

if (update) {
  const b: Baseline = { items: r.items, scores, updated: new Date().toISOString().slice(0, 10) };
  writeFileSync(BASELINE_FILE, JSON.stringify(b, null, 2) + "\n");
  console.log(`Stored the baseline for ${r.items} items in ${BASELINE_FILE}:\n${JSON.stringify(scores, null, 2)}`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;
const rows = compareScores(baseline.scores, scores);
const table = gateTable(rows);
const failed = rows.filter((x) => x.failed);
const head = `Evaluation gate: ${r.items} labelled items (baseline: ${baseline.items}, ${baseline.updated}); fails on a drop of more than ${MAX_DROP_POINTS} points.`;
console.log(`${head}\n\n${table}\n`);
if (r.mistakes.llmRelevance.length) console.log(`Relevance mistakes: ${r.mistakes.llmRelevance.join(", ")}`);
// On GitHub Actions, the table also goes on the run's summary page.
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Evaluation gate\n\n${head}\n\n${table}\n`);
if (failed.length) {
  console.error(`\nFAILED: ${failed.map((x) => `${x.label} ${x.baseline.toFixed(1)} → ${x.current.toFixed(1)}`).join("; ")}`);
  process.exit(1);
}
const better = rows.filter((x) => x.delta >= 1);
if (better.length) console.log(`Improved: ${better.map((x) => x.label).join(", ")}. Store it with npm run eval:gate -- --update.`);
