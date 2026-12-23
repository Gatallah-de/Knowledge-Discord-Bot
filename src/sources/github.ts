// src/sources/github.ts: recently created repositories, by stars.
import { hashId } from "../util/hashing.js";
import { env } from "../config/env.js";
import { getJson, withQuery } from "./http.js";
import { windowToDays, type NormalizedItem, type SourceAdapter } from "./types.js";

export type GitHubRepo = {
  id: number;
  html_url: string;
  full_name: string;
  stargazers_count: number;
  forks_count?: number;
  created_at: string;
  owner: { login: string } | null;
  description?: string | null;
};

export function normalizeGithubRepo(r: GitHubRepo): NormalizedItem {
  return {
    id: hashId(["github", r.id, r.html_url]),
    source: "github",
    url: r.html_url,
    title: r.full_name,
    author: r.owner?.login ?? null,
    published_at: new Date(r.created_at).toISOString(),
    engagement: { stars: r.stargazers_count, forks: r.forks_count ?? 0 },
    summary: r.description?.trim() || null,
    raw: r,
  };
}

export function createGithubAdapter(token = env.GITHUB_TOKEN): SourceAdapter {
  return {
    key: "github",
    displayName: "GitHub",
    async search({ topic, window, limit }, ctx) {
      const since = new Date(ctx.now().getTime() - windowToDays(window) * 86_400_000).toISOString().slice(0, 10);
      const url = withQuery("https://api.github.com/search/repositories", {
        q: `${topic} in:name,description,topics created:>=${since}`,
        sort: "stars",
        order: "desc",
        per_page: Math.min(limit, 100),
      });
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const data = await getJson<{ items?: GitHubRepo[] }>(ctx, url, { headers });
      return (data.items ?? []).map(normalizeGithubRepo);
    },
  };
}
