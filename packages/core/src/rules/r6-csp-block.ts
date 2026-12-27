import { validateCspSource } from "../safety/csp-guard.js";
import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP"
];

function extractBlockedOrigin(blockedUri: string): string | null {
  try {
    const parsed = new URL(blockedUri.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export const r6CspBlock: GateRule = {
  id: "R6",
  name: "CSP directive block",
  evaluate(facts): RuleResult {
    const violation = facts.consoleErrors.find(
      (err) => err.cspViolation !== undefined
    )?.cspViolation;

    if (!violation) {
      return { status: "NO_MATCH" };
    }

    const directive = violation.effectiveDirective.trim().toLowerCase();
    const blockedUri = violation.blockedUri.trim();
    const blockedLower = blockedUri.toLowerCase();

    if (
      blockedLower === "inline" ||
      blockedLower === "eval" ||
      blockedLower === "wasm-eval" ||
      blockedLower.includes("unsafe-inline") ||
      blockedLower.includes("unsafe-eval")
    ) {
      const unsafeToken =
        blockedLower === "eval" || blockedLower.includes("unsafe-eval")
          ? "'unsafe-eval'"
          : blockedLower === "wasm-eval"
            ? "'wasm-unsafe-eval'"
            : "'unsafe-inline'";
      const check = validateCspSource(directive, unsafeToken);
      return {
        status: "ABSTAIN",
        rule: "R6",
        reason: `CSP violation on '${directive}' appears to require ${unsafeToken}, which weakens policy and is refused.`,
        missingObservation:
          "Nonce/hash source or external script URL that resolves the violation without weakening CSP",
        evidence: [
          `directive=${directive}`,
          `blockedUri=${blockedUri}`
        ],
        citations: CITATIONS,
        safetyViolations: check.violations
      };
    }

    const origin = extractBlockedOrigin(blockedUri);
    if (!origin) {
      return {
        status: "ABSTAIN",
        rule: "R6",
        reason: `CSP blocked '${blockedUri}' on '${directive}', which does not resolve to an exact http/https origin.`,
        missingObservation:
          "Specific http/https origin (not scheme wildcard or data:/blob:) for the blocked resource",
        evidence: [`directive=${directive}`, `blockedUri=${blockedUri}`],
        citations: CITATIONS
      };
    }

    const safety = validateCspSource(directive, origin);
    if (!safety.safe) {
      return {
        status: "ABSTAIN",
        rule: "R6",
        reason: "Proposed CSP source failed structural safety validation.",
        missingObservation: "A safe exact source origin for the CSP directive",
        evidence: safety.violations.map((v) => `${v.code}: ${v.message}`),
        citations: CITATIONS,
        safetyViolations: safety.violations
      };
    }

    const fixText = `Add exact source '${origin}' to the '${directive}' Content-Security-Policy directive.`;

    return {
      status: "MATCH",
      rule: "R6",
      fix: fixText,
      candidate: {
        cspDirective: { directive, addedSource: origin },
        summary: fixText
      },
      verificationPlan: {
        rule: "R6",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `No CSP violation for '${directive}' blocking '${blockedUri}'`,
        evaluate(_response, consoleErrors) {
          const stillBlocked = consoleErrors.some(
            (e) =>
              e.cspViolation?.effectiveDirective.trim().toLowerCase() ===
                directive && e.cspViolation.blockedUri.trim() === blockedUri
          );
          return {
            passed: !stillBlocked,
            observedValue: stillBlocked
              ? `CSP violation still present for ${directive} -> ${blockedUri}`
              : "No matching CSP violation",
            expectedCondition: `Zero CSP violations for ${directive} -> ${blockedUri}`
          };
        }
      },
      evidence: [`directive=${directive}`, `blockedOrigin=${origin}`],
      citations: CITATIONS
    };
  }
};
