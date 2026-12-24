// src/eval/pairs.ts: story grouping on labelled article pairs (test/fixtures/eval/story-pairs.json).
//
// Each pair carries its measured embedding similarity, so the result doesn't depend on the
// embedder a run uses (CI uses a hashing one). The entities come from Claude's analysis of each
// article, and the same-event answer from Claude, both replayed in tests like the rest of the
// evaluation.
import { contentHash } from "../db/items.js";
import { analyzeContent, type AnalyzeInput } from "../llm/analyze.js";
import { sameEvent } from "../llm/sameEvent.js";
import { resolveTopic } from "../core/topicType.js";
import { needsEventCheck, sameStory, topicExclusions } from "../core/stories.js";

export type PairArticle = { source: string; title: string; text: string; url: string; publisher?: string };
export type StoryPair = { id: string; topic: string; same: boolean; similarity: number; note: string; a: PairArticle; b: PairArticle };
export type PairFile = { description: string; pairs: StoryPair[] };

export function pairArticleInput(a: PairArticle): { hash: string; input: AnalyzeInput } {
  return { hash: contentHash({ title: a.title, summary: a.text, url: a.url }), input: { source: a.source, title: a.title, url: a.url, summary: a.text } };
}

async function asItem(a: PairArticle) {
  const { hash, input } = pairArticleInput(a);
  const r = await analyzeContent(hash, input);
  return {
    hash,
    analysis_source: r.status === "skipped" ? null : "llm",
    entities: r.status === "skipped" ? [] : r.analysis.entities,
    summary: r.status === "skipped" ? a.text : r.analysis.summary,
    author: a.publisher ?? null,
    raw: {},
  };
}

export type PairResult = { id: string; same: boolean; grouped: boolean; asked: boolean };

export async function runPairEval(file: PairFile): Promise<{ pairs: number; correct: number; results: PairResult[] }> {
  const results: PairResult[] = [];
  for (const p of file.pairs) {
    const exclude = topicExclusions(await resolveTopic(p.topic));
    const [a, b] = [await asItem(p.a), await asItem(p.b)];
    const asked = needsEventCheck(a, b, p.similarity, exclude);
    const decided = asked
      ? await sameEvent({ hash: a.hash, source: p.a.source, title: p.a.title, text: a.summary }, { hash: b.hash, source: p.b.source, title: p.b.title, text: b.summary })
      : null;
    results.push({ id: p.id, same: p.same, grouped: sameStory(a, b, p.similarity, exclude, undefined, decided ?? undefined), asked });
  }
  return { pairs: results.length, correct: results.filter((r) => r.same === r.grouped).length, results };
}
