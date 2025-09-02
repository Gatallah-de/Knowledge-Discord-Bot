import { EmbedBuilder, Colors } from "discord.js";
export function digestEmbed(topic: string) {
  return new EmbedBuilder()
    .setTitle(`📑 Digest: ${topic}`)
    .setColor(Colors.Blue)
    .setDescription("Fetching items…") // placeholder text, will be overridden
    .setTimestamp(new Date());
}

/**
 * Utility for simple error embeds (consistent UX).
 */
export function errorEmbed(message: string) {
  return new EmbedBuilder()
    .setTitle("⚠️ Error")
    .setColor(Colors.Red)
    .setDescription(message)
    .setTimestamp(new Date());
}

/**
 * Utility for generic success/info feedback.
 */
export function infoEmbed(title: string, description: string) {
  return new EmbedBuilder()
    .setTitle(title)
    .setColor(Colors.Green)
    .setDescription(description)
    .setTimestamp(new Date());
}
