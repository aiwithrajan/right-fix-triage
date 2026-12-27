import { validateCandidateFix } from "../safety/index.js";
import { normalizeFacts, type Facts } from "../schemas/facts.js";
import {
  VerdictSchema,
  type Receipt,
  type Verdict
} from "../schemas/verdict.js";
import { r1CorsMissing } from "./r1-cors-missing.js";
import { r2RedirectUri } from "./r2-redirect-uri.js";
import { r3Preflight } from "./r3-preflight.js";
import { r4SpaShell404 } from "./r4-spa-shell-404.js";
import { r5MissingEnv } from "./r5-missing-env.js";
import { r6CspBlock } from "./r6-csp-block.js";
import { r7MixedContent } from "./r7-mixed-content.js";
import { r8CookieSameSite } from "./r8-cookie-samesite.js";
import { r9ChromeLna } from "./r9-chrome-lna.js";
import type { GateEvaluation, GateRule } from "./types.js";

export * from "./types.js";
export {
  r1CorsMissing,
  r2RedirectUri,
  r3Preflight,
  r4SpaShell404,
  r5MissingEnv,
  r6CspBlock,
  r7MixedContent,
  r8CookieSameSite,
  r9ChromeLna
};

export const DEFAULT_RULES: readonly GateRule[] = [
  r3Preflight,
  r1CorsMissing,
  r2RedirectUri,
  r4SpaShell404,
  r5MissingEnv,
  r6CspBlock,
  r7MixedContent,
  r8CookieSameSite,
  r9ChromeLna
];

function isQuietWindow(facts: Facts): boolean {
  const statusOk = facts.response.status >= 200 && facts.response.status < 300;
  const noConsoleErrors = facts.consoleErrors.length === 0;
  const noOAuthError = !facts.oauthContext?.sentRedirectUri;
  const noPreflightProblem = facts.preflight === undefined;
  return statusOk && noConsoleErrors && noOAuthError && noPreflightProblem;
}

export function evaluateGate(
  rawFacts: Facts,
  rules: readonly GateRule[] = DEFAULT_RULES
): GateEvaluation {
  const start = performance.now();
  const facts = normalizeFacts(rawFacts);

  for (const rule of rules) {
    const result = rule.evaluate(facts);

    if (result.status === "ABSTAIN") {
      const verdict = VerdictSchema.parse({
        kind: "ABSTAIN",
        reason: result.reason,
        missingObservation: result.missingObservation,
        candidateRule: result.rule,
        safetyViolations: result.safetyViolations,
        modelInvoked: false
      });
      return {
        outcome: "ABSTAIN",
        verdict: verdict as Extract<Verdict, { kind: "ABSTAIN" }>,
        evidence: result.evidence,
        citations: result.citations,
        modelInvoked: false,
        gateLatencyMs: Math.max(0, performance.now() - start)
      };
    }

    if (result.status === "MATCH") {
      const safety = validateCandidateFix(result.candidate, facts);
      if (!safety.safe) {
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason: "Candidate fix blocked by structural safety guard (FR-5).",
          missingObservation:
            "A safe fix configuration that passes CORS/CSP hard blocks",
          candidateRule: result.rule,
          safetyViolations: safety.violations,
          modelInvoked: false
        });
        return {
          outcome: "ABSTAIN",
          verdict: verdict as Extract<Verdict, { kind: "ABSTAIN" }>,
          evidence: result.evidence,
          citations: result.citations,
          modelInvoked: false,
          gateLatencyMs: Math.max(0, performance.now() - start)
        };
      }

      return {
        outcome: "MATCHED",
        rule: result.rule,
        fix: result.fix,
        candidate: result.candidate,
        verificationPlan: result.verificationPlan,
        evidence: result.evidence,
        citations: result.citations,
        modelInvoked: false,
        gateLatencyMs: Math.max(0, performance.now() - start)
      };
    }
  }

  if (isQuietWindow(facts)) {
    const verdict = VerdictSchema.parse({
      kind: "ABSTAIN",
      reason: "No verifiable defect observed (quiet window).",
      missingObservation:
        "A failing HTTP status, console error, CORS failure, or OAuth mismatch signal",
      modelInvoked: false
    });
    return {
      outcome: "ABSTAIN",
      verdict: verdict as Extract<Verdict, { kind: "ABSTAIN" }>,
      evidence: [`status=${facts.response.status}`, "consoleErrors=0"],
      citations: [],
      modelInvoked: false,
      gateLatencyMs: Math.max(0, performance.now() - start)
    };
  }

  return {
    outcome: "NO_MATCH",
    modelInvoked: false,
    gateLatencyMs: Math.max(0, performance.now() - start)
  };
}

export function finalizeVerdict(
  evaluation: GateEvaluation,
  receipt?: Receipt
): Verdict {
  if (evaluation.outcome === "ABSTAIN") {
    return VerdictSchema.parse(evaluation.verdict);
  }

  if (evaluation.outcome === "NO_MATCH") {
    return VerdictSchema.parse({
      kind: "ABSTAIN",
      reason: "No deterministic gate rule matched the observed signals.",
      missingObservation:
        "Unambiguous rule-level signal (or P1 hypothesis loop enabled with tool access)",
      modelInvoked: false
    });
  }

  if (!receipt || !receipt.replayed) {
    return VerdictSchema.parse({
      kind: "ABSTAIN",
      reason:
        "Rule matched, but fix is not yet verified by a replayed request (FR-3).",
      missingObservation: `Passing replay verification receipt for: ${evaluation.verificationPlan.assertionDescription}`,
      candidateRule: evaluation.rule,
      proposedFix: evaluation.fix,
      receipt,
      modelInvoked: false
    });
  }

  if (receipt.safetyCheckPassed === false) {
    return VerdictSchema.parse({
      kind: "ABSTAIN",
      reason:
        "Rule matched, but verification receipt failed structural safety checks (FR-5).",
      missingObservation: "A safe replayed response passing CORS/CSP hard blocks",
      candidateRule: evaluation.rule,
      receipt,
      modelInvoked: false
    });
  }

  if (!receipt.passed) {
    return VerdictSchema.parse({
      kind: "ABSTAIN",
      reason:
        "Verification replay failed; demoting SETTLED to ABSTAIN until the assertion passes (FR-3).",
      missingObservation: `Passing replay assertion: ${receipt.assertion}`,
      candidateRule: evaluation.rule,
      proposedFix: evaluation.fix,
      receipt,
      modelInvoked: false
    });
  }

  return VerdictSchema.parse({
    kind: "SETTLED",
    rule: evaluation.rule,
    fix: evaluation.fix,
    receipt,
    citations: evaluation.citations,
    modelInvoked: false
  });
}
