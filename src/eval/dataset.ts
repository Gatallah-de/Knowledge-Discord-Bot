// src/eval/dataset.ts: the labelled evaluation set (test/fixtures/eval/items.json).
import { contentHash } from "../db/items.js";
import type { AnalyzeInput } from "../llm/analyze.js";
import { lowValueReason } from "../core/lowValue.js";

export type EvalItem = {
  id: string;
  topic: string;
  source: string;
  title: string;
  text: string;
  relevant: boolean;
  entities: string[];
  /** The publisher, for Google News items whose publisher matters (src/core/lowValue.ts). */
  publisher?: string;
};

export type EvalFile = { description: string; items: EvalItem[] };

/** Whether the bot filters the item out before analysis (a betting or press-release page). */
export function isLowValue(s: { item: EvalItem; input: AnalyzeInput }): boolean {
  return lowValueReason({ title: s.item.title, url: s.input.url, author: s.item.publisher }) !== null;
}

/** Each item as the analysis step sees it (eval items have no real URL). */
export function evalInputs(file: EvalFile): Array<{ id: string; hash: string; input: AnalyzeInput; item: EvalItem }> {
  return file.items.map((item) => {
    const input: AnalyzeInput = { source: item.source, title: item.title, url: `https://eval.example/${item.id}`, summary: item.text };
    return { id: item.id, hash: contentHash({ title: item.title, summary: item.text, url: input.url }), input, item };
  });
}
