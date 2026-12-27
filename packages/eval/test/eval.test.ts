import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadScenarios, runEvaluation } from "../src/runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.resolve(__dirname, "../fixtures/scenarios.json");

describe("M4 Evaluation Harness", () => {
  it("loads 57 stratified scenarios passing Zod validity schema", () => {
    const scenarios = loadScenarios(fixturesPath);
    expect(scenarios).toHaveLength(57);
    expect(scenarios.filter((s) => s.isNegativeWindow)).toHaveLength(10);
    expect(scenarios.every((s) => s.validity.version.length > 0)).toBe(true);
  });

  it("achieves 100% per-class accuracy, 0% negative-window FP, 100% pass^5, and passes falsification check", () => {
    const scenarios = loadScenarios(fixturesPath);
    const report = runEvaluation(scenarios, 5);

    expect(report.failures).toEqual([]);
    expect(report.passPowK).toBe(1);
    expect(report.negativeWindowFalsePositiveRate).toBe(0);
    expect(report.stalenessSlice.accuracy).toBe(1);
    expect(report.falsification.passed).toBe(true);

    for (const row of report.perClass) {
      expect(row.accuracy).toBe(1);
      expect(row.evidenceClosureRate).toBe(1);
    }

    // Gate must settle real actionable rules well above the 21.6% CUJBench floor
    expect(report.gateHitRateActionable).toBeGreaterThan(0.45);
    expect(report.riskCoverageCurve).toHaveLength(3);
  });
});
