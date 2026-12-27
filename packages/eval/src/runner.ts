import fs from "node:fs";
import path from "node:path";
import {
  computeGateHitRate,
  computeMedianLatencyMs,
  computePassPowK,
  computeStratifiedMetrics,
  evaluateGate,
  finalizeVerdict,
  normalizeHeaders,
  validateCorsHeaders,
  type ClassMetrics,
  type ErrorClass,
  type RunMetricRecord,
  type Verdict
} from "@right-fix-triage/core";
import { HarnessScenarioSchema, type HarnessScenario } from "./types.js";

export interface RiskCoveragePoint {
  label: string;
  coverage: number;
  risk: number;
  abstentionRate: number;
}

export interface FalsificationCheck {
  passed: boolean;
  literatureFloorOverall: number;
  gateHitRateAll: number;
  gateHitRateActionable: number;
  perClassMinAccuracy: number;
  summary: string;
}

export interface EvalReport {
  generatedAt: string;
  kRepeats: number;
  totalScenarios: number;
  passPowK: number;
  gateHitRateAll: number;
  gateHitRateActionable: number;
  medianGateLatencyMs: number;
  negativeWindowFalsePositiveRate: number;
  stalenessSlice: {
    total: number;
    accuracy: number;
  };
  perClass: ClassMetrics[];
  riskCoverageCurve: RiskCoveragePoint[];
  falsification: FalsificationCheck;
  failures: Array<{
    id: string;
    errorClass: ErrorClass;
    expected: string;
    actual: string;
    reason: string;
  }>;
}

export function loadScenarios(filePath: string): HarnessScenario[] {
  const abs = path.resolve(filePath);
  const raw = JSON.parse(fs.readFileSync(abs, "utf8")) as unknown;
  if (!Array.isArray(raw)) {
    throw new Error(`Expected scenario array in ${abs}`);
  }
  return raw.map((item) => HarnessScenarioSchema.parse(item));
}

function executeScenarioOnce(scenario: HarnessScenario): {
  record: RunMetricRecord;
  verdict: Verdict;
  expectedLabel: string;
  actualLabel: string;
} {
  const evaluation = evaluateGate(scenario.facts);
  let verdict: Verdict;
  let evidence: string[] = [];

  if (evaluation.outcome === "MATCHED") {
    evidence = evaluation.evidence;
    if (scenario.replayFixture) {
      const normalizedRes = {
        ...scenario.replayFixture.response,
        headers: normalizeHeaders(scenario.replayFixture.response.headers)
      };

      let safetySafe = true;
      let safetyNote: string | undefined;
      if (
        (evaluation.rule === "R1" || evaluation.rule === "R3") &&
        normalizedRes.headers["access-control-allow-origin"] !== undefined
      ) {
        const corsCheck = validateCorsHeaders(normalizedRes.headers, {
          requestOrigin: evaluation.verificationPlan.request.headers["origin"],
          credentialsEnabled:
            scenario.facts.request.credentialsMode === "include",
          allowlistOrigins: scenario.facts.allowlistOrigins
        });
        safetySafe = corsCheck.safe;
        if (!corsCheck.safe) {
          safetyNote = corsCheck.violations.map((v) => v.code).join(", ");
        }
      }

      const assertion = evaluation.verificationPlan.evaluate(
        normalizedRes,
        scenario.replayFixture.consoleErrors
      );

      verdict = finalizeVerdict(evaluation, {
        replayed: true,
        assertion: evaluation.verificationPlan.assertionDescription,
        passed: assertion.passed && safetySafe,
        observedValue: assertion.observedValue,
        expectedCondition: assertion.expectedCondition,
        safetyCheckPassed: safetySafe,
        failureReason: !safetySafe
          ? `Safety blocked: ${safetyNote}`
          : !assertion.passed
            ? assertion.observedValue
            : undefined
      });
    } else {
      verdict = finalizeVerdict(evaluation);
    }
  } else if (evaluation.outcome === "ABSTAIN") {
    evidence = evaluation.evidence;
    verdict = finalizeVerdict(evaluation);
  } else {
    verdict = finalizeVerdict(evaluation);
  }

  const ruleMatches =
    scenario.expectedVerdictKind === "SETTLED"
      ? verdict.kind === "SETTLED" && verdict.rule === scenario.expectedRule
      : scenario.expectedRule === undefined
        ? true
        : verdict.kind === "ABSTAIN" &&
          verdict.candidateRule === scenario.expectedRule;

  const correct =
    verdict.kind === scenario.expectedVerdictKind && ruleMatches;

  const hasDiscriminatingEvidence =
    verdict.kind === "SETTLED"
      ? evidence.length > 0 && verdict.receipt.replayed
      : verdict.kind === "ABSTAIN"
        ? verdict.missingObservation.trim().length > 0
        : verdict.evidence.length > 0;

  const expectedLabel = scenario.expectedRule
    ? `${scenario.expectedVerdictKind}:${scenario.expectedRule}`
    : scenario.expectedVerdictKind;
  const actualLabel =
    verdict.kind === "SETTLED"
      ? `${verdict.kind}:${verdict.rule}`
      : verdict.kind === "ABSTAIN" && verdict.candidateRule
        ? `${verdict.kind}:${verdict.candidateRule}`
        : verdict.kind;

  return {
    record: {
      errorClass: scenario.errorClass,
      isNegativeWindow: scenario.isNegativeWindow,
      verdict,
      correct,
      hasDiscriminatingEvidence,
      gateLatencyMs: evaluation.gateLatencyMs
    },
    verdict,
    expectedLabel,
    actualLabel
  };
}

function buildRiskCoverageCurve(
  records: readonly RunMetricRecord[]
): RiskCoveragePoint[] {
  const total = records.length;
  if (total === 0) return [];

  const answered = records.filter((r) => r.verdict.kind !== "ABSTAIN");
  const errorsOnAnswered = answered.filter((r) => !r.correct).length;
  const settledOnly = records.filter((r) => r.verdict.kind === "SETTLED");
  const settledErrors = settledOnly.filter((r) => !r.correct).length;

  return [
    {
      label: "strict-abstain-all",
      coverage: 0,
      risk: 0,
      abstentionRate: 1
    },
    {
      label: "gate-settled-with-receipt",
      coverage: settledOnly.length / total,
      risk: settledOnly.length === 0 ? 0 : settledErrors / settledOnly.length,
      abstentionRate: (total - settledOnly.length) / total
    },
    {
      label: "all-non-abstained",
      coverage: answered.length / total,
      risk: answered.length === 0 ? 0 : errorsOnAnswered / answered.length,
      abstentionRate: (total - answered.length) / total
    }
  ];
}

export function runEvaluation(
  scenarios: readonly HarnessScenario[],
  kRepeats = 5
): EvalReport {
  const trialsByScenario: boolean[][] = [];
  const firstRunRecords: RunMetricRecord[] = [];
  const failures: EvalReport["failures"] = [];
  const oldValidRecords: RunMetricRecord[] = [];

  for (const scenario of scenarios) {
    const trials: boolean[] = [];
    for (let k = 0; k < kRepeats; k += 1) {
      const outcome = executeScenarioOnce(scenario);
      trials.push(outcome.record.correct);
      if (k === 0) {
        firstRunRecords.push(outcome.record);
        if (scenario.validity.stillValidWhenOld) {
          oldValidRecords.push(outcome.record);
        }
        if (!outcome.record.correct) {
          failures.push({
            id: scenario.id,
            errorClass: scenario.errorClass,
            expected: outcome.expectedLabel,
            actual: outcome.actualLabel,
            reason:
              outcome.verdict.kind === "ABSTAIN"
                ? outcome.verdict.reason
                : outcome.verdict.kind === "SETTLED"
                  ? outcome.verdict.fix
                  : outcome.verdict.cause
          });
        }
      }
    }
    trialsByScenario.push(trials);
  }

  const perClass = computeStratifiedMetrics(firstRunRecords);
  const gateHitRateAll = computeGateHitRate(firstRunRecords);
  const actionable = firstRunRecords.filter(
    (r) => !r.isNegativeWindow && r.errorClass !== "UNKNOWN"
  );
  const gateHitRateActionable = computeGateHitRate(actionable);
  const negMetrics = perClass.find((c) => c.errorClass === "NEGATIVE");
  const perClassMinAccuracy =
    perClass.length === 0
      ? 0
      : Math.min(...perClass.map((c) => c.accuracy));

  // Literature floor: CUJBench 21.6% overall
  const literatureFloorOverall = 0.216;
  const falsificationPassed =
    gateHitRateActionable > literatureFloorOverall &&
    perClassMinAccuracy > literatureFloorOverall &&
    (negMetrics?.negativeWindowFalsePositiveRate ?? 0) === 0;

  return {
    generatedAt: new Date().toISOString(),
    kRepeats,
    totalScenarios: scenarios.length,
    passPowK: computePassPowK(trialsByScenario),
    gateHitRateAll,
    gateHitRateActionable,
    medianGateLatencyMs: computeMedianLatencyMs(firstRunRecords),
    negativeWindowFalsePositiveRate:
      negMetrics?.negativeWindowFalsePositiveRate ?? 0,
    stalenessSlice: {
      total: oldValidRecords.length,
      accuracy:
        oldValidRecords.length === 0
          ? 0
          : oldValidRecords.filter((r) => r.correct).length /
            oldValidRecords.length
    },
    perClass,
    riskCoverageCurve: buildRiskCoverageCurve(firstRunRecords),
    falsification: {
      passed: falsificationPassed,
      literatureFloorOverall,
      gateHitRateAll,
      gateHitRateActionable,
      perClassMinAccuracy,
      summary: falsificationPassed
        ? "PASS: Deterministic gate subtracts substantial actionable work well above the 21.6% CUJBench floor with 0% quiet-window false positives."
        : "FALSIFIED: Gate hit rate, per-class accuracy, or quiet-window false positive rate failed the threshold."
    },
    failures
  };
}
