// src/bot/commands/register.ts
import { SlashCommandBuilder } from "discord.js";
import { REST } from "@discordjs/rest";
import { Routes } from "discord-api-types/v10";
import { discordEnv } from "../../config/env.js";

import * as digest from "./digest.js";
import * as sources from "./sources.js";
import * as inspect from "./inspect.js";
import * as graph from "./graph.js";
import * as entities from "./entities.js";
import * as ask from "./ask.js";
import * as followCmd from "./follow.js";
import * as status from "./status.js";
import * as trends from "./trends.js";
import * as entity from "./entity.js";

import type { SlashCommandModule } from "./_types.js";

/** Register your command modules here */
const modules: Record<string, SlashCommandModule> = {
  digest,
  sources,
  inspect,
  graph,
  entities,
  ask,
  follow: followCmd,
  status,
  trends,
  entity,
};

type SlashJSON = ReturnType<SlashCommandBuilder["toJSON"]>;

/**
 * Push slash command schemas to Discord.
 * - Uses guild scope when DEV_GUILD_ID is set (fast while developing).
 * - Falls back to global (slower propagation).
 */
export async function registerCommands(): Promise<void> {
  const env = discordEnv();
  const rest = new REST({ version: "10" }).setToken(env.DISCORD_TOKEN);

  const entries = Object.entries(modules);
  if (entries.length === 0) {
    console.warn("[commands] No command modules registered.");
    return;
  }

  // Validate and serialize builders
  const bodies: SlashJSON[] = entries.map(([name, mod]) => {
    if (!(mod?.data instanceof SlashCommandBuilder)) {
      throw new Error(
        `Command "${name}" missing/invalid "data" (expected SlashCommandBuilder).`
      );
    }
    if (typeof mod.execute !== "function") {
      throw new Error(`Command "${name}" missing "execute" handler.`);
    }
    return mod.data.toJSON();
  });

  const devGuildId = env.DEV_GUILD_ID;
  const route = devGuildId
    ? Routes.applicationGuildCommands(env.DISCORD_APP_ID, devGuildId)
    : Routes.applicationCommands(env.DISCORD_APP_ID);

  try {
    await rest.put(route, { body: bodies });
    const scope = devGuildId ? `guild ${devGuildId}` : "global";
    console.log(
      `[commands] Registered ${bodies.length} command(s) to ${scope}: ${entries
        .map(([n]) => n)
        .join(", ")}`
    );
  } catch (err) {
    console.error("[commands] Registration failed:", err);
    throw err;
  }
}

/**
 * Export handlers so index.ts can route interactions.
 * (If a module also exports .autocomplete, index.ts should call it on i.isAutocomplete().)
 */
export const handlers: Record<string, SlashCommandModule> = { ...modules };
