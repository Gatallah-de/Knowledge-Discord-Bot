// src/bot/commands/entity.ts: /entity, a card about one entity in a topic's stories: Claude's
// summary of what they say about it, related entities and the latest 3 stories.
import {
  EmbedBuilder,
  InteractionContextType,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from "discord.js";
import { sourceLabel } from "../../core/engagement.js";
import { CATEGORY_LABELS, type StatsWindow } from "../../core/entityStats.js";
import { entityCard, suggestEntities, type EntityCardData } from "../../core/entityCard.js";
import { CATEGORY_COLORS } from "../../graph/renderBars.js";
import { ageLabel, truncate } from "../digestView.js";
import { checkRateLimit } from "../rateLimit.js";

export const data = new SlashCommandBuilder()
  .setName("entity")
  .setDescription("What a topic's stories say about one person, organization, place or product")
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) => o.setName("name").setDescription("The entity (suggested from the stored stories)").setRequired(true).setAutocomplete(true).setMaxLength(100))
  .addStringOption((o) => o.setName("topic").setDescription("Topic (e.g., germany, react)").setRequired(true).setMaxLength(40))
  .addStringOption((o) =>
    o
      .setName("window")
      .setDescription("24h | 7d (default) | 30d")
      .addChoices({ name: "24h", value: "24h" }, { name: "7d", value: "7d" }, { name: "30d", value: "30d" }),
  );

const linkText = (s: string) => s.replace(/[[\]]/g, "");

const SKIPPED: Record<string, string> = {
  no_key: "No summary: a Claude API key isn't configured.",
  budget: "No summary: this month's Claude budget is used up.",
  bad_output: "No summary: Claude's answer couldn't be read.",
  no_stories: "No summary.",
};

export function renderCard(c: EntityCardData, now = Date.now()): EmbedBuilder {
  const summary = c.summary.status === "skipped" ? `_${SKIPPED[c.summary.reason]}_` : c.summary.summary;
  const stories = c.latest.map((s) => {
    const meta = [sourceLabel(s.source), ageLabel(s.publishedAt, now)].filter(Boolean).join(" · ");
    return `• [${linkText(truncate(s.title ?? s.url, 100))}](${s.url}) (${meta})`;
  });
  // Stories while they fit Discord's limit (Google News links can be long).
  let description = `${summary}\n\n**Latest stories**`;
  for (const line of stories) if (description.length + line.length + 1 <= 4000) description += `\n${line}`;
  const embed = new EmbedBuilder()
    .setColor(parseInt(CATEGORY_COLORS[c.category].slice(1), 16))
    .setTitle(truncate(c.label, 250))
    .setAuthor({ name: `${CATEGORY_LABELS[c.category]} · ${c.topic} · ${c.window}` })
    .setDescription(description)
    .setFooter({
      text: `${c.storyCount} ${c.storyCount === 1 ? "story mentions" : "stories mention"} it in ${c.topic} over ${c.window}${
        c.summary.status === "skipped" ? "" : " · summary by Claude from the newest ones"
      }`,
    });
  if (c.related.length) {
    embed.addFields({ name: "Related", value: truncate(c.related.map((r) => `${r.label} (${r.stories})`).join(", "), 1024) });
  }
  return embed;
}

export async function execute(i: ChatInputCommandInteraction) {
  const name = i.options.getString("name", true);
  const topic = i.options.getString("topic", true).trim().toLowerCase();
  const window = (i.options.getString("window") as StatsWindow | null) ?? "7d";
  if (!(await checkRateLimit(i, "entity"))) return;
  await i.deferReply();
  try {
    const card = await entityCard(name, topic, window);
    if (!card) {
      await i.editReply(`No story of **${topic}** mentions **${name}** in the last ${window}. Try a longer window, or pick a name from the suggestions.`);
      return;
    }
    await i.editReply({ embeds: [renderCard(card)] });
  } catch (err) {
    await i.editReply(`⚠️ Couldn't build the card: ${(err as Error).message}`).catch(() => {});
  }
}

export async function autocomplete(i: AutocompleteInteraction) {
  const focused = i.options.getFocused(true);
  if (focused.name !== "name") return i.respond([]);
  const topic = i.options.getString("topic")?.trim() || null;
  const names = await suggestEntities(String(focused.value ?? ""), topic).catch(() => []);
  await i.respond(names.map((n) => ({ name: truncate(n, 100), value: n.slice(0, 100) })));
}
