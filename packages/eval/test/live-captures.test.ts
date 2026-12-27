import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadScenarios, runEvaluation } from "../src/runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const liveCapturesPath = path.resolve(
  __dirname,
  "../fixtures/live-captures.json"
);

describe("Real Playwright / Live-Site Captures Slice", () => {
  it("evaluates 15 real captured Facts (10 live public sites + 5 Chromium faults) with 0% quiet-window FP", () => {
    const scenarios = loadScenarios(liveCapturesPath);
    expect(scenarios).toHaveLength(15);
    expect(scenarios.filter((s) => s.isNegativeWindow)).toHaveLength(10);

    const report = runEvaluation(scenarios, 3);
    expect(report.failures).toEqual([]);
    expect(report.negativeWindowFalsePositiveRate).toBe(0);
    expect(report.passPowK).toBe(1);
    for (const row of report.perClass) {
      expect(row.accuracy).toBe(1);
      expect(row.evidenceClosureRate).toBe(1);
    }
  });
});
