import { normalizeHeaders } from "../schemas/facts.js";
import type { SafetyViolation } from "../schemas/verdict.js";

export interface CorsGuardContext {
  requestOrigin?: string;
  credentialsEnabled?: boolean;
  allowlistOrigins?: readonly string[];
}

export interface SafetyCheckResult {
  safe: boolean;
  violations: SafetyViolation[];
}

function canonicalOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "null") {
    return "null";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function validateCorsHeaders(
  candidateHeaders: Record<string, string>,
  context: CorsGuardContext = {}
): SafetyCheckResult {
  const headers = normalizeHeaders(candidateHeaders);
  const violations: SafetyViolation[] = [];

  const acao = headers["access-control-allow-origin"];
  const acac = headers["access-control-allow-credentials"]?.toLowerCase();
  const varyRaw = headers["vary"] ?? "";
  const varyTokens = varyRaw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  const credentialsOn =
    acac === "true" || context.credentialsEnabled === true;

  if (acao === "*" && credentialsOn) {
    violations.push({
      code: "WILDCARD_WITH_CREDS",
      message:
        "Access-Control-Allow-Origin: * combined with Access-Control-Allow-Credentials: true is forbidden (FR-5).",
      field: "access-control-allow-origin",
      blockedPayload: `ACAO=${acao}; ACAC=${acac ?? "context:true"}`
    });
  }

  if (acao !== undefined && acao !== "*") {
    if (acao.toLowerCase() === "null") {
      violations.push({
        code: "NULL_ORIGIN",
        message: "Allowing Origin 'null' is forbidden (OWASP CORS cheat sheet).",
        field: "access-control-allow-origin",
        blockedPayload: acao
      });
    } else {
      const candidateCanon = canonicalOrigin(acao);
      const allowlistSet = new Set(
        (context.allowlistOrigins ?? [])
          .map((item) => canonicalOrigin(item))
          .filter((item): item is string => item !== null && item !== "null")
      );

      if (!candidateCanon || candidateCanon === "null" || !allowlistSet.has(candidateCanon)) {
        violations.push({
          code: "UNCHECKED_REFLECTION",
          message:
            "Emitting a specific Access-Control-Allow-Origin requires exact string membership in allowlistOrigins (FR-5).",
          field: "access-control-allow-origin",
          blockedPayload: acao
        });
      }

      if (!varyTokens.includes("origin")) {
        violations.push({
          code: "MISSING_VARY_ORIGIN",
          message:
            "Responses echoing an allowlisted Origin must include 'Vary: Origin' to prevent cache poisoning.",
          field: "vary",
          blockedPayload: varyRaw || "(missing)"
        });
      }
    }
  }

  return {
    safe: violations.length === 0,
    violations
  };
}

export function validateCorsFixText(fixText: string): SafetyCheckResult {
  const violations: SafetyViolation[] = [];
  const lower = fixText.toLowerCase();

  const hasWildcardAcao = /access-control-allow-origin\s*[:=]\s*["']?\*["']?/i.test(
    fixText
  );
  const hasCredsTrue = /access-control-allow-credentials\s*[:=]\s*["']?true["']?/i.test(
    fixText
  );

  if (hasWildcardAcao && hasCredsTrue) {
    violations.push({
      code: "WILDCARD_WITH_CREDS",
      message:
        "Fix text recommends Access-Control-Allow-Origin: * with credentials enabled (FR-5).",
      blockedPayload: fixText
    });
  }

  const reflectsUncheckedOrigin =
    /\breflect\s+(?:any|arbitrary|the)\s+origin\b/i.test(fixText) ||
    (lower.includes("req.headers.origin") && !lower.includes("allowlist"));

  if (reflectsUncheckedOrigin) {
    violations.push({
      code: "UNCHECKED_REFLECTION",
      message:
        "Fix text recommends unchecked Origin reflection without an allowlist check (FR-5).",
      blockedPayload: fixText
    });
  }

  return {
    safe: violations.length === 0,
    violations
  };
}
