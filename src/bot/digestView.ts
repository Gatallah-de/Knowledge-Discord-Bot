// src/bot/digestView.ts: a topic's digest as Discord messages, one story per entry.
//
// Shared by /digest, its Prev/Next/Refresh buttons and the posts to followed channels. A
// digest's result set is saved as a snapshot when it is first shown; Prev/Next page within it.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";
import type { WindowOpt } from "../config/env.js";
import { engagementLabel, sourceLabel } from "../core/engagement.js";
import { loadStories, loadStoriesByIds, storySources, type Story, type StoryItem } from "../core/stories.js";
import { getSnapshot, saveSnapshot, type Snapshot } from "../core/digestSnapshot.js";
import { TOPIC_TYPE_LABELS, isTopicType, resolveTopic } from "../core/topicType.js";
import { fetchedAgo, lastFetch } from "../core/topicFetches.js";
import { normalizeTopic } from "../core/topicMatch.js";
import { contentHash, unjudgedForTopic } from "../db/items.js";
import { summarizeStory } from "../llm/storySummary.js";
import { log } from "../util/logger.js";

/** At most this many stories a page; fewer when their text wouldn't fit (see layoutPages). */
export const STORIES_PER_PAGE = 5;
const MAX_RELATED = 2;
/** Discord's limit for an embed description. */
export const DESCRIPTION_LIMIT = 4096;
const STORY_SEPARATOR = "\n\n";
/** Longest summary shown (formatStory). */
const SUMMARY_MAX = 320;
/** Visible text of an "Also:" link: Google News URLs alone take 150–700 characters. */
const RELATED_TITLE_MAX = 60;
/** Room for what can grow after a page is laid out: an engagement count, the age label. */
const LAYOUT_SLACK = 64;

export function truncate(text: string | null | undefined, max: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Text that fits in max characters, ending at a sentence boundary: the whole sentences that
 * fit. Only if not even the first sentence fits is it cut at a word, with "…".
 */
export function truncateSentences(text: string | null | undefined, max: number): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // A sentence ends at . ! ? (optionally closed by a quote or bracket) before a space and a
  // capital, digit or quote: "e.g. this" and "v1.2" don't end one.
  const end = /[.!?]["'”’)\]]?(?= +["'“‘(]?[\p{Lu}\p{N}])/gu;
  let cut = 0;
  for (const m of t.slice(0, max + 1).matchAll(end)) {
    const at = m.index + m[0].length;
    if (at <= max) cut = at;
  }
  return cut > 0 ? t.slice(0, cut) : truncate(t, max);
}

/** Discord renders "[a](b)" as a link: keep brackets in titles from breaking it. */
const linkText = (s: string) => s.replace(/[[\]]/g, "");

export function ageLabel(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const h = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 3.6e6));
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function itemTitle(i: StoryItem, max = 110): string {
  return linkText(truncate(i.title ?? i.url, max));
}

/** The most characters a story can take on a page: with the longest summary, plus slack. */
export function storyBudget(s: Story, n: number): number {
  return formatStory(s, n, "x".repeat(SUMMARY_MAX), 0, true).length + LAYOUT_SLACK;
}

/**
 * The page of each story: up to STORIES_PER_PAGE a page, and a story that wouldn't fit in the
 * page's description moves to the next one. Laid out once, when the snapshot is taken, from
 * each story's largest possible size, so every page always fits and paging never moves a story.
 */
export function layoutPages(stories: Story[], limit = DESCRIPTION_LIMIT): number[] {
  const pages: number[] = [];
  let page = 0;
  let used = 0;
  let count = 0;
  stories.forEach((s, i) => {
    const size = storyBudget(s, i + 1);
    if (count > 0 && (count >= STORIES_PER_PAGE || used + STORY_SEPARATOR.length + size > limit)) {
      page++;
      used = 0;
      count = 0;
    }
    used += (count > 0 ? STORY_SEPARATOR.length : 0) + size;
    count++;
    pages.push(page);
  });
  return pages;
}

/** A page's description; should a story still be too long, its "Also:" links, then its summary, go. Never cut. */
function pageDescription(parts: Array<{ s: Story; n: number; summary: string | null; unchecked: boolean }>, now: number): string {
  for (const level of [0, 1, 2]) {
    const text = parts.map((p) => formatStory(p.s, p.n, level < 2 ? p.summary : null, now, p.unchecked, level < 1)).join(STORY_SEPARATOR);
    if (text.length <= DESCRIPTION_LIMIT || level === 2) return text;
  }
  return "";
}

/** One story as a digest entry: headline, meta line, summary, and up to two related links. */
export function formatStory(s: Story, n: number, summary: string | null, now = Date.now(), unchecked = false, related = true): string {
  const lead = s.lead;
  const sources = storySources(s).map(sourceLabel);
  const meta = [
    ageLabel(lead.published_at, now),
    engagementLabel(lead.source, lead.engagement),
    [...new Set(sources)].join(", "),
    unchecked ? UNCHECKED_LABEL : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lines = [`**${n}. [${itemTitle(lead)}](${lead.url})**`, meta];
  if (summary) lines.push(`> ${truncateSentences(summary, SUMMARY_MAX)}`);
  const others = related ? s.members.slice(1, 1 + MAX_RELATED) : [];
  if (others.length) {
    const more = s.members.length - 1 - others.length;
    const links = others.map((r) => `[${itemTitle(r, RELATED_TITLE_MAX)}](${r.url}) (${sourceLabel(r.source)})`).join(" · ");
    lines.push(`Also: ${links}${more > 0 ? ` and ${more} more` : ""}`);
  }
  return lines.join("\n");
}

/** Summary for a story: Claude's for multi-article stories, else the item's own. */
async function storySummary(topic: string, s: Story): Promise<string | null> {
  const own = s.lead.ai_summary ?? null;
  if (s.members.length < 2) return own ?? (truncateSentences(s.lead.summary, 240) || null);
  try {
    const combined = await summarizeStory(
      topic,
      s.members.map((m) => ({
        source: m.source,
        title: m.title,
        text: m.ai_summary ?? m.summary,
        contentHash: m.content_hash ?? contentHash({ title: m.title ?? "", summary: m.summary, url: m.url }),
      })),
    );
    return combined ?? own;
  } catch (err) {
    log.warn({ err, topic }, "digest:story_summary_failed");
    return own;
  }
}

/** Shown on a story whose relevance Claude hadn't judged yet when the digest was taken. */
export const UNCHECKED_LABEL = "⏳ not checked yet";

export type DigestState = { topic: string; sources: string[]; window: WindowOpt; page: number };

/**
 * A button's custom id: the snapshot it pages through and the page it shows. A disabled
 * button gets a suffix, so Prev and Next never share an id (Discord requires unique ids).
 */
export function digestCustomId(kind: "page" | "refresh", snapshot: string, page: number, suffix = ""): string {
  return ["digest", kind, snapshot, String(page)].join(":") + suffix;
}

/** 👍/👎 on the story at storyIndex (0-based, across pages) of a snapshot. */
export function voteCustomId(snapshot: string, storyIndex: number, vote: "up" | "down"): string {
  return ["vote", snapshot, String(storyIndex), vote].join(":");
}

export function parseVoteCustomId(id: string): { snapshot: string; storyIndex: number; vote: 1 | -1 } | null {
  const m = /^vote:([\w-]{12}):(\d{1,4}):(up|down)$/.exec(id);
  return m ? { snapshot: m[1], storyIndex: Number(m[2]), vote: m[3] === "up" ? 1 : -1 } : null;
}

export type DigestButton =
  | { kind: string; snapshot: string; page: number }
  /** A button on a message posted before snapshots: topic, sources and window in the id. */
  | { kind: string; legacy: DigestState };

export function parseDigestCustomId(id: string): DigestButton | null {
  const parts = id.split(":");
  if (parts[0] !== "digest" || !parts[1] || !parts[2]) return null;
  const page = (p: string | undefined) => Math.max(0, parseInt(p ?? "0", 10) || 0);
  if (parts.length >= 6 && /^(24h|7d|30d)$/.test(parts[4])) {
    const [, kind, t, src, window, p] = parts;
    return {
      kind,
      legacy: {
        topic: decodeURIComponent(t),
        sources: decodeURIComponent(src ?? "").split(",").filter(Boolean),
        window: window as WindowOpt,
        page: page(p),
      },
    };
  }
  return { kind: parts[1], snapshot: parts[2], page: page(parts[3]) };
}

export type DigestMessage = {
  embed: EmbedBuilder;
  components: ActionRowBuilder<ButtonBuilder>[];
  stories: number;
  snapshot: string;
};

/**
 * A fresh digest: runs the query and saves what it found as a snapshot, which the message's
 * buttons then page through.
 */
export async function buildDigest(st: DigestState, opts: { buttons?: boolean; title?: string } = {}): Promise<DigestMessage> {
  const stories = await loadStories(st.topic, st.sources.length ? st.sources : undefined, st.window);
  const unchecked = await unjudgedForTopic(st.topic, stories.flatMap((s) => s.members.map((m) => m.id)));
  const { type } = await resolveTopic(st.topic);
  const fetchedAt = st.sources.length ? null : await lastFetch(normalizeTopic(st.topic), st.window);
  const snap = await saveSnapshot(
    { topic: st.topic, sources: st.sources, window: st.window, title: opts.title ?? null, topicType: type, fetchedAt },
    stories,
    unchecked,
    layoutPages(stories),
  );
  return renderDigest(snap, stories, st.page, opts);
}

/** "fetched 2 h ago", when the stories came from a fetch at least 5 minutes before the digest. */
function fetchedLabel(snap: Snapshot): string | null {
  if (!snap.fetchedAt) return null;
  const age = snap.createdAt.getTime() - snap.fetchedAt.getTime();
  return age >= 5 * 60_000 ? `fetched ${fetchedAgo(snap.fetchedAt, snap.createdAt.getTime())}` : null;
}

/** A page of a digest already shown, from its snapshot; null if the snapshot is gone. */
export async function buildDigestPage(snapshotId: string, page: number): Promise<DigestMessage | null> {
  const snap = await getSnapshot(snapshotId);
  if (!snap) return null;
  const stories = await loadStoriesByIds(snap.stories.map((s) => s.ids));
  return renderDigest(snap, stories, page, {});
}

/** The snapshot's stories that were unchecked, by lead id (stories keep their lead). */
function uncheckedLeads(snap: Snapshot): Set<string> {
  return new Set(snap.stories.filter((s) => s.unchecked).map((s) => s.ids[0]));
}

async function renderDigest(snap: Snapshot, stories: Story[], requestedPage: number, opts: { buttons?: boolean; title?: string }): Promise<DigestMessage> {
  // The snapshot's layout; older snapshots (and one whose stories were deleted since) are laid out now.
  const stored = snap.stories.map((s) => s.page);
  const pageOf = stored.length === stories.length && stored.every((p) => typeof p === "number") ? (stored as number[]) : layoutPages(stories);
  const pages = Math.max(1, (pageOf.at(-1) ?? 0) + 1);
  const page = Math.min(requestedPage, pages - 1);
  const shownIdx = stories.map((_, i) => i).filter((i) => pageOf[i] === page);
  const shown = shownIdx.map((i) => stories[i]);
  const summaries = await Promise.all(shown.map((s) => storySummary(snap.topic, s)));
  const unchecked = uncheckedLeads(snap);
  const uncheckedCount = stories.filter((s) => unchecked.has(s.lead.id)).length;

  const description = shown.length
    ? pageDescription(
        shown.map((s, k) => ({ s, n: shownIdx[k] + 1, summary: summaries[k], unchecked: unchecked.has(s.lead.id) })),
        Date.now(),
      )
    : [
        "_No stories yet._ A fresh ingest is queued: try **Refresh** in a minute,",
        "or a longer window: `/digest topic:" + snap.topic + " window:7d`.",
      ].join("\n");

  const articles = stories.reduce((n, s) => n + s.members.length, 0);
  const embed = new EmbedBuilder()
    .setTitle(opts.title ?? snap.title ?? `Digest: ${snap.topic}`)
    .setColor(0x5865f2)
    .setDescription(description)
    .setFooter({
      text: [
        `${stories.length} stories from ${articles} articles`,
        `window ${snap.window}`,
        isTopicType(snap.topicType) ? `type ${TOPIC_TYPE_LABELS[snap.topicType]}` : null,
        snap.sources.length ? `sources ${snap.sources.join(", ")}` : "all sources",
        `page ${page + 1}/${pages}`,
        fetchedLabel(snap),
        uncheckedCount ? `${uncheckedCount} not checked yet: Refresh shortly` : null,
      ]
        .filter(Boolean)
        .join(" • "),
    })
    // When the result set was taken: paging shows the same set; Refresh takes a new one.
    .setTimestamp(snap.createdAt);

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (opts.buttons !== false) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(digestCustomId("page", snap.id, Math.max(0, page - 1), page > 0 ? "" : ":p"))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("◀ Prev")
          .setDisabled(page === 0),
        new ButtonBuilder().setCustomId(digestCustomId("refresh", snap.id, page)).setStyle(ButtonStyle.Secondary).setLabel("Refresh"),
        new ButtonBuilder()
          .setCustomId(digestCustomId("page", snap.id, Math.min(pages - 1, page + 1), page < pages - 1 ? "" : ":n"))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("Next ▶")
          .setDisabled(page >= pages - 1),
      ),
    );
    // One 👍 and one 👎 per story shown, numbered like the stories (Discord: 5 buttons a row).
    for (const [vote, emoji] of [["up", "👍"], ["down", "👎"]] as const) {
      if (!shown.length) break;
      components.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          shownIdx.map((i) =>
            new ButtonBuilder()
              .setCustomId(voteCustomId(snap.id, i, vote))
              .setStyle(ButtonStyle.Secondary)
              .setEmoji(emoji)
              .setLabel(String(i + 1)),
          ),
        ),
      );
    }
  }
  return { embed, components, stories: stories.length, snapshot: snap.id };
}
