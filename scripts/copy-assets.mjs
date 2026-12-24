// Copies non-TypeScript runtime assets from src/ to dist/ (tsc only emits .js).
import { cpSync } from "node:fs";

const assets = ["db/migrations", "config/sources.yml", "eval/baseline.json"];

for (const rel of assets) {
  cpSync(`src/${rel}`, `dist/${rel}`, { recursive: true });
  console.log(`copied src/${rel} -> dist/${rel}`);
}
