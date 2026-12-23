// src/bot/voteButtons.ts: the 👍/👎 buttons under each digest story.
//
// The vote is the pressing user's own, so the shared message stays as it is: the user gets an
// ephemeral note instead. Pressing the other button changes the vote.
import { MessageFlags, type ButtonInteraction } from "discord.js";
import { recordVote } from "../core/votes.js";
import { parseVoteCustomId } from "./digestView.js";
import { log } from "../util/logger.js";

export async function handleVoteButton(i: ButtonInteraction): Promise<void> {
  const v = parseVoteCustomId(i.customId);
  if (!v) return;
  try {
    const r = await recordVote({ snapshotId: v.snapshot, storyIndex: v.storyIndex, userId: i.user.id, vote: v.vote });
    if (r.status === "expired") {
      await i.reply({ content: "This digest has expired. Run `/digest` again to vote on its stories.", flags: MessageFlags.Ephemeral });
      return;
    }
    const emoji = v.vote === 1 ? "👍" : "👎";
    const title = r.title ? ` (“${r.title.length > 80 ? r.title.slice(0, 79) + "…" : r.title}”)` : "";
    const what = r.status === "changed" ? "changed to" : r.status === "unchanged" ? "already" : "recorded:";
    await i.reply({
      content: `Your vote on story ${r.story}${title} is ${what} ${emoji}. Votes measure how well digests match **${r.topic}**; press the other button to change it.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    log.error({ err, customId: i.customId }, "vote:error");
    await i.reply({ content: "⚠️ Couldn't record the vote. Try again in a minute.", flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}
