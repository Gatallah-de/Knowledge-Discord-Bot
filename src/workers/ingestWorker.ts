// src/workers/ingestWorker.ts
import { makeWorker } from "../queue/client.js";
import { JOBS, type IngestJob } from "../queue/jobs.js";
import { enqueueEnrich, enqueueGraph } from "../queue/enqueue.js";
import { log } from "../util/logger.js";

import { attachTopic, upsertSourceItem } from "../db/items.js";
import { rescoreItemById } from "../core/scoring.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { scoreItemTopics } from "../embed/relevance.js";
import { resolveTopic, sourcesForType } from "../core/topicType.js";
import { recordFetch } from "../core/topicFetches.js";

import {
  SOURCES,
  defaultContext,
  enabledSources,
  windowToDays,
  type NormalizedItem,
  type SourceAdapter,
  type SourceContext,
} from "../sources/index.js";

const PER_SOURCE_LIMIT = 50;

/** kept: stored for the topic; queuedEnrich: of those, new or changed and sent for enrichment. */
export type SourceCounts = { fetched: number; kept: number; outsideWindow: number; queuedEnrich: number; error?: string };
export type IngestResult = { topic: string; counts: Record<string, SourceCounts>; durationMs: number };

export type IngestDeps = {
  sources?: ReadonlyMap<string, SourceAdapter>;
  context?: () => SourceContext;
  enabled?: () => readonly string[];
};

function isWithinWindow(item: NormalizedItem, days: number, now: Date): boolean {
  if (!item.published_at) return false;
  const ageMs = now.getTime() - new Date(item.published_at).getTime();
  // Small tolerance for clock skew between us and the source.
  return ageMs <= days * 86_400_000 && ageMs >= -3_600_000;
}

/** Store the item, link it to the topic, and queue enrichment only if its content changed. */
async function persistAndQueue(n: NormalizedItem, topic: string): Promise<boolean> {
  const { needsEnrich } = await upsertSourceItem(n);
  await attachTopic(n.id, topic);
  await rescoreItemById(n.id);
  if (!needsEnrich) {
    // Already enriched: judge it against this (possibly new) topic from what's stored.
    await scoreItemTopics(n.id, topic).catch((err) => log.warn({ err, itemId: n.id }, "ingest:relevance_failed"));
    return false;
  }
  await enqueueEnrich(n.id);
  return true;
}

/** Ingest one topic from the requested (and enabled) sources. */
export async function runIngest(job: IngestJob, deps: IngestDeps = {}): Promise<IngestResult> {
  const sources = deps.sources ?? SOURCES;
  const enabled = new Set(deps.enabled?.() ?? enabledSources());
  const ctx = { warn: (msg: string, detail?: Record<string, unknown>) => log.warn(detail, msg), ...(deps.context ?? defaultContext)() };

  const topic = normalizeTopic(job.topic);
  const days = windowToDays(job.window);
  const keys = [...new Set(job.sources.map((s) => s.toLowerCase()))].filter((k) => enabled.has(k) && sources.has(k));

  const info = await resolveTopic(topic);
  const started = Date.now();
  const counts: Record<string, SourceCounts> = {};
  log.info({ topic, sources: keys, window: job.window }, "ingest:start");

  for (const key of keys) {
    const c: SourceCounts = (counts[key] = { fetched: 0, kept: 0, outsideWindow: 0, queuedEnrich: 0 });
    try {
      const params = { topic, window: job.window, limit: PER_SOURCE_LIMIT, type: info.type, aliases: info.aliases, matchTerms: info.matchTerms };
      const items = await sources.get(key)!.search(params, ctx);
      c.fetched = items.length;
      const now = ctx.now();
      for (const it of items) {
        if (!isWithinWindow(it, days, now)) {
          c.outsideWindow++;
          continue;
        }
        if (await persistAndQueue(it, topic)) c.queuedEnrich++;
        c.kept++;
      }
    } catch (err) {
      c.error = (err as Error)?.message ?? String(err);
      log.error({ source: key, err }, "ingest:source:error");
    }
  }

  // A fetch with all of the type's sources, at least one of which answered, makes the topic
  // fresh: /digest then serves it from stored items (src/core/topicFetches.ts).
  const complete = sourcesForType(info.type).every((k) => keys.includes(k) || !enabled.has(k) || !sources.has(k));
  if (complete && keys.some((k) => !counts[k].error)) {
    await recordFetch(topic, job.window).catch((err) => log.warn({ err, topic }, "ingest:record_fetch_failed"));
  }

  // Kick the graph builder once per ingest run for this topic.
  await enqueueGraph(topic).catch((err) => log.warn({ err, topic }, "ingest:graph_enqueue_failed"));

  const result = { topic, counts, durationMs: Date.now() - started };
  log.info(result, "ingest:done");
  return result;
}

export function startIngestWorker(deps: IngestDeps = {}) {
  return makeWorker<IngestJob>(JOBS.INGEST, ({ data }) => runIngest(data, deps));
}
