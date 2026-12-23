// src/bot/commands/graph.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { renderGraphPNG } from "../../graph/renderImage.js";
import { fetchTopicSubgraph } from "../../core/graph.js";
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

  if (format === "image") {
    try {
      const { nodes, edges } = await fetchTopicSubgraph(topic, { maxNodes: max, sinceHours: WINDOW_HOURS[window] });
      if (!nodes.length) {
        await reply(`No graph data yet for **${topic}** (${window}). Try \`/digest\` first or widen the window.`);
        return;
      }

      const png = await renderGraphPNG(nodes, edges, {
        width: 1280,
        height: 720,
        padding: 48,
        nodeMinRadius: 3,
        nodeMaxRadius: 16,
        labelTopK: Math.min(24, Math.max(10, Math.floor(max / 2))),
      });

      await reply({
        content: `Co-occurrence graph for **${topic}** (${window}) — nodes: ${nodes.length}, edges: ${edges.length}`,
        files: [{ attachment: png, name: `graph-${topic}.png` }],
      });
    } catch (err: any) {
      await reply(`⚠️ Failed to render graph image.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
    }
    return;
  }

  // TEXT fallback (simple summary)
  try {
    const { nodes } = await fetchTopicSubgraph(topic, { maxNodes: max, sinceHours: WINDOW_HOURS[window] });
    if (!nodes.length) {
      await reply(`No graph data yet for **${topic}** (${window}).`);
      return;
    }

    nodes.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
    const top = nodes.slice(0, Math.min(15, nodes.length));
    const lines = top.map((n, idx) => `**${idx + 1}.** ${n.label} — deg ${n.weight ?? 0}`);

    await reply([
      `**Graph (text) for \`${topic}\`** — window ${window}`,
      lines.join("\n") || "_no neighbors_",
      `\nTry \`/graph topic:${topic} format:image\` for a PNG render.`,
    ].join("\n"));
  } catch (err: any) {
    await reply(`⚠️ Failed to fetch graph data.\n\`\`\`${err?.message ?? String(err)}\`\`\``).catch(() => {});
  }
}
