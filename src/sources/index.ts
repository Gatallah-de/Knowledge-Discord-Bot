// src/sources/index.ts: adapter registry.
import { sourcesConfig, type SourceKey } from "../config/index.js";
import { hn } from "./hn.js";
import { googleNews } from "./googleNews.js";
import { createGithubAdapter } from "./github.js";
import { lobsters } from "./lobsters.js";
import { devto } from "./devto.js";
import { createRssAdapter } from "./rss.js";
import type { SourceAdapter } from "./types.js";

export * from "./types.js";

export const SOURCES: ReadonlyMap<SourceKey, SourceAdapter> = new Map<SourceKey, SourceAdapter>([
  ["hn", hn],
  ["gnews", googleNews],
  ["github", createGithubAdapter()],
  ["lobsters", lobsters],
  ["devto", devto],
  ["rss", createRssAdapter(sourcesConfig.rss.feeds)],
]);

export function isSourceKey(k: string): k is SourceKey {
  return SOURCES.has(k as SourceKey);
}

/** Enabled sources, in config order. */
export function enabledSources(): SourceKey[] {
  return sourcesConfig.enabled.filter(isSourceKey);
}
