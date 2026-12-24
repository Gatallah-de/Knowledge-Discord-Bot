// Record real Claude responses for the tests and the evaluation.
//
//   LLM_RECORD_DIR=test/fixtures/llm PG_URL=<scratch database> ANTHROPIC_API_KEY=... \
//     npx tsx scripts/recordLlm.ts [eval] [scenarios] [--topic <topic>]     (default: both, every topic)
//
// Runs every evaluation item, and the scenarios in test/scenarios.ts, through the same code the
// bot uses, with the client in recording mode. Only request and response bodies are written: no headers, so no key.
// Use a scratch database: the run writes llm_calls and item_analyses rows.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { env } from "../src/config/env.js";
import { closePool, pool } from "../src/db/pg.js";
import { runMigrations } from "../src/db/migrate.js";
import { analyzeContent } from "../src/llm/analyze.js";
import { spentThisMonthUsd } from "../src/llm/client.js";
import { evalInputs, isLowValue } from "../src/eval/dataset.js";
import { runEval } from "../src/eval/run.js";
import { runPairEval, type PairFile } from "../src/eval/pairs.js";
import { summarizeStory } from "../src/llm/storySummary.js";
import { answerQuestion } from "../src/llm/ask.js";
import { summarizeEntity } from "../src/llm/entitySummary.js";
import { nameClusters } from "../src/llm/clusterNames.js";
import { CLUSTER_INPUTS, CLUSTER_TOPIC, ENTITY_NAME, ENTITY_STORIES, ENTITY_TOPIC, ASK_OFF_TOPIC, ASK_QUESTION, ASK_SOURCES, NEWS_STORY_ARTICLES, NEWS_STORY_TOPIC, STORY_ARTICLES, STORY_TOPIC } from "../test/scenarios.js";

if (!env.LLM_RECORD_DIR) throw new Error("Set LLM_RECORD_DIR (e.g. test/fixtures/llm)");
if (!env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY");

await runMigrations(pool);
const items = evalInputs(JSON.parse(readFileSync("test/fixtures/eval/items.json", "utf8")));
const args = process.argv.slice(2);
// --topic <t>: record only the evaluation items for that topic (new items, without re-recording the rest).
const ti = args.indexOf("--topic");
const onlyTopic = ti >= 0 ? args[ti + 1] : undefined;
const parts = ti >= 0 ? args.filter((_, i) => i !== ti && i !== ti + 1) : args;
const want = (p: string) => parts.length === 0 || parts.includes(p);
// Low-value items are filtered before analysis, so they have nothing to record.
const evalItems = items.filter((it) => (!onlyTopic || it.item.topic === onlyTopic) && !isLowValue(it));
let n = 0;
for (const it of want("eval") ? evalItems : []) {
  const r = await analyzeContent(it.hash, it.input);
  n++;
  console.log(`${n}/${evalItems.length} ${it.id}: ${r.status}`);
}
// The place checks the evaluation makes (src/llm/places.ts); the analyses above are cached now.
if (want("eval")) {
  const r = await runEval({ embeddings: false });
  console.log("eval relevance:", JSON.stringify(r.relevance.llm), "mistakes:", r.mistakes.llmRelevance.join(", "));
  // Story grouping: the articles of the labelled pairs (analyses of new articles are recorded).
  const pairs = await runPairEval(JSON.parse(readFileSync("test/fixtures/eval/story-pairs.json", "utf8")) as PairFile);
  console.log("story pairs:", JSON.stringify(pairs.results));
}
if (want("scenarios")) {
  console.log("story summary:", await summarizeStory(STORY_TOPIC, STORY_ARTICLES, "tech"));
  console.log("news story summary:", await summarizeStory(NEWS_STORY_TOPIC, NEWS_STORY_ARTICLES, "news"));
  for (const q of [ASK_QUESTION, ASK_OFF_TOPIC]) console.log("ask:", JSON.stringify(await answerQuestion(q, ASK_SOURCES)));
  const card = await summarizeEntity({ entityId: "scenario", name: ENTITY_NAME, topic: ENTITY_TOPIC, window: "7d", stories: ENTITY_STORIES });
  console.log("entity summary:", JSON.stringify(card));
  const named = await nameClusters(CLUSTER_TOPIC, CLUSTER_INPUTS);
  console.log("cluster names:", JSON.stringify([...named.names]));
}
console.log(`recorded ${n} analyses (and the scenarios, if asked) into ${env.LLM_RECORD_DIR}; this month's spend in this database: $${(await spentThisMonthUsd()).toFixed(6)}`);
await closePool();
