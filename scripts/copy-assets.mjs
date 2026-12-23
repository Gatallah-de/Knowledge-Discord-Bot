// Copies non-TypeScript runtime assets from src/ to dist/ (tsc only emits .js).
import { cpSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const assets = ["db/schema.sql", "config/sources.yml"];

for (const rel of assets) {
  const dest = `dist/${rel}`;
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(`src/${rel}`, dest);
  console.log(`copied src/${rel} -> ${dest}`);
}
