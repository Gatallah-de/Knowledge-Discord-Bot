// src/sources/index.ts
export type WindowOpt = "24h" | "7d" | "30d";
export type FetchParams = { topic: string; window: WindowOpt };

export type NormalizedItem = {
  id: string;
  source: string;           // e.g. "hn" | "gnews" | "reddit" | "github"
  url: string;
  title?: string;
  author?: string;          // undefined means "no author"
  published_at?: string | null; // ISO or null
  engagement?: any;
  raw: any;
};

export type SourceAdapter = {
  key: string;
  fetch: (p: FetchParams) => Promise<any[]>;
  normalize: (raw: any[]) => NormalizedItem[];
  displayName: string;
  rateLimit?: { maxPerMin: number };
};

import * as hn from "./hn.js";
import * as gnews from "./googleNews.js";
import * as reddit from "./reddit.js";
import * as github from "./github.js";

function windowToDays(w: WindowOpt): number {
  return w === "7d" ? 7 : w === "30d" ? 30 : 1;
}

/* ------------------------------ fetch wraps ------------------------------ */
async function wrapHnFetch({ topic, window }: FetchParams) {
  const days = windowToDays(window);
  const LIMIT = 50;
  return hn.searchHnStories(topic, days, LIMIT);
}

async function wrapGnewsFetch({ topic, window }: FetchParams) {
  const days = windowToDays(window);
  return gnews.fetchGoogleNews(topic, days);
}

async function wrapRedditFetch({ topic, window }: FetchParams) {
  const days = windowToDays(window);
  const LIMIT = 50;
  return reddit.fetchRedditTop(topic, days, LIMIT);
}

async function wrapGithubFetch({ topic, window }: FetchParams) {
  const LIMIT = 50;
  return github.fetchGithubRepos(topic, LIMIT, window);
}

/* ---------------------------- normalize wraps ---------------------------- */
/**
 * Accepts any shape from source normalizers and coerces:
 * - id/source/url → strings
 * - author: null|undefined → undefined
 * - published_at: undefined → null (so DB can use nullable column consistently)
 */
type RoughItem = {
  id: unknown;
  source: unknown;
  url: unknown;
  title?: unknown;
  author?: string | null | undefined;
  published_at?: string | null | undefined;
  engagement?: unknown;
  raw: unknown;
};

function sanitize(x: RoughItem): NormalizedItem {
  return {
    id: String(x.id),
    source: String(x.source),
    url: String(x.url),
    title: typeof x.title === "string" ? x.title : undefined,
    author: x.author ?? undefined, // coerce null → undefined
    published_at: x.published_at === undefined ? null : x.published_at,
    engagement: x.engagement,
    raw: x.raw,
  };
}

const normHn = (raw: any[]) => raw.map((r) => sanitize(hn.normalizeHn(r)));
const normGnews = (raw: any[]) => raw.map((r) => sanitize(gnews.normalizeGoogleNews(r)));
const normReddit = (raw: any[]) => raw.map((r) => sanitize(reddit.normalizeReddit(r)));
const normGithub = (raw: any[]) => raw.map((r) => sanitize(github.normalizeGithub(r)));

/* ------------------------------ registry -------------------------------- */
const entries = [
  [
    "hn",
    {
      key: "hn",
      fetch: wrapHnFetch,
      normalize: normHn,
      displayName: "Hacker News",
      rateLimit: { maxPerMin: 60 },
    } satisfies SourceAdapter,
  ],
  [
    "gnews",
    {
      key: "gnews",
      fetch: wrapGnewsFetch,
      normalize: normGnews,
      displayName: "Google News",
      rateLimit: { maxPerMin: 60 },
    } satisfies SourceAdapter,
  ],
  [
    "reddit",
    {
      key: "reddit",
      fetch: wrapRedditFetch,
      normalize: normReddit,
      displayName: "Reddit",
      rateLimit: { maxPerMin: 60 },
    } satisfies SourceAdapter,
  ],
  [
    "github",
    {
      key: "github",
      fetch: wrapGithubFetch,
      normalize: normGithub,
      displayName: "GitHub",
      rateLimit: { maxPerMin: 30 },
    } satisfies SourceAdapter,
  ],
] as const satisfies ReadonlyArray<readonly [string, SourceAdapter]>;

export const SOURCES = new Map<string, SourceAdapter>(entries);

export function listEnabled(enabledKeys: string[]) {
  return enabledKeys.map((k) => k.toLowerCase()).filter((k) => SOURCES.has(k));
}
