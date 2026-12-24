// Renders every ```mermaid block in README.md and docs/**/*.md with mermaid-cli and fails if any
// does not parse, so a diagram can't break on GitHub unnoticed. Used by CI (`npm run check:mermaid`).
//
//   node scripts/check-mermaid.mjs [out dir]
//
// mermaid-cli (pinned below) runs through npx, so it and its Chrome download stay out of the
// project's dependencies and the Docker image.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), "mermaid-"));
mkdirSync(out, { recursive: true });

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? markdownFiles(join(dir, e.name)) : e.name.endsWith(".md") ? [join(dir, e.name)] : [],
  );
}

const blocks = [];
for (const file of ["README.md", ...markdownFiles("docs")]) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== "```mermaid") continue;
    const start = i + 1;
    let j = start;
    while (j < lines.length && lines[j].trim() !== "```") j++;
    blocks.push({ file: relative(".", file), line: start, source: lines.slice(start, j).join("\n") });
    i = j;
  }
}

// Chrome in CI containers needs --no-sandbox.
const puppeteer = join(out, "puppeteer.json");
writeFileSync(puppeteer, JSON.stringify({ args: ["--no-sandbox", "--disable-setuid-sandbox"] }));
const MERMAID_CLI = "@mermaid-js/mermaid-cli@12.2.0";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

let failed = 0;
for (const [k, b] of blocks.entries()) {
  const input = join(out, `diagram-${k + 1}.mmd`);
  writeFileSync(input, b.source);
  try {
    execFileSync(npx, ["--yes", "-p", MERMAID_CLI, "mmdc", "-q", "-p", puppeteer, "-i", input, "-o", join(out, `diagram-${k + 1}.svg`)], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    console.log(`ok   ${b.file}:${b.line}`);
  } catch (err) {
    failed++;
    const msg = String(err.stderr ?? err.message).split("\n").filter((l) => l.trim() && !l.startsWith("    at ")).slice(0, 8).join("\n");
    console.error(`FAIL ${b.file}:${b.line}\n${msg}\n`);
  }
}
console.log(`${blocks.length} Mermaid diagram(s), ${failed} failed`);
process.exit(failed ? 1 : blocks.length ? 0 : 1);
