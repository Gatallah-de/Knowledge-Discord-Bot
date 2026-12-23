// src/sources/hn.ts: Hacker News via the Algolia search API.
import { hashId } from "../util/hashing.js";
import { topicMatcher } from "../core/topicMatch.js";
import { getJson, withQuery } from "./http.js";
import { windowToDays, type NormalizedItem, type SourceAdapter } from "./types.js";

export type HnHit = {
  objectID: string;
  title: string | null;
  url: string | null;
  author: string | null;
  points: number | null;
  num_comments: number | null;
  created_at_i: number; // epoch seconds
};

export function normalizeHnHit(hit: HnHit): NormalizedItem {
  const discussion = `https://news.ycombinator.com/item?id=${hit.objectID}`;
  return {
    id: hashId(["hn", hit.objectID]),
    source: "hn",
    url: hit.url || discussion,
    title: hit.title ?? "(untitled)",
    author: hit.author,
    published_at: new Date(hit.created_at_i * 1000).toISOString(),
    engagement: { score: hit.points ?? 0, comments: hit.num_comments ?? 0 },
    summary: null,
    raw: { ...hit, discussion_url: discussion },
  };
}

export const hn: SourceAdapter = {
  key: "hn",
  displayName: "Hacker News",
  async search({ topic, window, limit }, ctx) {
    const since = Math.floor(ctx.now().getTime() / 1000) - windowToDays(window) * 86_400;
    const url = withQuery("https://hn.algolia.com/api/v1/search", {
      query: topic,
      tags: "story",
      numericFilters: `created_at_i>${since}`,
      hitsPerPage: Math.min(limit, 100),
    });
    const data = await getJson<{ hits?: HnHit[] }>(ctx, url);
    // Algolia also matches URLs and story text; keep stories whose title is about the topic.
    const matches = topicMatcher(topic);
    return (data.hits ?? []).filter((h) => matches(h.title)).map(normalizeHnHit);
  },
};
