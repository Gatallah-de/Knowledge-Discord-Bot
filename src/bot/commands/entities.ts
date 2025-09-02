import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  AttachmentBuilder,
} from "discord.js";
import { pool } from "../../db/pg.js";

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

  const topic = i.options.getString("topic", true).trim().toLowerCase();
  const limit = i.options.getInteger("limit") ?? 5;

  const { rows } = await pool.query(
    `
    SELECT id, title, url, published_at, source, entities, topics
    FROM items
    WHERE $1 = ANY(topics) AND duplicate_of IS NULL
    ORDER BY published_at DESC NULLS LAST, id DESC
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
