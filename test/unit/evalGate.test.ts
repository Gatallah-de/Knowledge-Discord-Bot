import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BASELINE_FILE, compareScores, gateScores, gateTable, type Baseline, type GateScores } from "../../src/eval/gate.js";

const base: GateScores = { entityPrecision: 87.3, entityRecall: 89, entityF1: 88.1, relevancePrecision: 100, relevanceRecall: 95.1, relevanceAccuracy: 96.7 };

describe("evaluation gate", () => {
  it("passes a drop of up to 2 points and fails a larger one", () => {
    const rows = compareScores(base, { ...base, entityF1: 86.1, entityRecall: 86.9, relevanceAccuracy: 98 });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.entityF1).toMatchObject({ delta: -2, failed: false });
    expect(by.entityRecall).toMatchObject({ delta: -2.1, failed: true });
    expect(by.relevanceAccuracy).toMatchObject({ delta: 1.3, failed: false });
    expect(rows.filter((r) => r.failed).map((r) => r.key)).toEqual(["entityRecall"]);
    expect(gateTable(rows)).toContain("| Entity recall | 89.0 | 86.9 | -2.1 | ❌ dropped more than 2 points |");
  });

  it("scores Claude's entities and relevance in points", () => {
    const s = gateScores({ entities: { llm: { precision: 0.8734, recall: 0.89, f1: 0.8811 } }, relevance: { llm: { precision: 1, recall: 0.9512, accuracy: 0.9672 } } });
    expect(s).toEqual(base);
  });

  it("has a stored baseline with every score", () => {
    const b = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Baseline;
    expect(Object.keys(b.scores).sort()).toEqual(Object.keys(base).sort());
    expect(b.items).toBeGreaterThan(50);
  });
});
