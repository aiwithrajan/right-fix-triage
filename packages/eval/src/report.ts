import type { EvalReport } from "./runner.js";

function pct(val: number | null): string {
  if (val === null) return "-";
  return `${(val * 100).toFixed(1)}%`;
}

export function formatEvalReport(report: EvalReport): string {
  const lines: string[] = [];
  lines.push("Right Fix Triage — M4 Evaluation Report");
  lines.push("=".repeat(64));
  lines.push(
    `Scenarios: ${report.totalScenarios} | k=${report.kRepeats} | pass^${report.kRepeats}: ${pct(report.passPowK)}`
  );
  lines.push(
    `Gate Hit Rate (all): ${pct(report.gateHitRateAll)} | (actionable R1-R9): ${pct(report.gateHitRateActionable)}`
  );
  lines.push(
    `Median Gate Latency: ${report.medianGateLatencyMs.toFixed(2)} ms | Quiet-Window FP Rate: ${pct(report.negativeWindowFalsePositiveRate)}`
  );
  lines.push(
    `Older-but-Valid Slice: ${pct(report.stalenessSlice.accuracy)} (${report.stalenessSlice.total} scenarios)`
  );
  lines.push("");
  lines.push(
    "Class     | N  | Accuracy | Abstention | Evidence Closure | Neg FP"
  );
  lines.push(
    "----------+----+----------+------------+------------------+-------"
  );
  for (const row of report.perClass) {
    lines.push(
      `${row.errorClass.padEnd(9)} | ${String(row.total).padEnd(2)} | ${pct(row.accuracy).padEnd(8)} | ${pct(row.abstentionRate).padEnd(10)} | ${pct(row.evidenceClosureRate).padEnd(16)} | ${pct(row.negativeWindowFalsePositiveRate)}`
    );
  }
  lines.push("");
  lines.push("Risk-Coverage Curve:");
  for (const pt of report.riskCoverageCurve) {
    lines.push(
      `  - ${pt.label}: coverage=${pct(pt.coverage)}, risk=${pct(pt.risk)}, abstention=${pct(pt.abstentionRate)}`
    );
  }
  lines.push("");
  lines.push(`Falsification Check: ${report.falsification.summary}`);
  if (report.failures.length > 0) {
    lines.push("");
    lines.push("Failures:");
    for (const f of report.failures) {
      lines.push(
        `  - [${f.errorClass}] ${f.id}: expected ${f.expected}, got ${f.actual} (${f.reason})`
      );
    }
  }
  return lines.join("\n");
}
