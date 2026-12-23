// src/bot/commands/follow.ts: /follow add | remove | list, daily digests posted to a channel.
//
// Who may use it is Discord's call: default_member_permissions is Manage Channels, and server
// admins can change that per role or channel in Server Settings → Integrations.
import {
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildBasedChannel,
} from "discord.js";
import { follow, listFollows, MAX_FOLLOWS_PER_GUILD, unfollow } from "../../core/subscriptions.js";
import { publishIngest } from "../../queue/publish.js";
import { TOPIC_TYPE_LABELS, resolveTopic, sourcesForType } from "../../core/topicType.js";
import { applyTypeOption, TYPE_CHOICES } from "./digest.js";
import { checkRateLimit } from "../rateLimit.js";

const POSTABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement] as const;

export const data = new SlashCommandBuilder()
  .setName("follow")
  .setDescription("Post a topic's digest to a channel every day")
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
  .addSubcommand((s) =>
    s
      .setName("add")
      .setDescription("Follow a topic in a channel (or change its time)")
      .addStringOption((o) => o.setName("topic").setDescription("e.g. react").setRequired(true).setMaxLength(40))
      .addIntegerOption((o) => o.setName("hour").setDescription("Hour of day, UTC (default 9)").setMinValue(0).setMaxValue(23))
      .addChannelOption((o) => o.setName("channel").setDescription("Where to post (default: this channel)").addChannelTypes(...POSTABLE))
      .addStringOption((o) =>
        o.setName("type").setDescription("Correct the topic's type (default: classified automatically)").addChoices(...TYPE_CHOICES),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName("remove")
      .setDescription("Stop following a topic in a channel")
      .addStringOption((o) => o.setName("topic").setDescription("The followed topic").setRequired(true).setMaxLength(40))
      .addChannelOption((o) => o.setName("channel").setDescription("Default: this channel").addChannelTypes(...POSTABLE)),
  )
  .addSubcommand((s) => s.setName("list").setDescription("Topics followed in this server"));

const ephemeral = (content: string) => ({ content, flags: MessageFlags.Ephemeral as const });

/** Missing permissions the bot needs to post digests in `channel`, as readable names. */
function missingPermissions(i: ChatInputCommandInteraction, channel: GuildBasedChannel): string[] {
  const me = i.guild?.members.me;
  if (!me) return [];
  const perms = channel.permissionsFor(me);
  const need: Array<[bigint, string]> = [
    [PermissionFlagsBits.ViewChannel, "View Channel"],
    [PermissionFlagsBits.SendMessages, "Send Messages"],
    [PermissionFlagsBits.EmbedLinks, "Embed Links"],
  ];
  return need.filter(([bit]) => !perms?.has(bit)).map(([, name]) => name);
}

export async function execute(i: ChatInputCommandInteraction) {
  if (!i.inCachedGuild()) {
    await i.reply(ephemeral("Use this in a server."));
    return;
  }
  const sub = i.options.getSubcommand();

  if (sub === "list") {
    const follows = await listFollows(i.guildId);
    await i.reply(
      ephemeral(
        follows.length
          ? follows.map((f) => `• **${f.topic}** in <#${f.channel_id}> at ${String(f.hour_utc).padStart(2, "0")}:00 UTC`).join("\n")
          : "Nothing followed yet. Try `/follow add topic:react`.",
      ),
    );
    return;
  }

  if (!(await checkRateLimit(i, "follow"))) return;
  const topic = i.options.getString("topic", true).trim();
  const channel = (i.options.getChannel("channel") as GuildBasedChannel | null) ?? i.channel;
  if (!channel) {
    await i.reply(ephemeral("I can't see that channel."));
    return;
  }

  if (sub === "remove") {
    const removed = await unfollow({ channelId: channel.id, topic });
    await i.reply(ephemeral(removed ? `Stopped following **${topic}** in <#${channel.id}>.` : `**${topic}** isn't followed in <#${channel.id}>.`));
    return;
  }

  const missing = missingPermissions(i, channel);
  if (missing.length) {
    await i.reply(ephemeral(`I can't post in <#${channel.id}>: I'm missing ${missing.join(", ")} there.`));
    return;
  }
  const hourUtc = i.options.getInteger("hour") ?? 9;
  await i.deferReply({ flags: MessageFlags.Ephemeral }); // classifying or re-judging can take a moment
  const r = await follow({ guildId: i.guildId, channelId: channel.id, topic, hourUtc, userId: i.user.id });
  if (r.status === "limit") {
    await i.editReply(`This server already follows ${MAX_FOLLOWS_PER_GUILD} topics. Remove one with \`/follow remove\` first.`);
    return;
  }
  await applyTypeOption(topic, i.options.getString("type"));
  const info = await resolveTopic(topic);
  // Start collecting now, so the first post has something to show.
  await publishIngest({ topic, sources: sourcesForType(info.type), window: "24h" }).catch(() => undefined);
  const when = `${String(hourUtc).padStart(2, "0")}:00 UTC`;
  const kind = `(${TOPIC_TYPE_LABELS[info.type]}; change with \`type:\`)`;
  await i.editReply(
    r.status === "created"
      ? `Following **${r.subscription.topic}** ${kind}: its digest will be posted in <#${channel.id}> every day at ${when}.`
      : `Updated: **${r.subscription.topic}** ${kind} is now posted in <#${channel.id}> every day at ${when}.`,
  );
}
