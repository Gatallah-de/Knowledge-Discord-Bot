// Docker healthcheck: exit 0 if the bot's heartbeat is fresh (see heartbeat.ts).
import { readFileSync } from "node:fs";
import { HEARTBEAT_FILE, heartbeatFresh } from "./heartbeat.js";

let contents: string | null = null;
try {
  contents = readFileSync(HEARTBEAT_FILE, "utf8");
} catch {
  // not written yet
}
process.exit(heartbeatFresh(contents) ? 0 : 1);
