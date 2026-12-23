// src/eval/metrics.ts: scores entity extraction and topic relevance on the labelled set.
import { topicMatcher } from "../core/topicMatch.js";
import { judgeRelevance, SIMILARITY_THRESHOLD, TAG_FEED_SOURCES, type Entity } from "../embed/relevance.js";
import type { EvalItem } from "./dataset.js";
import type { TopicType } from "../core/topicType.js";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, "");

export type PRF = { precision: number; recall: number; f1: number; tp: number; fp: number; fn: number };

function prf(tp: number, fp: number, fn: number): PRF {
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1, tp, fp, fn };
}

/** Micro-averaged entity precision/recall; names match case- and punctuation-insensitively. */
export function scoreEntities(rows: Array<{ gold: string[]; predicted: string[] }>): PRF {
  let tp = 0, fp = 0, fn = 0;
  for (const { gold, predicted } of rows) {
    const g = new Set(gold.map(norm));
    const p = new Set(predicted.map(norm).filter(Boolean));
    for (const x of p) {
      if (g.has(x)) tp++;
      else fp++;
    }
    for (const x of g) if (!p.has(x)) fn++;
  }
  return prf(tp, fp, fn);
}

/** Precision/recall of "this item is about the topic" (positive class: relevant). */
export function scoreRelevance(rows: Array<{ gold: boolean; predicted: boolean }>): PRF & { accuracy: number } {
  let tp = 0, fp = 0, fn = 0, ok = 0;
  for (const r of rows) {
    if (r.predicted && r.gold) tp++;
    else if (r.predicted) fp++;
    else if (r.gold) fn++;
    if (r.predicted === r.gold) ok++;
  }
  return { ...prf(tp, fp, fn), accuracy: rows.length ? ok / rows.length : 1 };
}

/** The old rule: the topic word appears in the title or text. */
export function keywordRelevant(item: EvalItem): boolean {
  return topicMatcher(item.topic)(`${item.title} ${item.text}`);
}

export function llmRelevant(
  item: EvalItem,
  technologies: string[],
  entities: Entity[] = [],
  topic: { type: TopicType; aliases: string[] } = { type: "tech", aliases: [] },
): boolean {
  const signals = { technologies, entities, similarity: null, fromTagFeed: TAG_FEED_SOURCES.has(item.source), ...topic };
  return judgeRelevance(item.topic, signals) === true;
}

export function embeddingRelevant(item: EvalItem, similarity: number, threshold = SIMILARITY_THRESHOLD): boolean {
  return similarity >= threshold;
}

export const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
