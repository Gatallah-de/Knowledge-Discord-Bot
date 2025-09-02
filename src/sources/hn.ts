import axios from "axios";
import { hashId } from "../util/hashing.js";

/**
 * Hacker News (Firebase) item type (subset).
 */
export type HnItem = {
  id: number;
  title: string;
  url?: string;
  by: string;
  time: number;   // epoch seconds
  score: number;
};

/**
 * Algolia HN search hit (stories only).
 */
type HnSearchHit = {
  objectID: string;
  title: string | null;
  url: string | null;
  author: string | null;
  points: number | null;
  created_at_i: number; // epoch seconds
};

/* -------------------------------------------------------------------------- */
/*  Firebase "top stories" (kept for completeness / fallback)                 */
/* -------------------------------------------------------------------------- */

/**
 * Fetch top stories from Hacker News (Firebase).
 * Default limit = 20, cap at 50 to avoid API abuse.
 */
export async function fetchHnTop(limit = 20): Promise<HnItem[]> {
  const { data: ids } = await axios.get<number[]>(
    "https://hacker-news.firebaseio.com/v0/topstories.json",
  );

  const slice = ids.slice(0, Math.min(limit, 50));
  const top = await Promise.all(
    slice.map((id) =>
      axios
        .get<HnItem>(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)
        .then((r) => r.data),
    ),
  );

  return top.filter((t): t is HnItem => !!t && typeof t.id === "number");
}

/**
 * Normalize a Firebase HN item into our shared Item shape.
 */
export function normalizeHn(i: HnItem) {
  const url = i.url ?? `https://news.ycombinator.com/item?id=${i.id}`;
  const id = hashId(["hn", i.id, url]);

  return {
    id,
    source: "hn" as const,
    url,
    title: i.title,
    author: i.by,
    published_at: new Date(i.time * 1000).toISOString(),
    engagement: { score: i.score },
    summary: null,
    raw: i,
  };
}

/* -------------------------------------------------------------------------- */
/*  Algolia HN search (use this for topic-focused ingestion)                  */
/* -------------------------------------------------------------------------- */

/**
 * Search HN stories by query within a time window using Algolia.
 * @param query Topic (e.g., "react", "kubernetes")
 * @param days  Window in days (1, 7, 30)
 * @param limit Max results (cap 50)
 */
export async function searchHnStories(
  query: string,
  days = 7,
  limit = 30,
): Promise<HnSearchHit[]> {
  const since = Math.floor(Date.now() / 1000) - days * 24 * 3600;

  const { data } = await axios.get("https://hn.algolia.com/api/v1/search", {
    params: {
      query,
      tags: "story",
      numericFilters: `created_at_i>${since}`,
      hitsPerPage: Math.min(limit, 50),
      page: 0,
    },
  });

  return (data?.hits ?? []) as HnSearchHit[];
}

/**
 * Normalize an Algolia HN search hit into our shared Item shape.
 */
export function normalizeHnSearch(hit: HnSearchHit) {
  const hnUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
  const url = hit.url ?? hnUrl;
  const id = hashId(["hn-search", hit.objectID, url]);

  return {
    id,
    source: "hn" as const,
    url,
    title: hit.title ?? "(no title)",
    author: hit.author ?? "unknown",
    published_at: new Date(hit.created_at_i * 1000).toISOString(),
    engagement: { score: hit.points ?? 0 },
    summary: null,
    raw: hit,
  };
}
