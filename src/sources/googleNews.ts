import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import { hashId } from "../util/hashing.js";

export type GNewsItem = {
  title: string;
  link: string;
  pubDate?: string;
  source?: { "#text"?: string; "@_url"?: string } | string;
  description?: string;
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
});

/**
 * Fetch Google News search feed for a query using RSS.
 * Locale defaults are en-US; customize via params if needed.
 * Docs (informal): https://news.google.com/rss
 */
export async function fetchGoogleNews(
  query: string,
  limit = 20,
  opts?: { hl?: string; gl?: string; ceid?: string }, // e.g., hl=en-US, gl=US, ceid=US:en
): Promise<GNewsItem[]> {
  const hl = opts?.hl ?? "en-US";
  const gl = opts?.gl ?? "US";
  const ceid = opts?.ceid ?? "US:en";

  const url = "https://news.google.com/rss/search";
  const { data: xml } = await axios.get(url, {
    params: { q: query, hl, gl, ceid },
    // Set a UA to be polite
    headers: { "User-Agent": "knowledge-bot/0.1 (GoogleNews RSS fetch)" },
    timeout: 12_000,
  });

  const doc = parser.parse(xml);
  const items: any[] = doc?.rss?.channel?.item ?? [];
  // Normalize and slice
  return items.slice(0, limit).map((i) => ({
    title: i.title,
    link: i.link,
    pubDate: i.pubDate,
    source: i.source,            // often like: { "#text": "Reuters", "@_url": "https://..." }
    description: i.description,  // HTML summary
  }));
}

export function normalizeGoogleNews(i: GNewsItem) {
  const id = hashId(["gnews", i.link]);
  const published = i.pubDate ? new Date(i.pubDate).toISOString() : null;
  const srcName =
    typeof i.source === "string"
      ? i.source
      : i.source?.["#text"] || null;

  return {
    id,
    source: "gnews" as const,
    url: i.link,
    title: i.title,
    author: srcName,
    published_at: published,
    engagement: {},             // no counts in RSS
    summary: null,              // could strip HTML from description if you want
    raw: i,
  };
}
