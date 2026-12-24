// src/site/build.ts: gathers the static demo site's data with the same code as the Discord
// commands (/digest, /graph, /trends), and writes index.html and its images to a folder.
//
// Run inside the bot container (it needs the database and the queue): node dist/site/cli.js <dir>.
// scripts/publish-site.sh runs it daily on the laptop and pushes the folder to gh-pages.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Baseline } from "../eval/gate.js";
import { join } from "node:path";
import { publishIngest, waitForIngest } from "../queue/publish.js";
import { unjudgedForTopic, waitForJudgement } from "../db/items.js";
import { loadStories, storySources } from "../core/stories.js";
import { resolveTopic, sourcesForType, TOPIC_TYPE_LABELS } from "../core/topicType.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { sourceLabel, engagementLabel } from "../core/engagement.js";
import { CATEGORY_LABELS, changeLabel } from "../core/entityStats.js";
import { risingEntities, sparkline } from "../core/trends.js";
import { topicNetwork } from "../core/network.js";
import { itemTitle, storySummary, SUMMARY_MAX, truncateSentences } from "../bot/digestView.js";
import { chartReply, networkReply } from "../bot/commands/graph.js";
import { llmModel, spentThisMonthUsd } from "../llm/client.js";
import { env } from "../config/env.js";
import { log } from "../util/logger.js";
import { renderSite, type HowItWorks, type SiteData, type SiteStory, type SiteTopic } from "./render.js";

export const SITE_STORIES = 10;
const JUDGEMENT_WAIT_MS = 60_000;

/** A fixed time, not "3h ago": the page is read long after it is built. */
export function siteTime(iso: string | Date | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/** Engagement worth showing: "12 points", never "0 ♥". */
export function siteEngagement(label: string | null): string | null {
  return label && !/^0\D/.test(label) ? label : null;
}

/** The scores the CI gate holds the analysis to (src/eval/baseline.json, copied into dist). */
function baselineScores(): HowItWorks["eval"] {
  try {
    const b = JSON.parse(readFileSync(new URL("../eval/baseline.json", import.meta.url), "utf8")) as Baseline;
    return { entityF1: b.scores.entityF1 / 100, relevanceAccuracy: b.scores.relevanceAccuracy / 100 };
  } catch {
    return null;
  }
}

const fileSafe = (t: string) => normalizeTopic(t).replace(/[^a-z0-9]+/g, "-") || "topic";

/** Fetch the topic's newest items and let Claude judge them, as /digest does (with more patience). */
async function refresh(topic: string): Promise<void> {
  const info = await resolveTopic(topic);
  const jobId = await publishIngest({ topic, sources: sourcesForType(info.type), window: "24h" });
  await waitForIngest(jobId, 60_000);
  await waitForJudgement(topic, undefined, "24h", JUDGEMENT_WAIT_MS);
}

/** Today's top stories, as in /digest; stories Claude hasn't judged yet are left out. */
async function digest(topic: string): Promise<{ stories: SiteStory[]; articles: number }> {
  const all = await loadStories(topic, undefined, "24h");
  const unchecked = await unjudgedForTopic(topic, all.flatMap((s) => s.members.map((m) => m.id)));
  const stories = all.filter((s) => !unchecked.has(s.lead.id)).slice(0, SITE_STORIES);
  const out: SiteStory[] = [];
  for (const s of stories) {
    const summary = await storySummary(topic, s);
    const meta = [siteTime(s.lead.published_at), siteEngagement(engagementLabel(s.lead.source, s.lead.engagement)), [...new Set(storySources(s).map(sourceLabel))].join(", ")]
      .filter(Boolean)
      .join(" · ");
    out.push({
      title: itemTitle(s.lead, 160),
      url: s.lead.url,
      meta,
      summary: summary ? truncateSentences(summary, SUMMARY_MAX) : null,
      related: s.members.slice(1, 4).map((m) => ({ title: itemTitle(m, 90), url: m.url, source: sourceLabel(m.source) })),
    });
  }
  return { stories: out, articles: all.reduce((n, s) => n + s.members.length, 0) };
}

export async function gatherTopic(topic: string, outDir: string, { fetch = true } = {}): Promise<SiteTopic> {
  if (fetch) await refresh(topic);
  const info = await resolveTopic(topic);
  const name = fileSafe(topic);
  const { stories, articles } = await digest(topic);

  const chart = await chartReply(topic, "7d");
  const chartFile = chart.files?.[0] ? `img/${name}-chart.png` : null;
  if (chartFile) writeFileSync(join(outDir, chartFile), chart.files![0].attachment);

  const net = await topicNetwork(topic, "7d");
  const netReply = await networkReply(net);
  const netFile = netReply.files?.[0] ? `img/${name}-network.png` : null;
  if (netFile) writeFileSync(join(outDir, netFile), netReply.files![0].attachment);

  const trends = (await risingEntities(topic, "7d")).map((t) => ({
    label: t.entity.label,
    change: changeLabel(t.entity),
    counts: `${t.entity.previous} → ${t.entity.current}`,
    category: CATEGORY_LABELS[t.entity.category],
    spark: sparkline(t.perDay),
    story: t.story ? { title: t.story.title ?? t.story.url, url: t.story.url, source: sourceLabel(t.story.source) } : null,
  }));
  return {
    topic: normalizeTopic(topic),
    typeLabel: TOPIC_TYPE_LABELS[info.type],
    stories,
    articles,
    chart: chartFile,
    network: netFile,
    clusters: net.clusters.map((c) => c.name),
    trends,
  };
}

/** Builds the whole site into outDir; returns what it wrote. */
export async function buildSite(
  topics: string[],
  outDir: string,
  { fetch = true, how = {} }: { fetch?: boolean; how?: Partial<HowItWorks> } = {},
): Promise<SiteData> {
  mkdirSync(join(outDir, "img"), { recursive: true });
  const gathered: SiteTopic[] = [];
  for (const t of topics) {
    const started = Date.now();
    gathered.push(await gatherTopic(t, outDir, { fetch }));
    log.info({ topic: t, ms: Date.now() - started }, "site:topic");
  }
  const data: SiteData = {
    generatedAt: new Date(),
    topics: gathered,
    howItWorks: { model: llmModel(), budgetUsd: env.LLM_MONTHLY_BUDGET_USD, spentUsd: await spentThisMonthUsd(), eval: baselineScores(), ...how },
  };
  writeFileSync(join(outDir, "index.html"), renderSite(data));
  writeFileSync(join(outDir, ".nojekyll"), "");
  return data;
}
