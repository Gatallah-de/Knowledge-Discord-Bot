// test/helpers/fakeFetch.ts
// A fetch stand-in that serves recorded fixtures by URL and records every request.
import { readFileSync } from "node:fs";
import type { SourceContext } from "../../src/sources/types.js";

const FIXTURES = new URL("../fixtures/sources/", import.meta.url);

export function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), "utf8");
}

export type Route = {
  /** Matches when the request URL starts with this prefix, or satisfies the predicate. */
  match: string | ((url: URL) => boolean);
  status?: number;
  body?: string;
  /** Fixture file name; sets the body and a matching content type. */
  file?: string;
};

export type Request = { url: URL; headers: Record<string, string> };

export function fakeFetch(routes: Route[]) {
  const requests: Request[] = [];
  const fetch = (async (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    requests.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const route = routes.find((r) => (typeof r.match === "string" ? url.href.startsWith(r.match) : r.match(url)));
    if (!route) return new Response(`no route for ${url.href}`, { status: 599 });
    const body = route.file ? fixture(route.file) : (route.body ?? "");
    const type = route.file?.endsWith(".xml") ? "application/xml" : "application/json";
    return new Response(body, { status: route.status ?? 200, headers: { "content-type": type } });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

/** "Now" for the recorded fixtures (captured 2026-12-23). */
export const FIXTURE_NOW = new Date("2026-12-23T18:00:00Z");

export function testContext(routes: Route[], now = FIXTURE_NOW) {
  const { fetch, requests } = fakeFetch(routes);
  const warnings: Array<{ message: string; detail?: Record<string, unknown> }> = [];
  const ctx: SourceContext = { fetch, now: () => now, warn: (message, detail) => warnings.push({ message, detail }) };
  return { ctx, requests, warnings };
}
