// src/bot/commands/sources.ts
import { SlashCommandBuilder, MessageFlags, type ChatInputCommandInteraction } from "discord.js";
import { sourcesConfig } from "../../config/index.js";
import { SOURCES } from "../../sources/index.js";
import { TOPIC_TYPE_LABELS, TOPIC_TYPES, sourcesForType } from "../../core/topicType.js";

export const data = new SlashCommandBuilder().setName("sources").setDescription("List available and enabled sources");

export async function execute(i: ChatInputCommandInteraction) {
  const enabled = new Set<string>(sourcesConfig.enabled);
  const lines = [...SOURCES.values()].map(
    (a) => `${enabled.has(a.key) ? "✅" : "▫️"} \`${a.key}\`: **${a.displayName}**`,
  );
  const feeds = TOPIC_TYPES.map((t) => [t, sourcesConfig.rss.feeds.filter((f) => f.types.includes(t))] as const)
    .filter(([, list]) => list.length)
    .map(([t, list]) => `• **${TOPIC_TYPE_LABELS[t]}**: ${list.map((f) => (f.lang !== "en" ? `${f.name} (${f.lang})` : f.name)).join(", ")}`)
    .join("\n");
  const types = TOPIC_TYPES.map((t) => `• **${TOPIC_TYPE_LABELS[t]}**: ${sourcesForType(t).join(", ")}`).join("\n");

  await i.reply({
    content: [
      "**Sources** (✅ enabled)",
      ...lines,
      "",
      "**Queried per topic type** (each topic is classified once; `type:` on /digest and /follow corrects it)",
      types,
      "",
      `**RSS feeds** (${sourcesConfig.rss.feeds.length})`,
      feeds || "_none configured_",
      "",
      "Configured in `src/config/sources.yml`.",
    ].join("\n"),
    flags: MessageFlags.Ephemeral,
  });
}
