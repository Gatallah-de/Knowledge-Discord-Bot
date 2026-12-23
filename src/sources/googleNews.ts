// src/sources/googleNews.ts: Google News search RSS.
import { hashId } from "../util/hashing.js";
import { summarize } from "../util/text.js";
import { getText, withQuery } from "./http.js";
import { parseFeed, type FeedEntry } from "./feed.js";
import { windowToDays, type NormalizedItem, type SourceAdapter } from "./types.js";

/** Google appends " - Publisher" to titles; drop it when it matches the <source>. */
function cleanTitle(title: string, publisher: string | null): string {
  const suffix = publisher ? ` - ${publisher}` : "";
  return suffix && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title;
}

export function normalizeGoogleNewsEntry(e: FeedEntry): NormalizedItem {
  return {
    id: hashId(["gnews", e.link]),
    source: "gnews",
    url: e.link,
    title: cleanTitle(e.title, e.sourceName),
    author: e.sourceName,
    published_at: e.published,
    engagement: {},
    summary: summarize(e.summary),
    raw: e,
  };
}

export const googleNews: SourceAdapter = {
  key: "gnews",
  displayName: "Google News",
  async search({ topic, window, limit }, ctx) {
    // `when:` narrows the search server-side; the worker still enforces the window.
    const url = withQuery("https://news.google.com/rss/search", {
      q: `${topic} when:${windowToDays(window)}d`,
      hl: "en-US",
      gl: "US",
      ceid: "US:en",
    });
    const entries = parseFeed(await getText(ctx, url));
    return entries.slice(0, limit).map(normalizeGoogleNewsEntry);
  },
};
