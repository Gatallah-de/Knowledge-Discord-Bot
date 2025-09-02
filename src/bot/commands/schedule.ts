// src/bot/commands/schedule.ts
import {
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  MessageFlags,
} from "discord.js";
import { makeQueue } from "../../queue/client.js";
import { JOBS } from "../../queue/jobs.js";
import { requireAdmin } from "../guards/admin.js";

type WindowOpt = "24h" | "7d" | "30d";

export const data = new SlashCommandBuilder()
  .setName("schedule")
  .setDescription("Schedule a digest to post via webhook (admin only)")
  .addStringOption(o =>
    o.setName("topic").setDescription("Topic").setRequired(true),
  )
  .addStringOption(o =>
    o
      .setName("sources")
      .setDescription("Comma list: hn, github, reddit, gnews")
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

function toCronPattern(when: string): string {
  const w = when.toLowerCase();
  if (w.startsWith("daily")) {
    // extract HH:MM if present
    const m = w.match(/(\d{1,2}):(\d{2})/);
    const hh = m ? Math.min(23, Math.max(0, parseInt(m[1], 10))) : 9;
    const mm = m ? Math.min(59, Math.max(0, parseInt(m[2], 10))) : 0;
    return `${mm} ${hh} * * *`;
  }
  if (w.startsWith("weekly-mon")) return "0 9 * * 1";
  if (w.startsWith("weekly-fri")) return "0 9 * * 5";
  return "0 9 * * *"; // fallback daily 09:00
}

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

  const { q } = makeQueue(JOBS.DIGEST_POST);
  const jobName = `${topic}:${window}:${sources.slice().sort().join(",")}`;

  await q.add(
    JOBS.DIGEST_POST,
    { topic, sources, window },
    {
      jobId: `sched:${jobName}`,
      repeat: { pattern },          
      removeOnComplete: 200,
      removeOnFail: 200,
    },
  );

  await i.reply({
    content: `✅ Scheduled digest for **${topic}** (${window}) on \`${pattern}\`.`,
    flags: MessageFlags.Ephemeral,
  });
}
