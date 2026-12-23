import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { heartbeatFresh, isAlive, startHeartbeat } from "../../src/bot/heartbeat.js";

const client = (ready: boolean) => ({ isReady: () => ready }) as never;
const worker = (running: boolean) => ({ isRunning: () => running });

describe("heartbeat", () => {
  it("is alive only while Discord is ready and every worker runs", () => {
    expect(isAlive(client(true), [worker(true), worker(true)])).toBe(true);
    expect(isAlive(client(false), [worker(true)])).toBe(false);
    expect(isAlive(client(true), [worker(true), worker(false)])).toBe(false);
  });

  it("writes the beat when alive, and the healthcheck accepts it for 90 s", () => {
    const file = join(mkdtempSync(join(tmpdir(), "kb-hb-")), "beat");
    const stop = startHeartbeat(client(true), [worker(true)], file);
    stop();
    const contents = readFileSync(file, "utf8");
    expect(heartbeatFresh(contents)).toBe(true);
    expect(heartbeatFresh(contents, Number(contents) + 91_000)).toBe(false);
    expect(heartbeatFresh(null)).toBe(false);
    expect(heartbeatFresh("garbage")).toBe(false);
  });
});
