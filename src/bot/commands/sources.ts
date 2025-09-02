// src/bot/commands/sources.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { sourcesConfig } from "../../config/index.js";
import { SOURCES } from "../../sources/index.js";

export const data = new SlashCommandBuilder()
  .setName("sources")
  .setDescription("List available and enabled sources");

function formatLine(key: string) {
  const a = SOURCES.get(key);
  if (!a) return `• \`${key}\``;
  const rl = a.rateLimit?.maxPerMin ? ` (≤${a.rateLimit.maxPerMin}/min)` : "";
  return `• \`${a.key}\` — **${a.displayName}**${rl}`;
}

export async function execute(i: ChatInputCommandInteraction) {
  const enabled = (sourcesConfig.enabled ?? []).map(s => s.toLowerCase());
  const allKeys = [...SOURCES.keys()];

  if (allKeys.length === 0) {
    await i.reply({
      content: "No sources are registered.",
      ephemeral: true,
    });
    return;
  }

  const enabledLines =
    enabled.length > 0
      ? enabled.filter(k => SOURCES.has(k)).map(formatLine).join("\n")
      : "_none enabled in config_";

  const availableLines = allKeys.map(formatLine).join("\n");

  await i.reply({
    content: [
      "**Enabled**",
      enabledLines,
      "",
      "**Available**",
      availableLines,
      "",
      "Tip: set enabled sources in `config/sources.yml` (e.g. `enabled: [gnews, hn, reddit, github]`).",
    ].join("\n"),
  });
}
