// Evaluation report on the labelled set: npm run eval (needs the dev database from compose).
// Claude's answers are replayed from test/fixtures/llm, so this costs nothing and needs no key;
// embeddings use the real local model.
import "dotenv/config";
import { closePool, pool } from "../src/db/pg.js";
import { runMigrations } from "../src/db/migrate.js";
import { configureLlm } from "../src/llm/client.js";
import { replayFetch } from "../src/llm/record.js";
import { pct } from "../src/eval/metrics.js";
import { runEval } from "../src/eval/run.js";

await runMigrations(pool);
configureLlm({ apiKey: "replay-only", fetch: replayFetch("test/fixtures/llm"), capUsd: 1000 });
const r = await runEval({ embeddings: true });
const row = (name: string, m: { precision: number; recall: number; f1: number }, extra = "") =>
  `| ${name} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} |${extra}`;
console.log(`Items: ${r.items}\n`);
console.log("Entities | precision | recall | F1 |\n|---|---|---|---|");
console.log(row("heuristic", r.entities.heuristic));
console.log(row("Claude", r.entities.llm));
console.log("\nRelevance | precision | recall | F1 | accuracy |\n|---|---|---|---|---|");
for (const [k, m] of Object.entries(r.relevance)) console.log(row(k, m, ` ${pct(m.accuracy)} |`));
console.log("\nMistakes:", JSON.stringify(r.mistakes, null, 1));
await closePool();
