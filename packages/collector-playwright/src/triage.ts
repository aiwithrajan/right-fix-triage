import {
  evaluateGate,
  finalizeVerdict,
  type Facts,
  type GateEvaluation,
  type Receipt,
  type Verdict
} from "@right-fix-triage/core";
import {
  PlaywrightFactsCollector,
  type ExtendedCaptureOptions
} from "./collector.js";
import { PlaywrightVerifier } from "./replayer.js";

export interface TriageResult {
  facts: Facts;
  evaluation: GateEvaluation;
  receipt?: Receipt;
  verdict: Verdict;
}

export async function runTriageOnce(
  options: ExtendedCaptureOptions,
  deps: {
    collector: PlaywrightFactsCollector;
    verifier: PlaywrightVerifier;
  }
): Promise<TriageResult> {
  const facts = await deps.collector.collect(options);
  const evaluation = evaluateGate(facts);

  if (evaluation.outcome === "MATCHED") {
    const receipt = await deps.verifier.replay(evaluation.verificationPlan, {
      allowlistOrigins: facts.allowlistOrigins,
      credentialsEnabled:
        facts.request.credentialsMode === "include" ||
        facts.response.headers["access-control-allow-credentials"]?.toLowerCase() ===
          "true",
      timeoutMs: options.timeoutMs
    });
    const verdict = finalizeVerdict(evaluation, receipt);
    return { facts, evaluation, receipt, verdict };
  }

  const verdict = finalizeVerdict(evaluation);
  return { facts, evaluation, verdict };
}
