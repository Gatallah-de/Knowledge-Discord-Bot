// src/bot/commands/digest.ts: /digest, the topic's top stories with summaries.
import {
  SlashCommandBuilder,
  InteractionContextType,
  MessageFlags,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { publishIngest, waitForIngest } from "../../queue/publish.js";
import { waitForJudgement } from "../../db/items.js";
import { sourcesConfig } from "../../config/index.js";
import { env, type WindowOpt } from "../../config/env.js";
import { buildDigest, buildDigestPage, parseDigestCustomId, type DigestMessage, type DigestState } from "../digestView.js";
import { getSnapshot } from "../../core/digestSnapshot.js";
import { isFresh, lastFetch } from "../../core/topicFetches.js";
import { normalizeTopic } from "../../core/topicMatch.js";
import {
  TOPIC_TYPE_LABELS,
  TOPIC_TYPES,
  isTopicType,
  resolveTopic,
  setTopicType,
  sourcesForTopic,
  sourcesForType,
} from "../../core/topicType.js";
import { rejudgeTopic } from "../../embed/relevance.js";
import { checkRateLimit } from "../rateLimit.js";
import { log } from "../../util/logger.js";

/** How long /digest and Refresh wait for new items' relevance judgement (Discord allows 15 minutes). */
const JUDGEMENT_WAIT_MS = 12_000;

const ALLOWED_SOURCES = (sourcesConfig.enabled ?? []).map((s) => s.toLowerCase());

/** The type option's choices, shared with /follow. */
export const TYPE_CHOICES = TOPIC_TYPES.map((t) => ({ name: TOPIC_TYPE_LABELS[t], value: t }));

export const data = new SlashCommandBuilder()
  .setName("digest")
  .setDescription("Top stories for a topic, grouped across sources and summarized")
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) => o.setName("topic").setDescription("e.g. react, kubernetes").setRequired(true).setMaxLength(40))
  .addStringOption((o) =>
    o
      .setName("window")
      .setDescription("Time window (default from config)")
      .addChoices({ name: "24h", value: "24h" }, { name: "7d", value: "7d" }, { name: "30d", value: "30d" }),
  )
  .addStringOption((o) =>
    o
      .setName("sources")
      .setDescription(`Comma list: ${ALLOWED_SOURCES.join(", ")} (default: the topic type's sources)`)
      .setMaxLength(60)
      .setAutocomplete(true),
  )
  .addStringOption((o) =>
    o
      .setName("type")
      .setDescription("Correct the topic's type (picks sources and relevance; default: classified automatically)")
      .addChoices(...TYPE_CHOICES),
  );

/** The user's comma list, restricted to enabled sources; empty when none is valid (→ the type's sources). */
export function parseSources(raw: string | null): string[] {
  const list = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s && (ALLOWED_SOURCES.length === 0 || ALLOWED_SOURCES.includes(s)));
  return [...new Set(list)];
}

/** The type option: a correction is stored, and the topic's items are judged again under it. */
export async function applyTypeOption(topic: string, type: string | null): Promise<void> {
  if (!isTopicType(type)) return;
  if (await setTopicType(topic, type)) await rejudgeTopic(topic);
}

export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim();
  if (!topic) {
    await i.reply({ content: "Give a topic, for example `react` or `kubernetes`.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (!(await checkRateLimit(i, "digest"))) return;
  const window = (i.options.getString("window") as WindowOpt | null) ?? env.DEFAULT_WINDOW;
  const chosen = parseSources(i.options.getString("sources"));
  // Only an explicit choice filters the digest; by default every source is shown.
  const st: DigestState = { topic, sources: chosen, window, page: 0 };

  await i.deferReply();
  try {
    await applyTypeOption(topic, i.options.getString("type"));
    const info = await resolveTopic(topic); // classified by Claude on first use
    const sources = chosen.length ? chosen : sourcesForType(info.type);
    if (!chosen.length && isFresh(await lastFetch(normalizeTopic(topic), window))) {
      // Fetched recently (followed topics every PREFETCH_EVERY_HOURS), so its items are stored
      // and analyzed: answer now, and fetch anything newer in the background for Refresh.
      await publishIngest({ topic, sources, window });
    } else {
      const jobId = await publishIngest({ topic, sources, window });
      await waitForIngest(jobId, 2500);
      // Let Claude judge new items before the result set is taken; what isn't judged by then is
      // shown, marked "not checked yet", rather than silently dropped from a later page.
      await waitForJudgement(topic, st.sources.length ? st.sources : undefined, window, JUDGEMENT_WAIT_MS);
    }
    const d = await buildDigest(st);
    await i.editReply({ embeds: [d.embed], components: d.components });
  } catch (err) {
    log.error({ err, topic }, "digest:error");
    await i.editReply({ content: "⚠️ Couldn't build the digest. Try again in a minute." }).catch(() => {});
  }
}

/** Prev / Next page within the digest's snapshot; Refresh takes a new one. */
export async function handleButton(i: ButtonInteraction): Promise<void> {
  const btn = parseDigestCustomId(i.customId);
  if (!btn) return;
  await i.deferUpdate();
  try {
    let d: DigestMessage | null;
    if ("legacy" in btn) {
      d = await buildDigest(btn.legacy); // a message from before snapshots: take one now
    } else if (btn.kind === "refresh") {
      const snap = await getSnapshot(btn.snapshot);
      if (!snap) d = null;
      else {
        const sources = snap.sources.length ? snap.sources : await sourcesForTopic(snap.topic);
        await waitForIngest(await publishIngest({ topic: snap.topic, sources, window: snap.window }), 2500);
        await waitForJudgement(snap.topic, snap.sources.length ? snap.sources : undefined, snap.window, JUDGEMENT_WAIT_MS);
        d = await buildDigest({ topic: snap.topic, sources: snap.sources, window: snap.window, page: btn.page }, { title: snap.title ?? undefined });
      }
    } else {
      d = await buildDigestPage(btn.snapshot, btn.page);
    }
    if (!d) {
      await i.followUp({ content: "This digest has expired. Run `/digest` again for a fresh one.", flags: MessageFlags.Ephemeral });
      return;
    }
    await i.editReply({ embeds: [d.embed], components: d.components });
  } catch (err) {
    log.error({ err, customId: i.customId }, "digest:button_error");
    await i.followUp({ content: "⚠️ Couldn't update the digest.", flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}

export async function autocomplete(i: AutocompleteInteraction) {
  const focused = i.options.getFocused(true);
  if (focused.name !== "sources") {
    await i.respond([]);
    return;
  }
  const parts = String(focused.value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const already = new Set(parts.slice(0, -1).map((s) => s.toLowerCase()));
  const needle = (parts.at(-1) ?? "").toLowerCase();
  const prefix = parts.slice(0, -1).join(", ");
  const options = ALLOWED_SOURCES
    .filter((s) => !already.has(s) && s.startsWith(needle))
    .slice(0, 25);
  await i.respond(options.map((s) => ({ name: s, value: prefix ? `${prefix}, ${s}` : s })));
}
