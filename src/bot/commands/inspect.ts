// src/bot/commands/inspect.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
} from "discord.js";
import { pool } from "../../db/pg.js";

export const data = new SlashCommandBuilder()
  .setName("inspect")
  .setDescription("Inspect a stored item by ID")
  .addStringOption(o =>
    o
      .setName("id")
      .setDescription("Item ID (sha256)")
      .setRequired(true),
  );

export async function execute(i: ChatInputCommandInteraction) {
  const id = i.options.getString("id", true).trim();

  const { rows } = await pool.query(
    `SELECT i.*, (SELECT array_agg(t.topic ORDER BY t.topic) FROM item_topics t WHERE t.item_id = i.id) AS topics
     FROM items i WHERE i.id = $1`,
    [id],
  );
  if (!rows.length) {
    await i.reply({
      content: `Item \`${id}\` not found.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const x = rows[0];

  // Pretty-print JSON fields with truncation
  function fmtJson(obj: any, max = 500): string {
    const s = JSON.stringify(obj ?? {}, null, 2);
    return s.length > max ? s.slice(0, max) + "…" : s;
  }

  const embed = new EmbedBuilder()
    .setTitle(x.title || x.url || "Untitled")
    .setURL(x.url ?? null)
    .setColor(0x2b2d31)
    .addFields(
      { name: "Source", value: String(x.source), inline: true },
      {
        name: "Published",
        value: x.published_at ? new Date(x.published_at).toISOString() : "unknown",
        inline: true,
      },
      { name: "Score", value: String(x.score ?? "null"), inline: true },
      { name: "Canonical URL", value: String(x.canonical_url ?? "—") },
      { name: "Canonical Hash", value: String(x.canonical_hash ?? "—") },
      { name: "Duplicate Of", value: String(x.duplicate_of ?? "—") },
      { name: "Topics", value: (x.topics || []).join(", ") || "—" },
    );

  // Show entities + scoring details in extra fields (compact/truncated)
  if (x.entities?.length) {
    embed.addFields({
      name: "Entities",
      value: (x.entities as any[])
        .map((e) => e.text ?? "")
        .slice(0, 10)
        .join(", ") || "—",
    });
  }
  if (x.score_details) {
    embed.addFields({
      name: "Score Details",
      value: fmtJson(x.score_details, 400),
    });
  }

  await i.reply({ embeds: [embed] });
}
