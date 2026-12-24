import { PermissionFlagsBits } from "discord.js";
import { describe, expect, it } from "vitest";
import { handlers } from "../../src/bot/commands/register.js";

const json = Object.fromEntries(Object.entries(handlers).map(([name, m]) => [name, m.data.toJSON()]));

describe("slash commands", () => {
  it("registers the expected set, each serializable", () => {
    expect(Object.keys(json).sort()).toEqual(["ask", "digest", "entities", "entity", "follow", "graph", "inspect", "sources", "status", "trends"]);
    for (const [name, body] of Object.entries(json)) expect(body.name).toBe(name);
  });

  it("leaves /follow to members who can manage channels, unless the server changes that", () => {
    expect(json.follow.default_member_permissions).toBe(String(PermissionFlagsBits.ManageChannels));
    expect(json.follow.options?.map((o) => o.name)).toEqual(["add", "remove", "list"]);
    expect(json.ask.default_member_permissions ?? null).toBeNull();
  });
});
