// src/llm/record.ts: record and replay Claude API traffic, so tests and CI run on real,
// recorded responses and never need a key.
//
// A recording is <dir>/<hash>.json, where hash identifies the request body (model, prompt,
// parameters). Only the request body and the response body are stored: no headers, so no key.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

type Fetch = typeof fetch;

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export function requestHash(body: string): string {
  return createHash("sha256").update(JSON.stringify(stable(JSON.parse(body)))).digest("hex").slice(0, 24);
}

function bodyOf(init?: RequestInit): string {
  if (typeof init?.body !== "string") throw new Error("llm record/replay: expected a JSON string body");
  return init.body;
}

/**
 * Wraps a real fetch: a request already recorded in `dir` is answered from its recording (so
 * re-running the recorder never changes existing recordings); any other passes through and
 * the exchange is written to `dir`.
 */
export function recordingFetch(dir: string, real: Fetch = fetch): Fetch {
  mkdirSync(dir, { recursive: true });
  const replay = replayFetch(dir);
  return async (input, init) => {
    const body = bodyOf(init);
    if (existsSync(join(dir, `${requestHash(body)}.json`))) return replay(input, init);
    const res = await real(input, init);
    const text = await res.clone().text();
    const file = join(dir, `${requestHash(body)}.json`);
    writeFileSync(
      file,
      JSON.stringify({ request: JSON.parse(body), status: res.status, response: JSON.parse(text) }, null, 2) + "\n",
    );
    return res;
  };
}

/** A fetch that answers only from recordings in `dir`; an unrecorded request is an error. */
export function replayFetch(dir: string): Fetch & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (_input: unknown, init?: RequestInit) => {
    const hash = requestHash(bodyOf(init));
    calls.push(hash);
    const file = join(dir, `${hash}.json`);
    if (!existsSync(file)) {
      throw new Error(`No recorded Claude response for request ${hash} in ${dir}. Re-record with scripts/recordLlm.ts.`);
    }
    const rec = JSON.parse(readFileSync(file, "utf8"));
    return new Response(JSON.stringify(rec.response), {
      status: rec.status,
      headers: { "content-type": "application/json", "request-id": `replay-${hash}` },
    });
  }) as Fetch & { calls: string[] };
  f.calls = calls;
  return f;
}
