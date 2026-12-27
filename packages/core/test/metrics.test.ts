import { describe, expect, it } from "vitest";
import {
  computeGateHitRate,
  computeMedianLatencyMs,
  computePassPowK,
  computeStratifiedMetrics,
  type RunMetricRecord
} from "../src/metrics/index.js";

describe("Evaluation metrics", () => {
  const sampleRuns: RunMetricRecord[] = [
    {
      errorClass: "R1",
      isNegativeWindow: false,
      verdict: {
        kind: "SETTLED",
        rule: "R1",
        fix: "Add ACAO",
        receipt: { replayed: true, assertion: "ok", passed: true },
        citations: ["https://developer.mozilla.org/"],
        modelInvoked: false
      },
      correct: true,
      hasDiscriminatingEvidence: true,
      gateLatencyMs: 10
    },
    {
      errorClass: "R1",
      isNegativeWindow: false,
      verdict: {
        kind: "ABSTAIN",
        reason: "Missing allowlist",
        missingObservation: "allowlistOrigins",
        modelInvoked: false
      },
      correct: true,
      hasDiscriminatingEvidence: true,
      gateLatencyMs: 20
    },
    {
      errorClass: "NEGATIVE",
      isNegativeWindow: true,
      verdict: {
        kind: "ABSTAIN",
        reason: "No defect",
        missingObservation: "failing signal",
        modelInvoked: false
      },
      correct: true,
      hasDiscriminatingEvidence: true,
      gateLatencyMs: 5
    },
    {
      errorClass: "NEGATIVE",
      isNegativeWindow: true,
      verdict: {
        kind: "HYPOTHESIS",
        cause: "Phantom fault",
        evidence: ["guess"],
        confidence: 0.4,
        citations: ["https://developer.mozilla.org/"],
        modelInvoked: true
      },
      correct: false,
      hasDiscriminatingEvidence: false,
      gateLatencyMs: 100
    }
  ];

  it("computes gate hit rate and median latency", () => {
    expect(computeGateHitRate(sampleRuns)).toBe(0.25);
    expect(computeMedianLatencyMs(sampleRuns)).toBe(15);
  });

  it("computes pass^k strictly (all k repeated runs must pass)", () => {
    expect(
      computePassPowK([
        [true, true, true],
        [true, false, true],
        [true, true, true]
      ])
    ).toBeCloseTo(2 / 3);
  });

  it("stratifies metrics per error class with negative-window false positive rate", () => {
    const metrics = computeStratifiedMetrics(sampleRuns);
    expect(metrics).toHaveLength(2);

    const neg = metrics.find((m) => m.errorClass === "NEGATIVE");
    expect(neg?.negativeWindowFalsePositiveRate).toBe(0.5);
    expect(neg?.abstentionRate).toBe(0.5);

    const r1 = metrics.find((m) => m.errorClass === "R1");
    expect(r1?.negativeWindowFalsePositiveRate).toBeNull();
    expect(r1?.accuracy).toBe(1);
    expect(r1?.abstentionRate).toBe(0.5);
    expect(r1?.evidenceClosureRate).toBe(1);
  });
});
