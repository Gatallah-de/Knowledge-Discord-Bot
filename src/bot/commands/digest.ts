import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type AutocompleteInteraction,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";

import { publishIngest, ingestJobId, waitForIngest } from "../../queue/publish.js";
import { findTopItemsPaged } from "../../db/items.js";
import { digestEmbed } from "../ui/embeds.js";
import { sourcesConfig } from "../../config/index.js";
import { CFG } from "../../config.js";

type WindowOpt = "24h" | "7d" | "30d";
const PAGE_SIZE = 6;

// Pull allowed/defaults from central config
const ALLOWED_SOURCES = (sourcesConfig.enabled ?? []).map(s => s.toLowerCase());
const DEFAULT_SOURCES = (CFG.defaultSources ?? ["gnews"]).map(s => s.toLowerCase());
const DEFAULT_WINDOW = (CFG.defaultWindow as WindowOpt) ?? "24h";

/* ------------------ Helpers for tags & formatting ------------------ */
function tierTag(score: number | null | undefined) {
  const s = typeof score === "number" ? score : 0;
  if (s >= 0.7) return "[Hot]";
  if (s >= 0.5) return "[Trending]";
  if (s >= 0.3) return "[New]";
  return "";
}
function sourceTag(src?: string) {
  switch ((src ?? "").toLowerCase()) {
    case "github": return "GitHub";
    case "hn":
    case "hackernews": return "HN";
    case "reddit": return "Reddit";
    case "gnews": return "Google News";
    default: return "Web";
  }
}
function ageTag(iso?: string | null) {
  if (!iso) return "unknown";
  const ms = Date.now() - new Date(iso).getTime();
  const h = Math.max(0, Math.floor(ms / 3.6e6));
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
function engagementTag(source: string | undefined, engagement: any) {
  const src = (source ?? "").toLowerCase();
  if (src === "github" && engagement?.stars != null) return `${engagement.stars}★`;
  if (src === "hn" && engagement?.score != null) return `${engagement.score} pts`;
  if (src === "reddit" && engagement?.upvotes != null) return `${engagement.upvotes}↑`;
  return null;
}
function truncate(text: string | null | undefined, max = 120) {
  const t = (text ?? "").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/* ------------------- Shared renderer with paging ------------------- */
export async function renderDigestEmbed(
  topic: string,
  sources: string[],
  window: WindowOpt,
  limit = PAGE_SIZE,
  offset = 0,
) {
  const { items, total } = await findTopItemsPaged(topic, limit, offset, sources, window);

  const embed = digestEmbed(topic)
    .setColor(0x2b2d31)
    .setFooter({
      text: [
        `sources: ${sources.join(", ") || DEFAULT_SOURCES.join(", ")}`,
        `window: ${window}`,
        `page: ${Math.floor(offset / limit) + 1}/${Math.max(1, Math.ceil(total / limit))}`,
      ].join(" • "),
    });

  const desc =
    items.length > 0
      ? items
          .map((x: any, idx: number) => {
            const title = truncate(x.title ?? x.url);
            const meta = [
              tierTag(x.score),
              ageTag(x.published_at),
              engagementTag(x.source, x.engagement),
              sourceTag(x.source),
            ].filter(Boolean).join(" · ");
            return [`**${offset + idx + 1}.** [${title}](${x.url})`, `   · ${meta}`].join("\n");
          })
          .join("\n")
      : [
          "_No items found._ I queued a fresh ingest job.",
          "Try **Refresh** in a moment or broaden the query:",
          "• Increase window: `/digest topic:<t> window:7d`",
          `• Add sources: \`${DEFAULT_SOURCES.join(", ")}\``,
        ].join("\n");

  embed.setDescription(desc);
  return embed;
}

/* ---------------------- Button row builder ------------------------- */
function navRow(topic: string, sources: string[], window: WindowOpt, offset: number, total: number) {
  const enc = encodeURIComponent;

  if (total <= PAGE_SIZE) {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`digest:refresh:${enc(topic)}:${enc(sources.join(","))}:${window}`)
        .setStyle(ButtonStyle.Secondary)
        .setLabel("Refresh"),
    );
  }

  const prevOffset = Math.max(0, offset - PAGE_SIZE);
  const nextOffset = offset + PAGE_SIZE;

  const hasPrev = offset > 0;
  const hasNext = nextOffset < total;

  const prevIdOffset = hasPrev ? prevOffset : Math.max(0, offset - PAGE_SIZE);
  const nextIdOffset = hasNext ? nextOffset : offset + PAGE_SIZE;

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`digest:page:${enc(topic)}:${enc(sources.join(","))}:${window}:${prevIdOffset}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("◀ Prev")
      .setDisabled(!hasPrev),
    new ButtonBuilder()
      .setCustomId(`digest:refresh:${enc(topic)}:${enc(sources.join(","))}:${window}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Refresh"),
    new ButtonBuilder()
      .setCustomId(`digest:page:${enc(topic)}:${enc(sources.join(","))}:${window}:${nextIdOffset}`)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Next ▶")
      .setDisabled(!hasNext),
  );
}

/* ------------------- Command registration ------------------- */
export const data = new SlashCommandBuilder()
  .setName("digest")
  .setDescription("Fetch a cross-source digest for a topic")
  .addStringOption(o =>
    o.setName("topic").setDescription("e.g., react, kubernetes").setRequired(true),
  )
  .addStringOption(o =>
    o.setName("window")
      .setDescription("Time window")
      .addChoices(
        { name: "24h", value: "24h" },
        { name: "7d", value: "7d" },
        { name: "30d", value: "30d" },
      ),
  )
  .addStringOption(o =>
    o.setName("sources")
      .setDescription(`Comma list: ${ALLOWED_SOURCES.join(", ") || "hn, github, reddit, gnews"}`)
      .setAutocomplete(true),
  );

/* -------------------- Slash execute handler ------------------- */
export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim();
  if (!topic) {
    await i.reply({
      content: "Please provide a non-empty topic (e.g., `react`, `kubernetes`).",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const window = (i.options.getString("window") as WindowOpt) ?? DEFAULT_WINDOW;

  const rawSources =
    i.options.getString("sources") ??
    (DEFAULT_SOURCES.length > 0 ? DEFAULT_SOURCES.join(",") : "gnews");

  const sources = Array.from(
    new Set(
      rawSources
        .split(",")
        .map(s => s.trim().toLowerCase())
        .filter(s => s && (ALLOWED_SOURCES.length === 0 || ALLOWED_SOURCES.includes(s))),
    ),
  );

  // Fallback if config misconfigured
  if (sources.length === 0) {
    sources.push(ALLOWED_SOURCES[0] ?? "hn");
  }

  await i.deferReply();

  try {
    const jobId = ingestJobId({ topic, sources, window });
    await publishIngest({ topic, sources, window });
    await waitForIngest(jobId, 2500);

    const offset = 0;
    const { total } = await findTopItemsPaged(topic, PAGE_SIZE, offset, sources, window);
    const embed = await renderDigestEmbed(topic, sources, window, PAGE_SIZE, offset);
    const row = navRow(topic, sources, window, offset, total);
    await i.editReply({ embeds: [embed], components: [row] });
  } catch (err: any) {
    const msg = err?.message ?? String(err);
    await i.editReply({ content: `⚠️ Failed to prepare digest.\n\`\`\`${msg}\`\`\`` }).catch(() => {});
  }
}

/* ---------------- Autocomplete handler ---------------- */
export async function autocomplete(i: AutocompleteInteraction) {
  const focused = i.options.getFocused(true);
  if (focused.name !== "sources") {
    await i.respond([]);
    return;
  }
  const raw = String(focused.value ?? "");
  const parts = raw.split(",").map(s => s.trim()).filter(Boolean);
  const already = new Set(parts.slice(0, -1).map(s => s.toLowerCase()));
  const needle = (parts.at(-1) ?? "").toLowerCase();

  const pool = (ALLOWED_SOURCES.length ? ALLOWED_SOURCES : DEFAULT_SOURCES)
    .filter(s => !already.has(s) && s.startsWith(needle))
    .slice(0, 25);

  const prefix = parts.slice(0, -1).join(", ");
  const makeValue = (s: string) => (prefix ? `${prefix}, ${s}` : s);

  await i.respond(pool.map(s => ({ name: s, value: makeValue(s) })));
}
