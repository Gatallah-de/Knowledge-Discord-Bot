// src/sources/rss.ts: user-configured RSS/Atom feeds (src/config/sources.yml → rss.feeds).
// A search reads the feeds configured for the topic's type, and keeps entries that mention
// the topic or one of its other names (in a German or Arabic feed, its German or Arabic name).
import { hashId } from "../util/hashing.js";
import { summarize } from "../util/text.js";
import { topicMatcher } from "../core/topicMatch.js";
import { getText } from "./http.js";
import { parseFeed, type FeedEntry } from "./feed.js";
import type { NormalizedItem, SourceAdapter } from "./types.js";

export type FeedConfig = { name: string; url: string; types?: string[]; lang?: string };

export function normalizeFeedEntry(feed: FeedConfig, e: FeedEntry): NormalizedItem {
  return {
    id: hashId(["rss", feed.url, e.id ?? e.link]),
    source: "rss",
    url: e.link,
    title: e.title,
    author: e.author ?? feed.name,
    published_at: e.published,
    engagement: {},
    summary: summarize(e.summary),
    raw: {
      feed: feed.name,
      feed_url: feed.url,
      entry_id: e.id,
      link: e.link,
      // read by enrichment: Claude is asked for an English summary (src/llm/analyze.ts)
      ...(feed.lang && feed.lang !== "en" ? { lang: feed.lang } : {}),
    },
  };
}

export class AllFeedsFailedError extends AggregateError {
  override name = "AllFeedsFailedError";
}

export function createRssAdapter(allFeeds: FeedConfig[]): SourceAdapter {
  return {
    key: "rss",
    displayName: "RSS feeds",
    async search({ topic, limit, type = "tech", aliases = [], matchTerms = [] }, ctx) {
      const feeds = allFeeds.filter((f) => (f.types ?? ["tech"]).includes(type));
      if (feeds.length === 0) return [];
      // Match terms (place topics: "german", "bavaria", "hamburg") only widen what reaches the
      // topic; Claude's relevance check still decides what the digest shows.
      const matches = topicMatcher(topic, [...aliases, ...matchTerms]);
      const results = await Promise.allSettled(feeds.map(async (f) => ({ f, entries: parseFeed(await getText(ctx, f.url)) })));
      const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed.length === feeds.length) {
        throw new AllFeedsFailedError(failed.map((r) => r.reason), `All ${feeds.length} RSS feeds failed`);
      }
      results.forEach((r, i) => {
        if (r.status === "rejected") ctx.warn?.("rss feed failed", { feed: feeds[i].name, err: String(r.reason) });
      });
      const items: NormalizedItem[] = [];
      for (const r of results) {
        if (r.status !== "fulfilled") continue;
        for (const e of r.value.entries) {
          if (matches(e.title) || matches(e.summary)) items.push(normalizeFeedEntry(r.value.f, e));
        }
      }
      items.sort((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
      return items.slice(0, limit);
    },
  };
}
