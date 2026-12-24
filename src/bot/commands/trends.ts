// src/bot/commands/trends.ts: /trends, the entities whose mentions rose most against the
// window before, each with a per-day sparkline and one example story.
import { EmbedBuilder, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { sourceLabel } from "../../core/engagement.js";
import { CATEGORY_LABELS, changeLabel, type StatsWindow } from "../../core/entityStats.js";
import { risingEntities, sparkline, type Trend } from "../../core/trends.js";
import { truncate } from "../digestView.js";
import { checkRateLimit } from "../rateLimit.js";

export const data = new SlashCommandBuilder()
  .setName("trends")
  .setDescription("Entities a topic's stories mention more than in the window before")
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) => o.setName("topic").setDescription("Topic (e.g., react, germany)").setRequired(true).setMaxLength(40))
  .addStringOption((o) =>
    o
      .setName("window")
      .setDescription("7d (default) or 30d, against the window of the same length before")
      .addChoices({ name: "7d", value: "7d" }, { name: "30d", value: "30d" }),
  );

const linkText = (s: string) => s.replace(/[[\]]/g, "");

/** One trend: rank, name, change, per-day sparkline, then its example story. */
export function trendLines(t: Trend, n: number): string {
  const e = t.entity;
  const head = `**${n}. ${linkText(e.label)}** ${changeLabel(e)} (${e.previous} → ${e.current}) · ${CATEGORY_LABELS[e.category]}`;
  const spark = `\`${sparkline(t.perDay)}\``;
  const story = t.story ? `> [${linkText(truncate(t.story.title ?? t.story.url, 90))}](${t.story.url}) (${sourceLabel(t.story.source)})` : null;
  return [`${head}\n${spark}`, story].filter(Boolean).join("\n");
}

export function renderTrends(topic: string, window: StatsWindow, trends: Trend[]): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(`Rising in ${topic} · ${window}`);
  if (!trends.length) {
    return embed.setDescription(`Nothing rose for **${topic}** against the ${window} before. Try a longer window, or \`/graph\` for the top entities.`);
  }
  // Add trends while they fit Discord's 4096-character limit.
  let description = "";
  for (const [k, t] of trends.entries()) {
    const block = (description ? "\n\n" : "") + trendLines(t, k + 1);
    if (description.length + block.length > 4000) break;
    description += block;
  }
  return embed
    .setDescription(description)
    .setFooter({ text: `Stories mentioning each entity, last ${window} against the ${window} before · one bar per day, oldest first` });
}

export async function execute(i: ChatInputCommandInteraction) {
  const topic = i.options.getString("topic", true).trim().toLowerCase();
  const window = (i.options.getString("window") as StatsWindow | null) ?? "7d";
  if (!(await checkRateLimit(i, "trends"))) return;
  await i.deferReply();
  try {
    await i.editReply({ embeds: [renderTrends(topic, window, await risingEntities(topic, window))] });
  } catch (err) {
    await i.editReply(`⚠️ Couldn't compute trends: ${(err as Error).message}`).catch(() => {});
  }
}
