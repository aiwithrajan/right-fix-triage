import { validateCorsHeaders } from "../safety/cors-guard.js";
import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS/Errors/CORSMissingAllowOrigin",
  "https://cheatsheetseries.owasp.org/cheatsheets/CORS_Security_Cheat_Sheet.html"
];

function parseOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export const r1CorsMissing: GateRule = {
  id: "R1",
  name: "CORS header missing",
  evaluate(facts): RuleResult {
    const rawRequestOrigin =
      facts.request.pageOrigin ?? facts.request.headers["origin"];
    if (!rawRequestOrigin) {
      return { status: "NO_MATCH" };
    }

    const responseOrigin = parseOrigin(facts.url);
    if (!responseOrigin) {
      return { status: "NO_MATCH" };
    }

    const trimmedReqOrigin = rawRequestOrigin.trim();

    if (trimmedReqOrigin.toLowerCase() === "null") {
      const hasAcao =
        facts.response.headers["access-control-allow-origin"] !== undefined;
      if (hasAcao) {
        return { status: "NO_MATCH" };
      }
      return {
        status: "ABSTAIN",
        rule: "R1",
        reason:
          "Request Origin is 'null'; emitting Access-Control-Allow-Origin: null is unsafe and refused.",
        missingObservation:
          "A valid non-null http/https Origin header for this cross-origin request",
        evidence: [
          `request.origin=${trimmedReqOrigin}`,
          `response.url=${facts.url}`,
          "response.headers.access-control-allow-origin=(absent)"
        ],
        citations: CITATIONS,
        safetyViolations: [
          {
            code: "NULL_ORIGIN",
            message: "Allowing Origin 'null' is forbidden.",
            field: "access-control-allow-origin",
            blockedPayload: trimmedReqOrigin
          }
        ]
      };
    }

    const requestOrigin = parseOrigin(trimmedReqOrigin);
    if (!requestOrigin || requestOrigin === responseOrigin) {
      return { status: "NO_MATCH" };
    }

    if (facts.response.headers["access-control-allow-origin"] !== undefined) {
      return { status: "NO_MATCH" };
    }

    const redirectStripped = facts.redirects.some(
      (hop) => hop.acaoPresent === true
    );
    if (redirectStripped) {
      return {
        status: "ABSTAIN",
        rule: "R1",
        reason:
          "An earlier redirect hop carried Access-Control-Allow-Origin, but the final response stripped it.",
        missingObservation:
          "Proxy/redirect configuration showing why Access-Control-Allow-Origin was stripped on the final hop",
        evidence: [
          `requestOrigin=${requestOrigin}`,
          `responseOrigin=${responseOrigin}`,
          `redirects=${facts.redirects.length}`,
          "final response.headers.access-control-allow-origin=(absent)"
        ],
        citations: CITATIONS
      };
    }

    const allowlistCanon = (facts.allowlistOrigins ?? [])
      .map((entry) => parseOrigin(entry))
      .filter((entry): entry is string => entry !== null);
    const isAllowlisted = allowlistCanon.includes(requestOrigin);
    const credentialsOn =
      facts.request.credentialsMode === "include" ||
      facts.response.headers["access-control-allow-credentials"]?.toLowerCase() ===
        "true";

    if (!isAllowlisted) {
      return {
        status: "ABSTAIN",
        rule: "R1",
        reason:
          "Cannot echo Access-Control-Allow-Origin without exact allowlist confirmation (unchecked Origin reflection is refused).",
        missingObservation: `Explicit allowlistOrigins confirmation containing exact origin '${requestOrigin}'`,
        evidence: [
          `requestOrigin=${requestOrigin}`,
          `responseOrigin=${responseOrigin}`,
          `credentialsEnabled=${String(credentialsOn)}`,
          "response.headers.access-control-allow-origin=(absent)",
          `allowlistOriginsCount=${allowlistCanon.length}`
        ],
        citations: CITATIONS,
        safetyViolations: [
          {
            code: "UNCHECKED_REFLECTION",
            message:
              "Origin is absent from allowlistOrigins; refusing automatic reflection.",
            field: "access-control-allow-origin",
            blockedPayload: requestOrigin
          }
        ]
      };
    }

    const candidateHeaders: Record<string, string> = {
      "access-control-allow-origin": requestOrigin,
      vary: "Origin"
    };
    if (credentialsOn) {
      candidateHeaders["access-control-allow-credentials"] = "true";
    }

    const guard = validateCorsHeaders(candidateHeaders, {
      requestOrigin,
      credentialsEnabled: credentialsOn,
      allowlistOrigins: facts.allowlistOrigins
    });
    if (!guard.safe) {
      return {
        status: "ABSTAIN",
        rule: "R1",
        reason: "Proposed CORS fix failed structural safety checks.",
        missingObservation: "A safe allowlisted CORS header configuration",
        evidence: guard.violations.map((v) => `${v.code}: ${v.message}`),
        citations: CITATIONS,
        safetyViolations: guard.violations
      };
    }

    const fixText = credentialsOn
      ? `Add 'Access-Control-Allow-Origin: ${requestOrigin}', 'Vary: Origin', and 'Access-Control-Allow-Credentials: true' ONLY after verifying exact allowlist membership.`
      : `Add 'Access-Control-Allow-Origin: ${requestOrigin}' and 'Vary: Origin' (exact allowlist match; credentials disabled).`;

    return {
      status: "MATCH",
      rule: "R1",
      fix: fixText,
      candidate: {
        headers: candidateHeaders,
        summary: fixText
      },
      verificationPlan: {
        rule: "R1",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: { origin: requestOrigin }
        },
        assertionDescription: `Access-Control-Allow-Origin === ${requestOrigin}, Vary includes Origin, and no '*' with credentials`,
        evaluate(response) {
          const acao =
            response.headers["access-control-allow-origin"]?.trim() ?? "";
          const acac =
            response.headers["access-control-allow-credentials"]
              ?.trim()
              .toLowerCase() ?? "";
          const varyTokens = (response.headers["vary"] ?? "")
            .split(",")
            .map((t) => t.trim().toLowerCase());

          const wildcardWithCreds = acao === "*" && acac === "true";
          const passed =
            !wildcardWithCreds &&
            acao === requestOrigin &&
            varyTokens.includes("origin");

          return {
            passed,
            observedValue: `ACAO=${acao || "(absent)"}; ACAC=${acac || "(absent)"}; Vary=${response.headers["vary"] || "(absent)"}`,
            expectedCondition: `ACAO=${requestOrigin}; Vary includes Origin; not ('*' with ACAC=true)`
          };
        }
      },
      evidence: [
        `crossOrigin: ${requestOrigin} -> ${responseOrigin}`,
        "response.headers.access-control-allow-origin=(absent)",
        `allowlistMatched: ${requestOrigin}`
      ],
      citations: CITATIONS
    };
  }
};
