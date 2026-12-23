// src/sources/devto.ts: DEV Community articles by tag, ranked by popularity over the window.
import { hashId } from "../util/hashing.js";
import { summarize } from "../util/text.js";
import { topicSlug } from "../core/topicMatch.js";
import { getJson, withQuery } from "./http.js";
import { windowToDays, type NormalizedItem, type SourceAdapter } from "./types.js";

export type DevtoArticle = {
  id: number;
  title: string;
  description: string | null;
  url: string;
  canonical_url?: string | null;
  published_at: string;
  comments_count: number;
  public_reactions_count: number;
  reading_time_minutes?: number;
  tag_list: string[];
  user: { username: string; name?: string } | null;
};

export function normalizeDevtoArticle(a: DevtoArticle): NormalizedItem {
  return {
    id: hashId(["devto", a.id]),
    source: "devto",
    url: a.url,
    title: a.title,
    author: a.user?.username ?? null,
    published_at: new Date(a.published_at).toISOString(),
    engagement: { reactions: a.public_reactions_count, comments: a.comments_count },
    summary: summarize(a.description),
    // Keep the original's canonical URL so dedupe can match cross-posts.
    raw: { ...a, original_url: a.canonical_url ?? null },
  };
}

export const devto: SourceAdapter = {
  key: "devto",
  displayName: "DEV Community",
  async search({ topic, window, limit }, ctx) {
    const tag = topicSlug(topic);
    if (!tag) return [];
    const url = withQuery("https://dev.to/api/articles", {
      tag,
      top: windowToDays(window),
      per_page: Math.min(limit, 100),
    });
    const articles = await getJson<DevtoArticle[]>(ctx, url);
    return articles.map(normalizeDevtoArticle);
  },
};
