import axios from "axios";
import { hashId } from "../util/hashing.js";

type GitHubRepo = {
  id: number;
  html_url: string;
  full_name: string;
  stargazers_count: number;
  created_at: string;
  owner: { login: string };
  description?: string | null;
};

function ghClient() {
  const headers: Record<string, string> = { "Accept": "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return axios.create({ baseURL: "https://api.github.com", headers });
}

export async function fetchGithubRepos(query: string, limit = 20, window: "24h"|"7d"|"30d" = "7d"): Promise<GitHubRepo[]> {
  const days = window === "24h" ? 1 : window === "7d" ? 7 : 30;
  const since = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString().slice(0, 10);
  // Star-sorted recency-ish query; you could also sort by updated desc
  const q = `${query} in:name,description,readme created:>=${since}`;
  const { data } = await ghClient().get("/search/repositories", {
    params: { q, sort: "stars", order: "desc", per_page: Math.min(limit, 30) }
  });
  return data.items as GitHubRepo[];
}

export function normalizeGithub(r: GitHubRepo) {
  const id = hashId(["github", r.id, r.html_url]);
  return {
    id,
    source: "github" as const,
    url: r.html_url,
    title: r.full_name,
    author: r.owner?.login ?? "unknown",
    published_at: r.created_at,
    engagement: { stars: r.stargazers_count },
    summary: r.description ?? null,
    raw: r
  };
}
