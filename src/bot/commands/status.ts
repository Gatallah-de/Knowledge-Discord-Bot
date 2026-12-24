// src/bot/commands/status.ts: /status, the bot's health at a glance (ephemeral).
import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { gatherStatus, type Status } from "../../core/status.js";
import { llmEnabled } from "../../llm/client.js";
import { ageLabel } from "../digestView.js";

export const data = new SlashCommandBuilder()
  .setName("status")
  .setDescription("Queues, collected stories and this month's Claude spend")
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;

export function renderStatus(s: Status, opts: { llm: boolean; uptimeSec: number; now?: number }): EmbedBuilder {
  const pct = (n: number) => (s.items.total ? `${Math.round((n / s.items.total) * 100)}%` : "–");
  const queues = s.queues
    .map((q) => `\`${q.name.padEnd(11)}\` ${q.active} active · ${q.waiting} waiting · ${q.delayed} delayed${q.failed ? ` · **${q.failed} failed**` : ""}`)
    .join("\n");
  const h = Math.floor(opts.uptimeSec / 3600);
  const m = Math.floor((opts.uptimeSec % 3600) / 60);
  return new EmbedBuilder()
    .setTitle("Bot status")
    .setColor(s.queues.some((q) => q.failed > 0) ? 0xfee75c : 0x57f287)
    .addFields(
      { name: "Queues", value: queues || "–" },
      {
        name: "Stories",
        value: [
          `${s.items.total} stored, ${s.items.last24h} new in 24h`,
          `last collected ${ageLabel(s.items.lastIngestAt, opts.now) ?? "never"}`,
          `${pct(s.items.analyzed)} analyzed by Claude, ${pct(s.items.embedded)} embedded`,
          ...(s.items.filtered ? [`${s.items.filtered} skipped as betting or press-release pages`] : []),
        ].join("\n"),
        inline: true,
      },
      {
        name: "Claude",
        value: opts.llm
          ? [
              `${usd(s.llm.spentUsd)} of ${usd(s.llm.capUsd)} this month`,
              `today: ${s.llm.callsToday} calls, ${usd(s.llm.costTodayUsd)}`,
            ].join("\n")
          : "not configured (heuristics only)",
        inline: true,
      },
      {
        name: "Story votes (30 days)",
        value:
          s.votes.up + s.votes.down
            ? `${Math.round((s.votes.up / (s.votes.up + s.votes.down)) * 100)}% 👍 · ${s.votes.up} 👍, ${s.votes.down} 👎 on ${s.votes.stories} stor${s.votes.stories === 1 ? "y" : "ies"} from ${s.votes.voters} ${s.votes.voters === 1 ? "person" : "people"}`
            : "none yet: vote with the 👍/👎 buttons under digest stories",
        inline: false,
      },
      { name: "This server", value: `${s.follows} followed topic${s.follows === 1 ? "" : "s"} · up ${h}h ${m}m`, inline: false },
    )
    .setTimestamp(new Date());
}

export async function execute(i: ChatInputCommandInteraction) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const s = await gatherStatus(i.guildId);
  await i.editReply({ embeds: [renderStatus(s, { llm: llmEnabled(), uptimeSec: process.uptime() })] });
}
