import axios from "axios";
import { hashId } from "../util/hashing.js";

export type RedditItem = {
  id: string;
  title: string;
  url: string;
  author: string;
  created_utc: number;
  ups: number;
  permalink: string;
};

/**
 * Fetch top Reddit posts for a query within a time window.
 * Uses the public JSON endpoint (no OAuth). Keep limits modest to avoid rate limits.
 *
 * @param query  e.g., "trump"
 * @param days   1 | 7 | 30
 * @param limit  up to ~50 (keep <= 40 to be safe)
 */
export async function fetchRedditTop(
  query: string,
  days = 7,
  limit = 30,
): Promise<RedditItem[]> {
  // Map window to Reddit's `t` param
  const t = days <= 1 ? "day" : days <= 7 ? "week" : "month";

  const { data } = await axios.get("https://www.reddit.com/search.json", {
    params: {
      q: query,
      sort: "top",
      t,
      type: "link",
      limit: Math.min(limit, 50),
      include_over_18: "on",
      restrict_sr: "off",
    },
    headers: {
      // Reddit requires a UA; keep it simple and unique to your app
      "User-Agent": "knowledge-bot/0.1 (+https://github.com/yourname/knowledge-bot)",
    },
  });

  const children = data?.data?.children ?? [];
  return children
    .map((c: any) => c?.data)
    .filter(Boolean)
    .map((d: any) => ({
      id: d.id,
      title: d.title,
      url: d.url_overridden_by_dest || d.url || `https://www.reddit.com${d.permalink}`,
      author: d.author,
      created_utc: d.created_utc,
      ups: d.ups ?? 0,
      permalink: d.permalink,
    }));
}

export function normalizeReddit(i: RedditItem) {
  const canonical = `https://www.reddit.com${i.permalink}`;
  const url = i.url || canonical;
  const id = hashId(["reddit", i.id, url]);

  return {
    id,
    source: "reddit" as const,
    url,
    title: i.title,
    author: i.author,
    published_at: new Date(i.created_utc * 1000).toISOString(),
    engagement: { upvotes: i.ups, permalink: canonical },
    summary: null,
    raw: i,
  };
}
