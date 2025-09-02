// src/config/env.ts
export type NodeEnv = "development" | "production" | "test";

export type Env = {
  DISCORD_TOKEN: string;
  DISCORD_APP_ID: string;
  PG_URL: string;
  REDIS_URL: string;
  NODE_ENV: NodeEnv;
  DEV_GUILD_ID?: string;

  ADMIN_ROLE_IDS: string[];
  ADMIN_CHANNEL_IDS: string[];
};

/** split comma-separated env values into a clean string[] */
function csv(val?: string | null): string[] {
  return (val ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const env: Env = {
  DISCORD_TOKEN: process.env.DISCORD_TOKEN!,
  DISCORD_APP_ID: process.env.DISCORD_APP_ID!,
  PG_URL: process.env.PG_URL!,
  REDIS_URL: process.env.REDIS_URL!,
  NODE_ENV: (process.env.NODE_ENV as NodeEnv) ?? "development",
  DEV_GUILD_ID: process.env.DEV_GUILD_ID,

  ADMIN_ROLE_IDS: csv(process.env.ADMIN_ROLE_IDS),
  ADMIN_CHANNEL_IDS: csv(process.env.ADMIN_CHANNEL_IDS),
};
