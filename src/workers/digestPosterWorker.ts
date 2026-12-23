// src/workers/digestPosterWorker.ts
import { makeWorker } from "../queue/client.js";
import { JOBS } from "../queue/jobs.js";
import { findTopItemsPaged } from "../db/items.js";
import { env } from "../config/env.js";
import { log } from "../util/logger.js";

/** Local payload shape so we don't depend on a missing exported type */
type WindowOpt = "24h" | "7d" | "30d";
type DigestPostPayload = {
  topic: string;
  sources?: string[];
  window?: WindowOpt;
  pageSize?: number;
  webhookUrl?: string;
};

/** ---- Simple webhook POST with retry (handles 429/5xx) ---- */
async function postWebhook(webhookUrl: string, payload: any, tries = 3): Promise<void> {
  let attempt = 0;
  let delay = 1000;

  while (true) {
    attempt++;
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.ok) return;

    const retryable = res.status === 429 || (res.status >= 500 && res.status < 600);
    const retryAfter = Number(res.headers.get("retry-after")) || (res.status === 429 ? 2 : 0);

    if (attempt >= tries || !retryable) {
      const text = await res.text().catch(() => "");
      throw new Error(`webhook HTTP ${res.status}${text ? `: ${text}` : ""}`);
    }

    const waitMs = Math.max(delay, retryAfter * 1000);
    await new Promise((r) => setTimeout(r, waitMs));
    delay *= 2; // exp backoff
  }
}

/** ---- Discord embed description must be <= 4096 chars ---- */
function chunkDescription(lines: string[], maxPerEmbed = 4096): string[] {
  const chunks: string[] = [];
  let cur = "";
  for (const ln of lines) {
    const addLen = (cur ? 1 : 0) + ln.length; // +1 for newline
    if (cur.length + addLen > maxPerEmbed) {
      if (cur) chunks.push(cur);
      if (ln.length > maxPerEmbed) {
        chunks.push(ln.slice(0, maxPerEmbed - 1) + "…");
        cur = "";
      } else {
        cur = ln;
      }
    } else {
      cur = cur ? cur + "\n" + ln : ln;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export function startDigestPosterWorker() {
  return makeWorker<DigestPostPayload>(JOBS.DIGEST_POST, async ({ data }) => {
  const topic = String(data.topic ?? "").trim();
  const window = (data.window ?? "24h") as WindowOpt;
  const pageSize = Math.max(1, Math.min(25, Number(data.pageSize ?? 6))); // Discord-friendly

  const sources: string[] = Array.isArray(data.sources) && data.sources.length
    ? Array.from(new Set(data.sources.map((s) => String(s).toLowerCase()).filter(Boolean)))
    : ["hn"];

  const webhook = data.webhookUrl || env.DIGEST_WEBHOOK_URL;
  if (!webhook) throw new Error("No DIGEST_WEBHOOK_URL set");
  if (!topic) throw new Error("No topic provided");

  log.info({ topic, sources, window, pageSize }, "digest_post:start");

  try {
    const { items, total } = await findTopItemsPaged(topic, pageSize, 0, sources, window);

    const lines =
      items.length > 0
        ? items.map((x: any, i: number) => {
            const title = (x.title ?? x.url ?? "").toString().trim();
            const safeTitle = title.length > 200 ? title.slice(0, 199) + "…" : title;
            return `**${i + 1}.** [${safeTitle}](${x.url})`;
          })
        : ["_No items found for this window/sources._"];

    const descChunks = chunkDescription(lines);
    const embeds = descChunks.map((desc, idx) => ({
      title: `Daily Digest • ${topic}${descChunks.length > 1 ? ` (part ${idx + 1}/${descChunks.length})` : ""}`,
      description: desc,
      color: 0x2b2d31,
      footer: { text: `sources: ${sources.join(", ")} • window: ${window} • total: ${total}` },
    }));

    await postWebhook(webhook, { embeds });

    log.info(
      { topic, sources, window, total, embeds: embeds.length },
      "digest_post:sent",
    );
  } catch (err: any) {
    log.error(
      { topic, sources, window, err: err?.message, stack: err?.stack },
      "digest_post:error",
    );
    throw err; // let BullMQ record failure/attempts
  }
});
}
