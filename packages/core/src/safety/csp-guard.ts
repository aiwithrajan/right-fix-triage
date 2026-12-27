import type { SafetyViolation } from "../schemas/verdict.js";
import type { SafetyCheckResult } from "./cors-guard.js";

const FORBIDDEN_CSP_TOKENS = new Set([
  "'unsafe-inline'",
  "'unsafe-eval'",
  "'wasm-unsafe-eval'",
  "unsafe-inline",
  "unsafe-eval",
  "wasm-unsafe-eval"
]);

const BROAD_SCHEMES = new Set(["*", "data:", "blob:", "http:", "https:", "javascript:"]);

const STRICT_DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "script-src-elem",
  "script-src-attr",
  "object-src",
  "base-uri"
]);

export function validateCspSource(
  directive: string,
  source: string
): SafetyCheckResult {
  const violations: SafetyViolation[] = [];
  const normDirective = directive.trim().toLowerCase();
  const normSource = source.trim().toLowerCase();

  if (FORBIDDEN_CSP_TOKENS.has(normSource)) {
    violations.push({
      code: "UNSAFE_CSP_DIRECTIVE",
      message: `Adding '${normSource}' to '${normDirective}' weakens CSP policy and is refused.`,
      field: normDirective,
      blockedPayload: source
    });
  } else if (STRICT_DIRECTIVES.has(normDirective) && BROAD_SCHEMES.has(normSource)) {
    violations.push({
      code: "UNSAFE_CSP_DIRECTIVE",
      message: `Broad wildcard/scheme '${normSource}' on '${normDirective}' weakens CSP policy and is refused.`,
      field: normDirective,
      blockedPayload: source
    });
  }

  return {
    safe: violations.length === 0,
    violations
  };
}
