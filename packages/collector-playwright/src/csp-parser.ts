import type { CspViolation } from "@right-fix-triage/core";

/**
 * Parses standard Chromium/W3C CSP console error messages into structured data
 * so Rule R6 can evaluate them deterministically without an LLM.
 */
export function parseCspConsoleMessage(text: string): CspViolation | undefined {
  const inlineMatch =
    /(?:Refused to (?:execute|apply) inline|Executing inline|Applying inline) (?:script|style|event handler)[\s\S]*?directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (inlineMatch?.[1]) {
    const policy = inlineMatch[1].trim();
    const directive = policy.split(/\s+/)[0]?.toLowerCase() ?? "default-src";
    return {
      effectiveDirective: directive,
      blockedUri: "inline",
      policy
    };
  }

  const evalMatch =
    /(?:Refused to evaluate|Evaluating) a string as JavaScript[\s\S]*?directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (evalMatch?.[1]) {
    const policy = evalMatch[1].trim();
    const directive = policy.split(/\s+/)[0]?.toLowerCase() ?? "script-src";
    return {
      effectiveDirective: directive,
      blockedUri: "eval",
      policy
    };
  }

  // Prefer the explicit effective directive reported by Chromium when falling back
  const fallbackNote =
    /Note that '([^']+)' was not explicitly set/i.exec(text);

  // Supports both legacy ("Refused to load ... because it violates")
  // and modern Chromium ("Loading ... violates ... The action has been blocked.")
  const resourceMatch =
    /(?:Refused to (?:load|connect to|frame)|Loading|Connecting to|Framing) [a-z -]*?'([^']+)' (?:because it )?violates (?:the following )?Content Security Policy directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (resourceMatch?.[1] && resourceMatch[2]) {
    const blockedUri = resourceMatch[1].trim();
    const policy = resourceMatch[2].trim();
    const policyDirective =
      policy.split(/\s+/)[0]?.toLowerCase() ?? "default-src";
    const effectiveDirective = fallbackNote?.[1]
      ? fallbackNote[1].trim().toLowerCase()
      : policyDirective;
    return {
      effectiveDirective,
      blockedUri,
      policy
    };
  }

  return undefined;
}
