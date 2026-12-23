import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadMigrations, MigrationError } from "../../src/db/migrate.js";

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "kb-mig-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

describe("loadMigrations", () => {
  it("loads the real migrations in order", async () => {
    const ms = await loadMigrations();
    expect(ms[0].name).toBe("0001_initial.sql");
    expect(ms.map((m) => m.version)).toEqual([...ms.map((m) => m.version)].sort());
  });

  it("checksums are independent of line endings", async () => {
    const [lf] = await loadMigrations(dirWith({ "0001_a.sql": "SELECT 1;\nSELECT 2;\n" }));
    const [crlf] = await loadMigrations(dirWith({ "0001_a.sql": "SELECT 1;\r\nSELECT 2;\r\n" }));
    expect(lf.checksum).toBe(crlf.checksum);
  });

  it("rejects bad names and duplicate versions", async () => {
    await expect(loadMigrations(dirWith({ "1_bad.sql": "" }))).rejects.toThrow(MigrationError);
    await expect(loadMigrations(dirWith({ "0001_a.sql": "", "0001_b.sql": "" }))).rejects.toThrow(/Duplicate/);
  });
});
