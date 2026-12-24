// src/site/render.ts: the static demo site's HTML, from data gathered by src/site/build.ts.
// Pure: no database, so it can be tested on its own. Everything shown is public article data.
export type SiteStory = {
  title: string;
  url: string;
  meta: string; // "3h ago · Hacker News, DEV"
  summary: string | null;
  related: Array<{ title: string; url: string; source: string }>;
};
export type SiteTrend = { label: string; change: string; counts: string; category: string; spark: string; story: { title: string; url: string; source: string } | null };
export type SiteTopic = {
  topic: string;
  typeLabel: string;
  stories: SiteStory[];
  articles: number;
  chart: string | null; // image path, relative to the site
  network: string | null;
  clusters: string[];
  trends: SiteTrend[];
};
export type SiteData = { generatedAt: Date; topics: SiteTopic[]; howItWorks: HowItWorks };
export type HowItWorks = { model: string; budgetUsd: number; spentUsd: number; eval: { entityF1: number; relevanceAccuracy: number } | null };

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Only http(s) links are written; anything else becomes "#". */
export function safeUrl(u: string): string {
  return /^https?:\/\//i.test(u) ? esc(u) : "#";
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "topic";
const link = (url: string, text: string) => `<a href="${safeUrl(url)}" rel="noopener nofollow" target="_blank">${esc(text)}</a>`;

function storyHtml(s: SiteStory, n: number): string {
  const related = s.related.length
    ? `<p class="also">Also: ${s.related.map((r) => `${link(r.url, r.title)} <span class="src">(${esc(r.source)})</span>`).join(" · ")}</p>`
    : "";
  return `<li><p class="title"><span class="n">${n}.</span> ${link(s.url, s.title)}</p>
<p class="meta">${esc(s.meta)}</p>${s.summary ? `\n<p class="summary">${esc(s.summary)}</p>` : ""}${related ? `\n${related}` : ""}</li>`;
}

function trendHtml(t: SiteTrend): string {
  const story = t.story ? `<div class="example">${link(t.story.url, t.story.title)} <span class="src">(${esc(t.story.source)})</span></div>` : "";
  return `<li><span class="name">${esc(t.label)}</span> <span class="up">${esc(t.change)}</span> <span class="muted">${esc(t.counts)} · ${esc(t.category)}</span> <code class="spark">${esc(t.spark)}</code>${story}</li>`;
}

function topicHtml(t: SiteTopic): string {
  const id = slug(t.topic);
  const stories = t.stories.length
    ? `<ol class="stories">\n${t.stories.map((s, k) => storyHtml(s, k + 1)).join("\n")}\n</ol>`
    : `<p class="muted">No stories in the last 24 hours.</p>`;
  const chart = t.chart
    ? `<figure><img src="${esc(t.chart)}" alt="Top 10 entities for ${esc(t.topic)} over 7 days" loading="lazy" width="1100"><figcaption>Top entities over 7 days, colored by type; ↑/↓ against the 7 days before.</figcaption></figure>`
    : `<p class="muted">No entities yet.</p>`;
  const network = t.network
    ? `<figure><img src="${esc(t.network)}" alt="Entity network for ${esc(t.topic)} over 7 days" loading="lazy" width="1280"><figcaption>Entities mentioned together over 7 days${
        t.clusters.length ? `; clusters named by Claude: ${esc(t.clusters.join(" · "))}` : ""
      }.</figcaption></figure>`
    : `<p class="muted">No cluster large enough to draw yet.</p>`;
  const trends = t.trends.length
    ? `<ol class="trends">\n${t.trends.map(trendHtml).join("\n")}\n</ol><p class="muted small">Stories per day over the last 7 days, oldest first.</p>`
    : `<p class="muted">Nothing rose against the 7 days before.</p>`;
  return `<section id="${id}" class="topic">
<h2>${esc(t.topic)} <span class="type">${esc(t.typeLabel)}</span></h2>
<h3>Today's digest</h3>
<p class="muted small">${t.stories.length} top stories from ${t.articles} articles in the last 24 hours, grouped across sources and summarized.</p>
${stories}
<h3>Top entities</h3>
${chart}
<h3>Trends</h3>
${trends}
<h3>Network</h3>
${network}
</section>`;
}

function howHtml(h: HowItWorks): string {
  const evalLine = h.eval
    ? `<li>Measured on a hand-labelled evaluation set: entity F1 ${(h.eval.entityF1 * 100).toFixed(0)}%, relevance accuracy ${(h.eval.relevanceAccuracy * 100).toFixed(0)}%, checked in CI.</li>`
    : "";
  return `<section id="how" class="how">
<h2>How it works</h2>
<ol>
<li><b>Collect.</b> Every 3 hours the bot fetches followed topics from sources chosen by the topic's type: Hacker News, GitHub, Lobsters, DEV and engineering blogs for tech; Google News, Tagesschau, Deutsche Welle, BBC and Al Jazeera for news; gaming and science feeds likewise. Betting, press-release and SEO pages are dropped before analysis.</li>
<li><b>Understand.</b> Each new article is analyzed once by ${esc(h.model)}: its entities (with aliases, never the publisher), a short summary and whether it is really about the topic. Results are cached by content, and a monthly cost cap ($${h.budgetUsd.toFixed(0)}; $${h.spentUsd.toFixed(2)} spent this month) is checked before every call.</li>
<li><b>Group.</b> Articles are embedded locally and stored in Postgres with pgvector. Near-identical ones form a story; similar ones are grouped only if they share specific entities or Claude confirms they cover the same event.</li>
<li><b>Show.</b> In Discord: <code>/digest</code>, <code>/graph</code>, <code>/trends</code>, <code>/entity</code>, <code>/ask</code> and daily posts to followed channels. This page is built from the same data once a day.</li>
${evalLine}
</ol>
<p class="muted small">Source: <a href="https://github.com/Gatallah-de/Knowledge-Discord-Bot">github.com/Gatallah-de/Knowledge-Discord-Bot</a>. Headlines and summaries link to the original articles.</p>
</section>`;
}

const CSS = `:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0f1115;color:#e2e8f0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
header,main,footer{max-width:1180px;margin:0 auto;padding:0 20px}header{padding-top:28px}h1{margin:0;font-size:28px}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 8px}nav a{color:#e2e8f0;background:#1b1f27;border:1px solid #2a303b;border-radius:999px;padding:4px 14px;text-decoration:none}nav a:hover{border-color:#60a5fa}
a{color:#93c5fd}h2{margin:40px 0 4px;font-size:24px;border-top:1px solid #2a303b;padding-top:28px}h3{margin:28px 0 8px;font-size:18px;color:#cbd5e1}
.type{font-size:13px;color:#94a3b8;border:1px solid #2a303b;border-radius:6px;padding:1px 8px;vertical-align:middle}
.muted{color:#94a3b8}.small{font-size:14px}ol.stories{padding-left:0;list-style:none}ol.stories li{margin:0 0 18px}
.title{margin:0;font-weight:600}.n{color:#94a3b8}.meta{margin:2px 0;color:#94a3b8;font-size:14px}.summary{margin:4px 0;border-left:3px solid #2a303b;padding-left:10px}
.also{margin:2px 0;font-size:14px}.src{color:#94a3b8}figure{margin:0}img{max-width:100%;height:auto;border-radius:8px;border:1px solid #2a303b}figcaption{color:#94a3b8;font-size:14px;margin-top:6px}
ol.trends li{margin:0 0 10px}.name{font-weight:600}.up{color:#34d399}.spark{font-size:15px;letter-spacing:1px;color:#f59e0b;background:none}.example{font-size:14px}
.how li{margin-bottom:8px}footer{color:#94a3b8;font-size:14px;padding:32px 20px}`;

export function renderSite(d: SiteData): string {
  const when = d.generatedAt.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Knowledge bot: live demo</title>
<meta name="description" content="A Discord bot that collects news and tech stories, groups them across sources and summarizes them with Claude. Rebuilt daily from live data.">
<style>${CSS}</style>
</head>
<body>
<header>
<h1>Knowledge bot: live demo</h1>
<p class="muted">What the Discord bot shows, rebuilt from its live data once a day. Last built ${esc(when)}.</p>
<nav>${d.topics.map((t) => `<a href="#${slug(t.topic)}">${esc(t.topic)}</a>`).join("")}<a href="#how">How it works</a></nav>
</header>
<main>
${d.topics.map(topicHtml).join("\n")}
${howHtml(d.howItWorks)}
</main>
<footer>Built by the bot's own code from public articles; no Discord data is published.</footer>
</body>
</html>
`;
}
