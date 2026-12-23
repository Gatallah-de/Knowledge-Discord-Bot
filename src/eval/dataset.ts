// src/eval/dataset.ts: the labelled evaluation set (test/fixtures/eval/items.json).
import { contentHash } from "../db/items.js";
import type { AnalyzeInput } from "../llm/analyze.js";

export type EvalItem = {
  id: string;
  topic: string;
  source: string;
  title: string;
  text: string;
  relevant: boolean;
  entities: string[];
};

export type EvalFile = { description: string; items: EvalItem[] };

/** Each item as the analysis step sees it (eval items have no real URL). */
export function evalInputs(file: EvalFile): Array<{ id: string; hash: string; input: AnalyzeInput; item: EvalItem }> {
  return file.items.map((item) => {
    const input: AnalyzeInput = { source: item.source, title: item.title, url: `https://eval.example/${item.id}`, summary: item.text };
    return { id: item.id, hash: contentHash({ title: item.title, summary: item.text, url: input.url }), input, item };
  });
}
