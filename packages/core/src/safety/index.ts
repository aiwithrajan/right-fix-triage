import type { Facts } from "../schemas/facts.js";
import type { SafetyViolation } from "../schemas/verdict.js";
import {
  validateCorsFixText,
  validateCorsHeaders,
  type SafetyCheckResult
} from "./cors-guard.js";
import { validateCspSource } from "./csp-guard.js";

export * from "./cors-guard.js";
export * from "./csp-guard.js";

export interface CandidateFix {
  headers?: Record<string, string>;
  cspDirective?: {
    directive: string;
    addedSource: string;
  };
  summary: string;
}

export function validateCandidateFix(
  candidate: CandidateFix,
  facts: Facts
): SafetyCheckResult {
  const violations: SafetyViolation[] = [];

  if (candidate.headers) {
    const corsResult = validateCorsHeaders(candidate.headers, {
      requestOrigin: facts.request.pageOrigin ?? facts.request.headers["origin"],
      credentialsEnabled:
        facts.request.credentialsMode === "include" ||
        facts.response.headers["access-control-allow-credentials"]?.toLowerCase() ===
          "true",
      allowlistOrigins: facts.allowlistOrigins
    });
    violations.push(...corsResult.violations);
  }

  const textResult = validateCorsFixText(candidate.summary);
  violations.push(...textResult.violations);

  if (candidate.cspDirective) {
    const cspResult = validateCspSource(
      candidate.cspDirective.directive,
      candidate.cspDirective.addedSource
    );
    violations.push(...cspResult.violations);
  }

  return {
    safe: violations.length === 0,
    violations
  };
}
