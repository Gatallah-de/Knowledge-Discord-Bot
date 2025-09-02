// src/workers/ingestWorker.ts
import { makeWorker, makeQueue } from "../queue/client.js";
import { JOBS, type IngestJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";

import { upsertItem } from "../db/items.js";
import { rescoreItemById } from "../core/scoring.js";
import { extractEntities } from "../core/entities.js";

import { SOURCES, type WindowOpt, type NormalizedItem } from "../sources/index.js";
import { sourcesConfig } from "../config/index.js";

/* Queues we publish to */
const { q: enrichQ } = makeQueue(JOBS.ENRICH);
const { q: graphQ }  = makeQueue(JOBS.BUILD_GRAPH);

/* ------------------------------ helpers ------------------------------ */
function hoursSince(iso?: string | null) {
  if (!iso) return 9_999;
  return (Date.now() - new Date(iso).getTime()) / 36e5;
}
function parseWindowToDays(window: WindowOpt): number {
  return window === "7d" ? 7 : window === "30d" ? 30 : 1;
}

// Topic aliases help catch near-matches in titles
const TOPIC_ALIASES: Record<string, string[]> = {
  ai: ["ai", "artificial intelligence", "openai", "machine learning", "ml", "neural network", "llm"],
  react: ["react", "reactjs", "react.js"],
  javascript: ["javascript", "js", "ecmascript", "es6", "node.js", "nodejs"],
  kubernetes: ["kubernetes", "k8s"],
  rust: ["rust", "rustlang"],
};

function buildMatchers(topic: string): RegExp[] {
  const t = topic.trim().toLowerCase();
  const aliases = TOPIC_ALIASES[t] ?? [t];
  return aliases.map((a) => {
    const safe = a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|\\W)${safe}(\\W|$)`, "i");
  });
}
function titleMatchesTopic(title: string | undefined | null, topic: string): boolean {
  if (!title) return false;
  return buildMatchers(topic).some((rx) => rx.test(title));
}

type Counters = { fetched: number; considered: number; kept: number; errors: number };
const emptyCounters = (): Counters => ({ fetched: 0, considered: 0, kept: 0, errors: 0 });

/* ------------------------------- worker ------------------------------- */
makeWorker<IngestJob>(JOBS.INGEST, async ({ data }) => {
  const topic = data.topic.trim();
  const topicLc = topic.toLowerCase();
  const window = data.window as WindowOpt;
  const days = parseWindowToDays(window);

  // Only allow sources that are both requested and enabled in YAML
  const enabled = new Set((sourcesConfig.enabled ?? []).map((s) => s.toLowerCase()));
  const requested = (data.sources ?? []).map((s) => s.toLowerCase());
  const sources = requested.filter((s) => enabled.has(s) && SOURCES.has(s));

  const counts: Record<string, Counters> = {};
  const started = Date.now();

  log.info({ topic, sources, window }, "ingest:start");

  // persist → rescore → enqueue enrich
  const persistAndQueue = async (
    n: NormalizedItem & { summary?: string | null } & Record<string, unknown>,
  ) => {
    // ✅ combine title+summary; extractor expects a single string
    const text = [n.title, n.summary].filter(Boolean).join(" — ");
    const ents = extractEntities(text); // returns Entity[]

    // ✅ coerce nullable fields to what DB expects
    const payload = {
      ...n,
      title: n.title ?? undefined,
      summary: n.summary ?? undefined,
      author: n.author ?? undefined,
      // keep published_at as string|null (undefined → null for consistency)
      published_at: n.published_at === undefined ? null : n.published_at,
      topics: [topicLc],
      entities: ents,
    };

    await upsertItem(payload as any);
    await rescoreItemById(n.id);

    // idempotent enrich via deterministic jobId
    await enrichQ.add(
      JOBS.ENRICH,
      { itemId: n.id },
      { jobId: `enrich:${n.id}`, removeOnComplete: 200, removeOnFail: 200 },
    );
  };

  // Iterate over requested+enabled sources using the registry
  for (const key of sources) {
    const adapter = SOURCES.get(key)!;
    counts[key] = emptyCounters();

    try {
      // fetch raw hits with unified signature
      const rawHits = await adapter.fetch({ topic, window });
      counts[key].fetched = rawHits.length;

      // normalize array → items
      const items = adapter.normalize(rawHits);

      for (const it of items as Array<NormalizedItem & { summary?: string | null }>) {
        counts[key].considered++;

        // light topic/title filter for noisy sources (keeps HN/Reddit sane)
        if ((key === "hn" || key === "reddit") && !titleMatchesTopic(it.title, topic)) continue;

        const recencyH = hoursSince(it.published_at);
        if (recencyH > days * 24) continue;

        await persistAndQueue(it);
        counts[key].kept++;
      }
    } catch (e: any) {
      counts[key].errors++;
      log.error({ source: key, err: e?.message, stack: e?.stack }, "ingest:source:error");
    }
  }

  // Kick the graph builder once per ingest run for this topic (idempotent)
  try {
    await graphQ.add(
      JOBS.BUILD_GRAPH,
      { topic },
      { jobId: `graph:${topic}`, removeOnComplete: 200, removeOnFail: 200 },
    );
  } catch {
    // non-fatal
  }

  const durationMs = Date.now() - started;
  log.info({ topic, window, durationMs, counts }, "ingest:done");
});
