// src/bot/commands/ask.ts: /ask, answers from the stored stories with numbered citations.
import { EmbedBuilder, InteractionContextType, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import { sourceLabel } from "../../core/engagement.js";
import { ask, retrieve, type AskResult, type AskSource } from "../../llm/ask.js";
import { llmEnabled } from "../../llm/client.js";
import { log } from "../../util/logger.js";
import { truncate } from "../digestView.js";
import { checkRateLimit, takeDailyAsk } from "../rateLimit.js";

export const data = new SlashCommandBuilder()
  .setName("ask")
  .setDescription("Ask about recent tech news; answered from the stories the bot has collected, with sources")
  .setContexts(InteractionContextType.Guild)
  .addStringOption((o) => o.setName("question").setDescription("e.g. What changed in React 20?").setRequired(true).setMaxLength(300))
  .addStringOption((o) => o.setName("topic").setDescription("Only use stories collected for this topic").setMaxLength(40));

const day = (v: string | Date | null) => (v ? new Date(v).toISOString().slice(0, 10) : "");

function sourceLine(s: AskSource, n: number): string {
  const meta = [sourceLabel(s.source), day(s.published_at)].filter(Boolean).join(", ");
  return `[${n}] [${truncate(s.title ?? s.url, 90).replace(/[[\]]/g, "")}](${s.url}) · ${meta}`;
}

const NO_LLM: Record<string, string> = {
  no_key: "Answers need a Claude API key, which isn't configured.",
  budget: "This month's Claude budget is used up.",
  bad_output: "Claude's answer couldn't be read.",
  daily: "Today's /ask limit is used up.",
};

export function renderAnswer(question: string, r: AskResult | { status: "no_llm"; reason: "daily"; sources: AskSource[] }): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(truncate(question, 250));
  let body: string;
  switch (r.status) {
    case "answered":
      body = [
        r.answer,
        "",
        "**Sources**",
        ...r.cited.map((s) => sourceLine(s, r.sources.indexOf(s) + 1)),
      ].join("\n");
      embed.setFooter({ text: `Answered by Claude from ${r.sources.length} stored stories` });
      break;
    case "not_covered":
      body = [r.answer, "", "**Closest stories**", ...r.sources.slice(0, 3).map((s, i) => sourceLine(s, i + 1))].join("\n");
      break;
    case "no_sources":
      body = "No stored stories match that yet. Collect some first, for example with `/digest topic:react`.";
      break;
    case "no_llm":
      body = [`${NO_LLM[r.reason]} These stored stories look closest:`, "", ...r.sources.slice(0, 5).map((s, i) => sourceLine(s, i + 1))].join("\n");
      break;
  }
  return embed.setDescription(body.slice(0, 4096));
}

export async function execute(i: ChatInputCommandInteraction) {
  const question = i.options.getString("question", true).trim();
  const topic = i.options.getString("topic")?.trim() || undefined;
  if (!(await checkRateLimit(i, "ask"))) return;
  await i.deferReply();
  try {
    if (llmEnabled() && !(await takeDailyAsk())) {
      const sources = await retrieve(question, { topic });
      await i.editReply({ embeds: [renderAnswer(question, { status: "no_llm", reason: "daily", sources })] });
      return;
    }
    const r = await ask(question, { topic });
    log.info({ status: r.status, sources: r.sources.length }, "ask:answered");
    await i.editReply({ embeds: [renderAnswer(question, r)] });
  } catch (err) {
    log.error({ err }, "ask:error");
    await i.editReply({ content: "⚠️ Couldn't answer that right now. Try again in a minute." }).catch(() => {});
  }
}
