// src/sources/lobsters.ts: Lobsters has no JSON search, so use the topic's tag feed
// when one exists, otherwise filter the newest and hottest stories.
import { hashId } from "../util/hashing.js";
import { summarize } from "../util/text.js";
import { topicMatcher, topicSlug } from "../core/topicMatch.js";
import { getJson, SourceHttpError } from "./http.js";
import type { NormalizedItem, SourceAdapter, SourceContext } from "./types.js";

export type LobstersStory = {
  short_id: string;
  created_at: string;
  title: string;
  url: string;
  score: number;
  comment_count: number;
  description_plain?: string;
  submitter_user: string | { username: string };
  tags: string[];
  short_id_url: string;
  comments_url: string;
};

const BASE = "https://lobste.rs";

export function normalizeLobstersStory(s: LobstersStory): NormalizedItem {
  return {
    id: hashId(["lobsters", s.short_id]),
    source: "lobsters",
    url: s.url || s.comments_url,
    title: s.title,
    author: typeof s.submitter_user === "string" ? s.submitter_user : (s.submitter_user?.username ?? null),
    published_at: new Date(s.created_at).toISOString(),
    engagement: { score: s.score, comments: s.comment_count },
    summary: summarize(s.description_plain),
    raw: { ...s, tags: s.tags },
  };
}

async function tagFeed(ctx: SourceContext, tag: string): Promise<LobstersStory[] | null> {
  try {
    return await getJson<LobstersStory[]>(ctx, `${BASE}/t/${encodeURIComponent(tag)}.json`);
  } catch (err) {
    if (err instanceof SourceHttpError && err.status === 404) return null; // not a Lobsters tag
    throw err;
  }
}

export const lobsters: SourceAdapter = {
  key: "lobsters",
  displayName: "Lobsters",
  async search({ topic, limit }, ctx) {
    const tag = topicSlug(topic);
    let stories = tag ? await tagFeed(ctx, tag) : null;
    if (!stories) {
      const matches = topicMatcher(topic);
      const [newest, hottest] = await Promise.all([
        getJson<LobstersStory[]>(ctx, `${BASE}/newest.json`),
        getJson<LobstersStory[]>(ctx, `${BASE}/hottest.json`),
      ]);
      const seen = new Set<string>();
      stories = [...newest, ...hottest].filter(
        (s) => !seen.has(s.short_id) && seen.add(s.short_id) && (matches(s.title) || s.tags.some((t) => matches(t))),
      );
    }
    return stories.slice(0, limit).map(normalizeLobstersStory);
  },
};
