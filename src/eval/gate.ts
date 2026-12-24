// src/eval/gate.ts: the evaluation as a CI gate. The scores Claude's analysis gets on the labelled
// set are compared with the stored baseline (src/eval/baseline.json); a drop of more than
// MAX_DROP_POINTS in any of them fails the build.
export const BASELINE_FILE = "src/eval/baseline.json";
export const MAX_DROP_POINTS = 2;

/** Scores in percentage points, one decimal. */
export type GateScores = {
  entityPrecision: number;
  entityRecall: number;
  entityF1: number;
  relevancePrecision: number;
  relevanceRecall: number;
  relevanceAccuracy: number;
};
export type Baseline = { items: number; scores: GateScores; updated: string; note?: string };

export const SCORE_LABELS: Record<keyof GateScores, string> = {
  entityPrecision: "Entity precision",
  entityRecall: "Entity recall",
  entityF1: "Entity F1",
  relevancePrecision: "Relevance precision",
  relevanceRecall: "Relevance recall",
  relevanceAccuracy: "Relevance accuracy",
};

const pts = (x: number) => Math.round(x * 1000) / 10;

/** The gate's scores from a runEval result. */
export function gateScores(r: {
  entities: { llm: { precision: number; recall: number; f1: number } };
  relevance: { llm: { precision: number; recall: number; accuracy: number } };
}): GateScores {
  return {
    entityPrecision: pts(r.entities.llm.precision),
    entityRecall: pts(r.entities.llm.recall),
    entityF1: pts(r.entities.llm.f1),
    relevancePrecision: pts(r.relevance.llm.precision),
    relevanceRecall: pts(r.relevance.llm.recall),
    relevanceAccuracy: pts(r.relevance.llm.accuracy),
  };
}

export type GateRow = { key: keyof GateScores; label: string; baseline: number; current: number; delta: number; failed: boolean };

/** Every score against the baseline; failed when it dropped by more than maxDrop points. */
export function compareScores(baseline: GateScores, current: GateScores, maxDrop = MAX_DROP_POINTS): GateRow[] {
  return (Object.keys(SCORE_LABELS) as Array<keyof GateScores>).map((key) => {
    const delta = Math.round((current[key] - baseline[key]) * 10) / 10;
    return { key, label: SCORE_LABELS[key], baseline: baseline[key], current: current[key], delta, failed: delta < -maxDrop };
  });
}

export function gateTable(rows: GateRow[]): string {
  const sign = (d: number) => (d > 0 ? `+${d.toFixed(1)}` : d.toFixed(1));
  return [
    "| Score | Baseline | Now | Change | |",
    "|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.label} | ${r.baseline.toFixed(1)} | ${r.current.toFixed(1)} | ${sign(r.delta)} | ${r.failed ? "❌ dropped more than " + MAX_DROP_POINTS + " points" : "✅"} |`),
  ].join("\n");
}
