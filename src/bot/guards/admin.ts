// src/bot/guards/admin.ts
import {
  type ChatInputCommandInteraction,
  type GuildMember,
  PermissionsBitField,
  MessageFlags,
} from "discord.js";
import { env } from "../../config/env.js";

/**
 * Check if the interaction author is an admin.
 * Pass if ANY of these is true:
 *  1) Interaction is in an allowed channel (ADMIN_CHANNEL_IDS)
 *  2) Member has Administrator permission
 *  3) Member has an allowed role (ADMIN_ROLE_IDS)
 */
export function isAdmin(i: ChatInputCommandInteraction): boolean {
  // 1) Channel allowlist
  if (env.ADMIN_CHANNEL_IDS?.includes?.(i.channelId)) return true;

  // Must be in a guild to have roles/permissions
  if (!i.inGuild()) return false;

  const m = i.member as GuildMember | (Partial<Record<string, unknown>> & { permissions?: string; roles?: string[] }) | null;
  if (!m) return false;

  // 2) Administrator permission (handle GuildMember vs APIInteractionGuildMember)
  let hasAdminPerm = false;
  try {
    if (m instanceof (Object.getPrototypeOf((i.guild?.members as any))?.constructor ?? Function)) {
      // defensive, but we'll treat the "real" GuildMember case explicitly next
    }
    if ((m as GuildMember).permissions) {
      // Full GuildMember
      hasAdminPerm = !!(m as GuildMember).permissions.has(PermissionsBitField.Flags.Administrator);
    } else if (typeof (m as any).permissions === "string") {
      // APIInteractionGuildMember: permissions is a string bitfield
      const pb = new PermissionsBitField((m as any).permissions);
      hasAdminPerm = pb.has(PermissionsBitField.Flags.Administrator);
    }
  } catch {
    // ignore, fall through
  }
  if (hasAdminPerm) return true;

  // 3) Allowed role check (handle role manager vs string[] of role IDs)
  const allowRoles: string[] = Array.isArray(env.ADMIN_ROLE_IDS) ? env.ADMIN_ROLE_IDS : [];
  if (allowRoles.length === 0) return false;

  let hasAllowedRole = false;
  try {
    if ((m as GuildMember).roles?.cache) {
      // Full GuildMember
      const cache = (m as GuildMember).roles.cache;
      hasAllowedRole = allowRoles.some((rid) => cache.has(rid));
    } else if (Array.isArray((m as any).roles)) {
      // APIInteractionGuildMember: roles is Snowflake[]
      const memberRoleIds: string[] = (m as any).roles;
      hasAllowedRole = allowRoles.some((rid) => memberRoleIds.includes(rid));
    }
  } catch {
    // ignore
  }

  return hasAllowedRole;
}

/**
 * Require admin rights, otherwise reply with error and return false.
 * Use in commands:
 *   if (!(await requireAdmin(i))) return;
 */
export async function requireAdmin(i: ChatInputCommandInteraction): Promise<boolean> {
  if (isAdmin(i)) return true;

  const msg =
    "🚫 You don’t have permission to use this command. " +
    "Requires Administrator, an allowed role, or an allowed channel.";

  try {
    if (i.deferred || i.replied) {
      await i.followUp({ content: msg, flags: MessageFlags.Ephemeral });
    } else {
      await i.reply({ content: msg, flags: MessageFlags.Ephemeral });
    }
  } catch {
    // swallow unknown interaction / double reply
  }
  return false;
}
