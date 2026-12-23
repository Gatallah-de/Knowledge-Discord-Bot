// src/bot/commands/schedule.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  MessageFlags,
} from "discord.js";
import { scheduleDigest, toCronPattern } from "../../queue/schedule.js";
import type { WindowOpt } from "../../config/env.js";
import { requireAdmin } from "../guards/admin.js";

export const data = new SlashCommandBuilder()
  .setName("schedule")
  .setDescription("Schedule a digest to post via webhook (admin only)")
  .addStringOption(o =>
    o.setName("topic").setDescription("Topic").setRequired(true),
  )
  .addStringOption(o =>
    o
      .setName("sources")
      .setDescription("Comma list, e.g. hn, gnews, lobsters, devto, github, rss")
      .setRequired(true),
  )
  .addStringOption(o =>
    o
      .setName("window")
      .setDescription("24h | 7d | 30d")
      .addChoices(
        { name: "24h", value: "24h" },
        { name: "7d", value: "7d" },
        { name: "30d", value: "30d" },
      )
      .setRequired(true),
  )
  .addStringOption(o =>
    o
      .setName("when")
      .setDescription("daily-9:00 or weekly-mon-9:00 (server time)")
      .setRequired(true),
  );

export async function execute(i: ChatInputCommandInteraction) {
  // 🔒 Require admin
  if (!(await requireAdmin(i))) return;

  const topic = i.options.getString("topic", true).trim();
  const sources = i
    .options
    .getString("sources", true)
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  const window = i.options.getString("window", true) as WindowOpt;
  const when = i.options.getString("when", true);

  const pattern = toCronPattern(when);

  await scheduleDigest({ topic, sources, window, pattern });

  await i.reply({
    content: `✅ Scheduled digest for **${topic}** (${window}) on \`${pattern}\`.`,
    flags: MessageFlags.Ephemeral,
  });
}
