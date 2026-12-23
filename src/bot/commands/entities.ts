import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  AttachmentBuilder,
} from "discord.js";
import { pool } from "../../db/pg.js";
import { normalizeTopic } from "../../core/topicMatch.js";

export const data = new SlashCommandBuilder()
  .setName("entities")
  .setDescription("Debug: show recent items + extracted entities for a topic")
  .addStringOption(o =>
    o.setName("topic").setDescription("Topic to inspect (e.g., javascript)").setRequired(true),
  )
  .addIntegerOption(o =>
    o.setName("limit").setDescription("Items to show (default 5)").setMinValue(1).setMaxValue(20),
  );

function chunkString(s: string, max = 1900): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
  return out;
}

export async function execute(i: ChatInputCommandInteraction) {
  await i.deferReply({ ephemeral: true });

  const topic = normalizeTopic(i.options.getString("topic", true));
  const limit = i.options.getInteger("limit") ?? 5;

  const { rows } = await pool.query(
    `
    SELECT i.id, i.title, i.url, i.published_at, i.source, i.entities,
           (SELECT array_agg(t.topic ORDER BY t.topic) FROM item_topics t WHERE t.item_id = i.id) AS topics
    FROM items i
    WHERE EXISTS (SELECT 1 FROM item_topics t WHERE t.item_id = i.id AND t.topic = $1)
      AND i.duplicate_of IS NULL
    ORDER BY i.published_at DESC NULLS LAST, i.id DESC
    LIMIT $2
    `,
    [topic, limit],
  );

  if (!rows.length) {
    await i.editReply(`No items found for **${topic}**.`);
    return;
  }

  const PREVIEW_MAX = 6;

  // Build human-readable preview with truncation + code fences
  const previewLines = rows.map((r, idx) => {
    const when = r.published_at ? new Date(r.published_at).toISOString() : "unknown";
    const entsCount = Array.isArray(r.entities) ? r.entities.length : 0;
    const ents = entsCount
      ? r.entities
          .slice(0, PREVIEW_MAX)
          .map((e: any) => (e?.type ? `${e.text} (${e.type})` : e?.text))
          .join(", ") + (entsCount > PREVIEW_MAX ? " …" : "")
      : "—";

    const topsCount = Array.isArray(r.topics) ? r.topics.length : 0;
    const tops = topsCount
      ? r.topics.slice(0, PREVIEW_MAX).join(", ") + (topsCount > PREVIEW_MAX ? " …" : "")
      : "—";

    const title = (r.title ?? r.url ?? String(r.id)).toString();

    const block = [
      `source: ${r.source}`,
      `published: ${when}`,
      `entities: ${ents}`,
      `topics: ${tops}`,
      `id: ${r.id}`,
    ].join("\n");

    return `**${idx + 1}. ${title}**\n\`\`\`\n${block}\n\`\`\``;
  });

  const preview = previewLines.join("\n\n");
  const parts = chunkString(preview, 1900);

  // Attach full raw rows for debugging
  const file = new AttachmentBuilder(Buffer.from(JSON.stringify(rows, null, 2), "utf8"), {
    name: `entities_${topic}_${Date.now()}.json`,
  });

  // Send first chunk with attachment
  await i.editReply({
    content: `Found **${rows.length}** item(s) for **${topic}**. Preview below; full data attached.`,
    files: [file],
  });

  // Then send the preview chunks
  if (parts.length) {
    // first chunk as follow-up (we already used editReply for the header)
    await i.followUp({ content: parts[0], ephemeral: true });
    for (let p = 1; p < parts.length; p++) {
      await i.followUp({ content: parts[p], ephemeral: true });
    }
  } else {
    await i.followUp({ content: "No preview to display.", ephemeral: true });
  }
}
