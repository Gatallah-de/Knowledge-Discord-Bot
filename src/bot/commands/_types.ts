import type {
  ChatInputCommandInteraction,
  AutocompleteInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";

/** Standard signature for a slash command handler. */
export type SlashHandler = (i: ChatInputCommandInteraction) => Promise<void>;
/** Optional autocomplete handler. */
export type AutocompleteHandler = (i: AutocompleteInteraction) => Promise<void>;

/**
 * Command module shape.
 * Accept both SlashCommandBuilder and SlashCommandOptionsOnlyBuilder – Discord.js returns either.
 */
export type SlashCommandModule = {
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;
  execute: SlashHandler;
  autocomplete?: AutocompleteHandler;
};
