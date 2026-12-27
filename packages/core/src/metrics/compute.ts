import type { ErrorClass } from "../schemas/eval.js";
import type { Verdict } from "../schemas/verdict.js";

export interface RunMetricRecord {
  errorClass: ErrorClass;
  isNegativeWindow: boolean;
  verdict: Verdict;
  correct: boolean;
  hasDiscriminatingEvidence: boolean;
  gateLatencyMs: number;
}

export interface ClassMetrics {
  errorClass: ErrorClass;
  total: number;
  accuracy: number;
  abstentionRate: number;
  evidenceClosureRate: number;
  negativeWindowFalsePositiveRate: number | null;
}

export function computeGateHitRate(runs: readonly RunMetricRecord[]): number {
  if (runs.length === 0) return 0;
  const settledWithoutModel = runs.filter(
    (r) => r.verdict.kind === "SETTLED" && r.verdict.modelInvoked === false
  ).length;
  return settledWithoutModel / runs.length;
}

export function computeMedianLatencyMs(runs: readonly RunMetricRecord[]): number {
  if (runs.length === 0) return 0;
  const sorted = runs.map((r) => r.gateLatencyMs).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  const low = sorted[mid - 1] ?? 0;
  const high = sorted[mid] ?? 0;
  return (low + high) / 2;
}

export function computePassPowK(
  trialsByScenario: ReadonlyArray<readonly boolean[]>
): number {
  const nonEmpty = trialsByScenario.filter((trials) => trials.length > 0);
  if (nonEmpty.length === 0) return 0;
  const allPassedCount = nonEmpty.filter((trials) =>
    trials.every((ok) => ok)
  ).length;
  return allPassedCount / nonEmpty.length;
}

export function computeStratifiedMetrics(
  runs: readonly RunMetricRecord[]
): ClassMetrics[] {
  const grouped = new Map<ErrorClass, RunMetricRecord[]>();
  for (const run of runs) {
    const bucket = grouped.get(run.errorClass) ?? [];
    bucket.push(run);
    grouped.set(run.errorClass, bucket);
  }

  const results: ClassMetrics[] = [];
  for (const [errorClass, bucket] of grouped.entries()) {
    const total = bucket.length;
    const correctCount = bucket.filter((r) => r.correct).length;
    const abstainCount = bucket.filter(
      (r) => r.verdict.kind === "ABSTAIN"
    ).length;
    const closedCount = bucket.filter(
      (r) => r.hasDiscriminatingEvidence
    ).length;

    const negBucket = bucket.filter((r) => r.isNegativeWindow);
    const negFpRate =
      negBucket.length === 0
        ? null
        : negBucket.filter((r) => r.verdict.kind !== "ABSTAIN").length /
          negBucket.length;

    results.push({
      errorClass,
      total,
      accuracy: total === 0 ? 0 : correctCount / total,
      abstentionRate: total === 0 ? 0 : abstainCount / total,
      evidenceClosureRate: total === 0 ? 0 : closedCount / total,
      negativeWindowFalsePositiveRate: negFpRate
    });
  }

  return results.sort((a, b) => a.errorClass.localeCompare(b.errorClass));
}
