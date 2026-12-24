// src/bot/commands/graph.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { renderGraphPNG } from "../../graph/renderImage.js";
import { fetchTopicSubgraph, type GNode, type Subgraph } from "../../core/graph.js";
import type { WindowOpt } from "../../config/env.js";
import { checkRateLimit } from "../rateLimit.js";

export const data = new SlashCommandBuilder()
  .setName("graph")
  .setDescription("Show the co-occurrence graph for a topic")
  .addStringOption(o =>
    o.setName("topic").setDescription("Topic (e.g., react, kubernetes)").setRequired(true),
  )
  .addIntegerOption(o =>
    o.setName("max").setDescription("Max nodes (default 50)").setMinValue(10).setMaxValue(200),
  )
  .addStringOption(o =>
    o
      .setName("format")
      .setDescription("Output format")
      .addChoices({ name: "text", value: "text" }, { name: "image", value: "image" }),
  )
  .addStringOption(o =>
    o
      .setName("window")
      .setDescription("24h | 7d | 30d (filters edges by last_seen)")
      .addChoices(
        { name: "24h", value: "24h" },
        { name: "7d", value: "7d" },
        { name: "30d", value: "30d" },
      ),
  );

const WINDOW_HOURS: Record<WindowOpt, number> = { "24h": 24, "7d": 7 * 24, "30d": 30 * 24 };

/** choose the right responder depending on whether we've already deferred/replied */
function responder(i: ChatInputCommandInteraction) {
  return i.deferred || i.replied ? i.editReply.bind(i) : i.reply.bind(i);
}

export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim();
  const max = i.options.getInteger("max") ?? 50;
  const format = (i.options.getString("format") ?? "text") as "text" | "image";
  const window = (i.options.getString("window") as WindowOpt | null) ?? "24h";
  if (!(await checkRateLimit(i, "graph"))) return;

  // Defer ASAP for heavier image path to avoid "Unknown interaction"
  if (format === "image" && !i.deferred && !i.replied) {
    try { await i.deferReply(); } catch { return; }
  }

  const reply = responder(i);

  let graph: Subgraph;
  try {
    graph = await fetchTopicSubgraph(topic, { maxNodes: max, sinceHours: WINDOW_HOURS[window] });
  } catch (err: any) {
    await reply(`⚠️ Failed to fetch graph data.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
    return;
  }
  if (!graph.nodes.length && !graph.alsoMentioned.length) {
    await reply(`No graph data yet for **${topic}** (${window}). Try \`/digest\` first or widen the window.`);
    return;
  }

  if (format === "image") {
    try {
      const head = graph.nodes.length
        ? `Co-occurrence graph for **${topic}** (${window}): ${graph.nodes.length} entities, ${graph.edges.length} links`
        : `No two entities of **${topic}** (${window}) appear together yet, so there is nothing to draw.`;
      const content = [head, alsoMentionedLine(graph.alsoMentioned)].filter(Boolean).join("\n");
      if (!graph.nodes.length) {
        await reply(content);
        return;
      }
      const png = await renderGraphPNG(graph.nodes, graph.edges, { width: 1280, height: 720, padding: 48, nodeMinRadius: 3, nodeMaxRadius: 16 });
      await reply({ content, files: [{ attachment: png, name: `graph-${topic}.png` }] });
    } catch (err: any) {
      await reply(`⚠️ Failed to render graph image.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
    }
    return;
  }

  await reply(graphText(topic, window, graph));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The entities that are mentioned but never alongside another drawn one, as one line. */
export function alsoMentionedLine(nodes: GNode[], limit = 25): string {
  if (!nodes.length) return "";
  const shown = nodes.slice(0, limit).map((n) => n.label);
  const more = nodes.length - shown.length;
  return `Also mentioned: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The text form: entities by how many stories mention them, with their links, then the rest. */
export function graphText(topic: string, window: string, g: Subgraph): string {
  const links = new Map<string, number>();
  for (const e of g.edges) for (const id of [e.src, e.dst]) links.set(id, (links.get(id) ?? 0) + 1);
  const lines = g.nodes
    .slice(0, 15)
    .map((n, idx) => `**${idx + 1}.** ${n.label}: ${plural(n.weight, "story", "stories")}, linked to ${plural(links.get(n.id) ?? 0, "entity", "entities")}`);
  return [
    `**Graph (text) for \`${topic}\`**, window ${window}`,
    lines.join("\n") || "_no two entities appear together yet_",
    alsoMentionedLine(g.alsoMentioned),
    `\nTry \`/graph topic:${topic} format:image\` for a PNG render.`,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
}
