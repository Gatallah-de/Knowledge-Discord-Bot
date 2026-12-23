// src/sources/http.ts
import type { SourceContext } from "./types.js";

// Generic, non-identifying client name (no personal or repository details).
export const USER_AGENT = "knowledge-bot/0.2";
const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export class SourceHttpError extends Error {
  override name = "SourceHttpError";
  constructor(
    readonly status: number,
    readonly url: string,
    detail = "",
  ) {
    super(`HTTP ${status} from ${new URL(url).host}${detail ? `: ${detail}` : ""}`);
  }
}

type RequestOpts = { headers?: Record<string, string>; timeoutMs?: number };

export async function getText(ctx: SourceContext, url: string, opts: RequestOpts = {}): Promise<string> {
  const res = await ctx.fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...opts.headers },
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    redirect: "follow",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new SourceHttpError(res.status, url, body.slice(0, 200).replace(/\s+/g, " ").trim());
  }
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BODY_BYTES) throw new SourceHttpError(res.status, url, `response too large (${len} bytes)`);
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) throw new SourceHttpError(res.status, url, "response too large");
  return text;
}

export async function getJson<T>(ctx: SourceContext, url: string, opts: RequestOpts = {}): Promise<T> {
  const text = await getText(ctx, url, { ...opts, headers: { Accept: "application/json", ...opts.headers } });
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SourceHttpError(200, url, "invalid JSON");
  }
}

export function withQuery(base: string, params: Record<string, string | number | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, String(v));
  return u.toString();
}
