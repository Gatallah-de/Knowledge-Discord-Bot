// src/bot/commands/sources.ts
import { SlashCommandBuilder, MessageFlags, type ChatInputCommandInteraction } from "discord.js";
import { sourcesConfig } from "../../config/index.js";
import { SOURCES } from "../../sources/index.js";

export const data = new SlashCommandBuilder().setName("sources").setDescription("List available and enabled sources");

export async function execute(i: ChatInputCommandInteraction) {
  const enabled = new Set<string>(sourcesConfig.enabled);
  const lines = [...SOURCES.values()].map(
    (a) => `${enabled.has(a.key) ? "✅" : "▫️"} \`${a.key}\`: **${a.displayName}**`,
  );
  const feeds = sourcesConfig.rss.feeds.map((f) => `• ${f.name}`).join("\n");

  await i.reply({
    content: [
      "**Sources** (✅ enabled)",
      ...lines,
      "",
      `**RSS feeds** (${sourcesConfig.rss.feeds.length})`,
      feeds || "_none configured_",
      "",
      "Configured in `src/config/sources.yml`.",
    ].join("\n"),
    flags: MessageFlags.Ephemeral,
  });
}
