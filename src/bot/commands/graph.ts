// src/bot/commands/graph.ts: a topic's entities. By default a chart of the top 10 (with the
// change against the window before); format:network draws how they connect, colored by entity
// type and with named clusters; format:text lists the clusters and each link's strongest story.
import {
  EmbedBuilder,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { renderGraphPNG } from "../../graph/renderImage.js";
import { CATEGORY_COLORS, renderBarsPNG } from "../../graph/renderBars.js";
import type { GNode } from "../../core/graph.js";
import { CATEGORIES, CATEGORY_LABELS, categoryOf, topEntities, type StatsWindow } from "../../core/entityStats.js";
import { topicNetwork, type Network, type SmallLink } from "../../core/network.js";
import { sourceLabel } from "../../core/engagement.js";
import { truncate } from "../digestView.js";
import { checkRateLimit } from "../rateLimit.js";

export const data = new SlashCommandBuilder()
  .setName("graph")
  .setDescription("A topic's top entities as a chart, or how they connect")
  .addStringOption(o =>
    o.setName("topic").setDescription("Topic (e.g., react, kubernetes)").setRequired(true),
  )
  .addIntegerOption(o =>
    o.setName("max").setDescription("Max nodes in the network (default 50)").setMinValue(10).setMaxValue(200),
  )
  .addStringOption(o =>
    o
      .setName("format")
      .setDescription("chart: top 10 entities (default); network: how they connect; text: clusters and links")
      .addChoices({ name: "chart", value: "chart" }, { name: "network", value: "network" }, { name: "text", value: "text" }),
  )
  .addStringOption(o =>
    o
      .setName("window")
      .setDescription("24h | 7d (default) | 30d; the chart compares it with the window before")
      .addChoices(
        { name: "24h", value: "24h" },
        { name: "7d", value: "7d" },
        { name: "30d", value: "30d" },
      ),
  );

/** choose the right responder depending on whether we've already deferred/replied */
function responder(i: ChatInputCommandInteraction) {
  return i.deferred || i.replied ? i.editReply.bind(i) : i.reply.bind(i);
}

const safeName = (topic: string) => topic.replace(/[^\w-]+/g, "_");
const linkText = (s: string) => s.replace(/[[\]]/g, "");

/** The default view: the top 10 entities in the window, against the window before it. */
export async function chartReply(topic: string, window: StatsWindow) {
  const rows = await topEntities(topic, window, 10);
  if (!rows.length) return { content: `No entities yet for **${topic}** (${window}). Try \`/digest\` first or widen the window.` };
  const png = renderBarsPNG(rows, {
    title: `Top entities: ${topic} · ${window}`,
    subtitle: `Stories mentioning each entity in the last ${window}; ↑/↓ against the ${window} before`,
  });
  return {
    content: `Top ${rows.length} entities for **${topic}** (${window}), by stories mentioning them. \`format:network\` shows how they connect.`,
    files: [{ attachment: png, name: `top-${safeName(topic)}.png` }],
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The most-mentioned entities that aren't drawn, with their story counts, as one line. */
export function alsoMentionedLine(nodes: GNode[], limit = 10): string {
  if (!nodes.length) return "";
  const shown = nodes.slice(0, limit).map((n) => `${n.label} (${n.weight})`);
  const more = nodes.length - shown.length;
  return `Also mentioned: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The pairs too small to draw (one shared story), as one line. */
export function smallerLinksLine(links: SmallLink[], limit = 10): string {
  if (!links.length) return "";
  const shown = links.slice(0, limit).map((l) => `${l.a}–${l.b}`);
  const more = links.length - shown.length;
  return `Smaller links: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The network image, colored by entity type, with the cluster names on it. */
export async function networkReply(net: Network) {
  const head = net.nodes.length
    ? `Network for **${net.topic}** (${net.window}): ${net.nodes.length} entities in ${plural(net.clusters.length, "cluster")}, colored by type.`
    : `No cluster of **${net.topic}** (${net.window}) is large enough to draw yet.`;
  const clusters = net.clusters.length ? `Clusters: ${net.clusters.map((c) => `**${c.name}**`).join(" · ")}` : "";
  const lines = [head, clusters, smallerLinksLine(net.smallerLinks), alsoMentionedLine(net.alsoMentioned)];
  const content = truncate(lines.filter(Boolean).join("\n"), 2000);
  if (!net.nodes.length) return { content };
  const used = new Set(net.nodes.map((n) => categoryOf(n.type ?? "")));
  const png = await renderGraphPNG(
    net.nodes.map((n) => ({ ...n, color: CATEGORY_COLORS[categoryOf(n.type ?? "")] })),
    net.edges,
    {
      width: 1280,
      height: 720,
      padding: 48,
      nodeMinRadius: 3,
      nodeMaxRadius: 16,
      clusters: net.clusters,
      legend: CATEGORIES.filter((c) => used.has(c)).map((c) => ({ label: CATEGORY_LABELS[c], color: CATEGORY_COLORS[c] })),
    },
  );
  return { content, files: [{ attachment: png, name: `graph-${safeName(net.topic)}.png` }] };
}

/** The text form: the named clusters, then the links by strength, each with its strongest story. */
export function graphText(net: Network): EmbedBuilder {
  const label = new Map(net.nodes.map((n) => [n.id, linkText(n.label)]));
  const parts: string[] = [];
  if (net.clusters.length) {
    parts.push(
      "**Clusters**\n" +
        net.clusters.map((c) => `• **${linkText(c.name)}**: ${truncate(c.members.map((m) => label.get(m)).filter(Boolean).join(", "), 200)}`).join("\n"),
    );
  }
  let links = "**Strongest links**";
  let shown = 0;
  for (const l of net.links) {
    const pair = `${label.get(l.src)} ↔ ${label.get(l.dst)} (${plural(l.weight, "story", "stories")})`;
    const story = l.story ? `: [${linkText(truncate(l.story.title ?? l.story.url, 80))}](${l.story.url}) (${sourceLabel(l.story.source)})` : "";
    const line = `\n${shown + 1}. ${pair}${story}`;
    if (parts.join("\n\n").length + links.length + line.length > 3700) break;
    links += line;
    shown++;
  }
  if (shown) parts.push(links + (shown < net.links.length ? `\n_and ${net.links.length - shown} more_` : ""));
  for (const line of [smallerLinksLine(net.smallerLinks), alsoMentionedLine(net.alsoMentioned)]) {
    if (line && parts.join("\n\n").length + line.length < 4000) parts.push(line);
  }
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`Network of ${net.topic} · ${net.window}`)
    .setDescription(parts.join("\n\n") || "_No two entities appear together yet._")
    .setFooter({ text: `${net.nodes.length} linked entities · /graph topic:${net.topic} format:network draws it` });
}

export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim();
  const max = i.options.getInteger("max") ?? 50;
  const format = (i.options.getString("format") ?? "chart") as "chart" | "network" | "text";
  const window = (i.options.getString("window") as StatsWindow | null) ?? "7d";
  if (!(await checkRateLimit(i, "graph"))) return;

  // Defer at once: naming clusters or drawing can take a few seconds.
  if (!i.deferred && !i.replied) {
    try { await i.deferReply(); } catch { return; }
  }
  const reply = responder(i);

  if (format === "chart") {
    try {
      await reply(await chartReply(topic, window));
    } catch (err: any) {
      await reply(`⚠️ Failed to render the chart.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
    }
    return;
  }

  try {
    const net = await topicNetwork(topic, window, { maxNodes: max });
    if (!net.nodes.length && !net.alsoMentioned.length && !net.smallerLinks.length) {
      await reply(`No graph data yet for **${topic}** (${window}). Try \`/digest\` first or widen the window.`);
      return;
    }
    await reply(format === "network" ? await networkReply(net) : { embeds: [graphText(net)] });
  } catch (err: any) {
    await reply(`⚠️ Failed to build the network.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
  }
}
