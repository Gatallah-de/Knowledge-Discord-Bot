import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { costUsd, maxCostUsd } from "../../src/llm/pricing.js";
import { replayFetch, requestHash } from "../../src/llm/record.js";
import { userMessage } from "../../src/llm/analyze.js";
import { storySystemPrompt } from "../../src/llm/storySummary.js";

describe("pricing (Haiku 5.5: $0.10 in, $0.50 out, cache write 1.25x, read 0.1x per MTok)", () => {
  it("prices every token class", () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 };
    expect(costUsd("claude-haiku-5-5", usage)).toBeCloseTo(0.1 + 0.5 + 0.125 + 0.01, 9);
  });

  it("bounds a call by its max output", () => {
    expect(maxCostUsd("claude-haiku-5-5", 1000, 400)).toBeCloseTo((1000 * 0.125 + 400 * 0.5) / 1e6, 12);
  });

  it("refuses to price unknown models", () => {
    expect(() => costUsd("claude-unknown", { input_tokens: 1, output_tokens: 1 })).toThrow(/No price/);
  });
});

describe("record/replay", () => {
  it("hashes requests independently of key order", () => {
    expect(requestHash('{"a":1,"b":{"c":2,"d":3}}')).toBe(requestHash('{"b":{"d":3,"c":2},"a":1}'));
    expect(requestHash('{"a":1}')).not.toBe(requestHash('{"a":2}'));
  });

  it("replays a recorded response and rejects unrecorded requests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kb-rec-"));
    const body = JSON.stringify({ model: "m", messages: [] });
    writeFileSync(join(dir, `${requestHash(body)}.json`), JSON.stringify({ request: {}, status: 200, response: { ok: 1 } }));
    const f = replayFetch(dir);
    const res = await f("https://api.anthropic.com/v1/messages", { method: "POST", body });
    expect(await res.json()).toEqual({ ok: 1 });
    await expect(f("x", { method: "POST", body: '{"other":1}' })).rejects.toThrow(/No recorded Claude response/);
  });
});

describe("recordingFetch", () => {
  it("records a new request once, and answers a recorded one from its recording", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { recordingFetch } = await import("../../src/llm/record.js");
    const dir = mkdtempSync(join(tmpdir(), "kb-rec-"));
    let real = 0;
    const f = recordingFetch(dir, (async () => {
      real++;
      return new Response(JSON.stringify({ n: real }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    const init = { method: "POST", body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }) };
    expect(await (await f("https://api.example/v1/messages", init)).json()).toEqual({ n: 1 });
    expect(await (await f("https://api.example/v1/messages", init)).json()).toEqual({ n: 1 });
    expect(real).toBe(1);
  });
});

describe("analysis request", () => {
  const item = { source: "rss", title: "Bundestag beschließt den Haushalt", url: "https://news.example.de/a", summary: "Deutschland plant…" };

  it("sends English items exactly as before, so their cached analyses still apply", () => {
    expect(userMessage(item)).toBe(
      "source: rss\ntitle: Bundestag beschließt den Haushalt\nurl: https://news.example.de/a\ntext: Deutschland plant…",
    );
    expect(userMessage({ ...item, lang: "en" })).toBe(userMessage(item));
  });

  it("asks for an English summary and English entity names for other languages", () => {
    expect(userMessage({ ...item, lang: "de" })).toMatch(/\nnote: the item is in German; write the summary in English and give entities their usual English names\.$/);
    expect(userMessage({ ...item, lang: "ar" })).toContain("the item is in Arabic");
  });
});

describe("story summary prompt", () => {
  it("frames the summary by the topic's type, and never asks for a comment on relevance", () => {
    expect(storySystemPrompt("tech")).toContain("why it matters to developers");
    for (const t of ["news", "gaming", "science", "other"] as const) {
      const p = storySystemPrompt(t);
      expect(p).not.toMatch(/developer|technology news/);
      expect(p).toContain("never comment on it");
    }
    expect(storySystemPrompt("news")).toContain("a news digest");
    expect(storySystemPrompt("gaming")).toContain("what it means for players");
    expect(storySystemPrompt("science")).toContain("why it matters to the field");
  });
});
