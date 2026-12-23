// src/sources/types.ts
import type { WindowOpt } from "../config/env.js";

export type SearchParams = {
  topic: string;
  window: WindowOpt;
  /** Upper bound on items returned by one search. */
  limit: number;
  /** The topic's type (src/core/topicType.ts): the RSS source reads only that type's feeds. */
  type?: string;
  /** Other names of the topic, also matched where a source filters text itself (feeds). */
  aliases?: string[];
  /** For place topics: adjectives, regions and cities, matched by feeds like aliases. */
  matchTerms?: string[];
};

/** Injected dependencies: lets contract tests replay recorded responses. */
export type SourceContext = {
  fetch: typeof globalThis.fetch;
  now: () => Date;
  /** Non-fatal problems, e.g. one RSS feed failing while others succeed. */
  warn?: (message: string, detail?: Record<string, unknown>) => void;
};

export type Engagement = Record<string, number>;

export type NormalizedItem = {
  id: string;
  source: string;
  url: string;
  title: string;
  author: string | null;
  published_at: string | null; // ISO-8601
  engagement: Engagement;
  summary: string | null;
  raw: unknown;
};

export interface SourceAdapter {
  key: string;
  displayName: string;
  /** Returns items relevant to the topic. The ingest worker applies the time window. */
  search(params: SearchParams, ctx: SourceContext): Promise<NormalizedItem[]>;
}

export const defaultContext = (): SourceContext => ({
  fetch: globalThis.fetch.bind(globalThis),
  now: () => new Date(),
});

export function windowToDays(w: WindowOpt): number {
  return w === "7d" ? 7 : w === "30d" ? 30 : 1;
}
