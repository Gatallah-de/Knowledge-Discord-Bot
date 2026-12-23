// src/bot/commands/graph.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { pool } from "../../db/pg.js";
import { renderGraphPNG, type GNode, type GEdge } from "../../graph/renderImage.js";

type WindowOpt = "24h" | "7d" | "30d";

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

function windowToInterval(w: WindowOpt | undefined) {
  if (w === "7d") return "7 days";
  if (w === "30d") return "30 days";
  return "24 hours";
}

/** choose the right responder depending on whether we've already deferred/replied */
function responder(i: ChatInputCommandInteraction) {
  return i.deferred || i.replied ? i.editReply.bind(i) : i.reply.bind(i);
}

/**
 * Fetch a topic-centric subgraph using BOTH:
 *  - CO_OCCURS* (entity↔entity)
 *  - MENTIONS   (topic→entity)
 * Relation match is tolerant: UPPER(relation) LIKE 'CO_OCCURS%' OR = 'MENTIONS'.
 */
async function fetchTopicSubgraph(topic: string, maxNodes = 50, window?: WindowOpt) {
  const topicLc = topic.toLowerCase();
  const interval = windowToInterval(window);
  const cappedMax = Math.max(10, Math.min(200, maxNodes));

  // 1) Seed nodes that appear in recent CO_OCCURS*/MENTIONS edges and whose label matches the topic text
  const { rows: seedRows } = await pool.query<{
    id: string; label: string; deg: number;
  }>(
    `
    WITH recent_edges AS (
      SELECT *
      FROM edges
      WHERE (UPPER(relation) LIKE 'CO_OCCURS%' OR relation = 'MENTIONS')
        AND last_seen >= now() - INTERVAL '${interval}'
        AND src <> dst
    ),
    degs AS (
      SELECT n.id, n.label, COUNT(*) AS deg
      FROM nodes n
      JOIN recent_edges e ON (e.src = n.id OR e.dst = n.id)
      WHERE lower(n.label) = $1 OR n.label ILIKE '%' || $1 || '%'
      GROUP BY n.id, n.label
      ORDER BY COUNT(*) DESC, n.label ASC
      LIMIT $2
    )
    SELECT * FROM degs
    `,
    [topicLc, cappedMax],
  );

  if (seedRows.length === 0) return { nodes: [] as GNode[], edges: [] as GEdge[] };

  const seedIds = seedRows.map(r => r.id);

  // 2) Pull edges among the seed set within the window (include MENTIONS so the topic connects)
  const { rows: edgeRows } = await pool.query<{
    src: string; dst: string; weight: number;
  }>(
    `
    SELECT e.src, e.dst, COALESCE(e.weight, 1) AS weight
    FROM edges e
    WHERE (UPPER(e.relation) LIKE 'CO_OCCURS%' OR e.relation = 'MENTIONS')
      AND e.src = ANY($1)
      AND e.dst = ANY($1)
      AND e.src <> e.dst
      AND e.last_seen >= now() - INTERVAL '${interval}'
    `,
    [seedIds],
  );

  // 3) Compute degrees from the selected edges (fallback to seed deg)
  const degree = new Map<string, number>();
  for (const e of edgeRows) {
    degree.set(e.src, (degree.get(e.src) ?? 0) + 1);
    degree.set(e.dst, (degree.get(e.dst) ?? 0) + 1);
  }

  const nodes: GNode[] = seedRows.map((r) => ({
    id: r.id,
    label: r.label,
    weight: degree.get(r.id) ?? (Number(r.deg) || 1),
  }));

  const edges: GEdge[] = edgeRows.map((e) => ({
    src: e.src,
    dst: e.dst,
    weight: e.weight,
  }));

  return { nodes, edges };
}

export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim();
  const max = i.options.getInteger("max") ?? 50;
  const format = (i.options.getString("format") ?? "text") as "text" | "image";
  const window = (i.options.getString("window") as WindowOpt | null) ?? "24h";

  // Defer ASAP for heavier image path to avoid "Unknown interaction"
  if (format === "image" && !i.deferred && !i.replied) {
    try { await i.deferReply(); } catch { return; }
  }

  const reply = responder(i);

  if (format === "image") {
    try {
      const { nodes, edges } = await fetchTopicSubgraph(topic, max, window);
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
    const { nodes } = await fetchTopicSubgraph(topic, max, window);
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
