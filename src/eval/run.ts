// src/eval/run.ts: runs the evaluation (used by scripts/eval.ts and its integration test).
import { readFileSync } from "node:fs";
import { itemEntities } from "../workers/enrichWorker.js";
import { analyzeContent, type Analysis } from "../llm/analyze.js";
import { cosine, getEmbedder } from "../embed/embedder.js";
import { topicEmbedding } from "../embed/relevance.js";
import { anyPlaceInside } from "../llm/places.js";
import { resolveTopic, type TopicType } from "../core/topicType.js";
import { evalInputs, isLowValue, type EvalFile } from "./dataset.js";
import { embeddingRelevant, keywordRelevant, llmRelevant, scoreEntities, scoreRelevance } from "./metrics.js";

export const EVAL_FILE = "test/fixtures/eval/items.json";

export async function runEval(opts: { embeddings: boolean }) {
  const set = evalInputs(JSON.parse(readFileSync(EVAL_FILE, "utf8")) as EvalFile);
  // Betting and press-release pages are filtered before analysis, as enrichment does: no Claude
  // call, off-topic, no entities (so they are left out of entity scoring).
  const filtered = new Set(set.filter(isLowValue).map((s) => s.id));
  const analyses = new Map<string, Analysis>();
  for (const s of set) {
    if (filtered.has(s.id)) continue;
    const r = await analyzeContent(s.hash, s.input);
    if (r.status === "skipped") throw new Error(`no analysis for ${s.id} (${r.reason}): re-record with scripts/recordLlm.ts`);
    analyses.set(s.id, r.analysis);
  }

  const similarity = new Map<string, number>();
  if (opts.embeddings) {
    const vecs = await getEmbedder().embed(set.map((s) => `${s.item.title}. ${s.item.text}`));
    for (const [i, s] of set.entries()) {
      const t = await resolveTopic(s.item.topic);
      similarity.set(s.id, cosine(vecs[i], await topicEmbedding(s.item.topic, t.type, t.aliases)));
    }
  }

  const analyzed = set.filter((s) => !filtered.has(s.id));
  const entityRows = (pick: (id: string) => string[]) => analyzed.map((s) => ({ gold: s.item.entities, predicted: pick(s.id) }));
  const byId = new Map(set.map((s) => [s.id, s.item]));
  const entities = {
    heuristic: scoreEntities(entityRows((id) => itemEntities(byId.get(id)!.title, byId.get(id)!.text).map((e) => e.text))),
    llm: scoreEntities(entityRows((id) => analyses.get(id)!.entities.map((e) => e.text))),
  };
  // Claude's judgement, as scoreItemTopics makes it: the analysis, then places inside a region topic.
  const llmJudged = new Map<string, boolean>();
  const types = new Map<string, TopicType>();
  for (const s of set) {
    const t = await resolveTopic(s.item.topic);
    types.set(s.item.topic, t.type);
    if (filtered.has(s.id)) {
      llmJudged.set(s.id, false);
      continue;
    }
    const a = analyses.get(s.id)!;
    const direct = llmRelevant(s.item, a.technologies, a.entities, t);
    llmJudged.set(s.id, direct || (t.type === "news" && (await anyPlaceInside(s.item.topic, a.entities))));
  }
  const rel = (pred: (s: (typeof set)[number]) => boolean) => scoreRelevance(set.map((s) => ({ gold: s.item.relevant, predicted: pred(s) })));
  const relevance = {
    keyword: rel((s) => keywordRelevant(s.item)),
    llm: rel((s) => llmJudged.get(s.id)!),
    ...(opts.embeddings ? { embedding: rel((s) => embeddingRelevant(s.item, similarity.get(s.id)!)) } : {}),
  };
  const mistakes = {
    llmRelevance: set.filter((s) => llmJudged.get(s.id) !== s.item.relevant).map((s) => s.id),
    embeddingRelevance: opts.embeddings
      ? set.filter((s) => embeddingRelevant(s.item, similarity.get(s.id)!) !== s.item.relevant).map((s) => `${s.id} (${similarity.get(s.id)!.toFixed(2)})`)
      : [],
  };
  return { items: set.length, filtered: [...filtered], entities, relevance, mistakes, analyses, similarity, types: Object.fromEntries(types) };
}
