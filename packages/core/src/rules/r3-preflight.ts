import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS"
];

function parseList(raw: string | undefined, mode: "upper" | "lower"): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) =>
      mode === "upper" ? item.trim().toUpperCase() : item.trim().toLowerCase()
    )
    .filter(Boolean);
}

export const r3Preflight: GateRule = {
  id: "R3",
  name: "CORS preflight failure",
  evaluate(facts): RuleResult {
    const pf = facts.preflight;
    if (!pf) {
      return { status: "NO_MATCH" };
    }

    if (pf.servedFromCache === true) {
      return {
        status: "ABSTAIN",
        rule: "R3",
        reason:
          "Preflight OPTIONS response was served from cache and cannot be attributed reliably to live server config.",
        missingObservation: "Uncached OPTIONS preflight response headers from origin",
        evidence: [`preflight.status=${pf.status}`, "preflight.servedFromCache=true"],
        citations: CITATIONS
      };
    }

    if (pf.interceptedByProxy === true) {
      return {
        status: "ABSTAIN",
        rule: "R3",
        reason:
          "Preflight OPTIONS request was intercepted by an intermediary proxy whose config is not observable.",
        missingObservation:
          "Origin OPTIONS preflight response bypassing the intercepting proxy",
        evidence: [
          `preflight.status=${pf.status}`,
          "preflight.interceptedByProxy=true"
        ],
        citations: CITATIONS
      };
    }

    const credsOn =
      facts.request.credentialsMode === "include" ||
      pf.headers["access-control-allow-credentials"]?.toLowerCase() === "true";

    const allowedMethods = parseList(
      pf.headers["access-control-allow-methods"],
      "upper"
    );
    const allowedHeaders = parseList(
      pf.headers["access-control-allow-headers"],
      "lower"
    );

    const methodAllowed =
      allowedMethods.includes(pf.requestMethod) ||
      (!credsOn && allowedMethods.includes("*"));

    const missingHeaders = pf.requestHeaders.filter(
      (hdr) =>
        !(
          allowedHeaders.includes(hdr) ||
          (!credsOn && allowedHeaders.includes("*"))
        )
    );

    const statusOk = pf.status >= 200 && pf.status < 300;
    if (statusOk && methodAllowed && missingHeaders.length === 0) {
      return { status: "NO_MATCH" };
    }

    const parts: string[] = [];
    if (!methodAllowed) {
      parts.push(`Add '${pf.requestMethod}' to Access-Control-Allow-Methods`);
    }
    if (missingHeaders.length > 0) {
      parts.push(
        `Add '${missingHeaders.join(", ")}' to Access-Control-Allow-Headers`
      );
    }
    if (!statusOk && parts.length === 0) {
      parts.push(`Return 204/200 for OPTIONS preflight (currently ${pf.status})`);
    }
    const fixText = `${parts.join("; ")}.`;

    const requiredMethod = pf.requestMethod;
    const requiredHeaders = [...pf.requestHeaders];

    return {
      status: "MATCH",
      rule: "R3",
      fix: fixText,
      candidate: {
        summary: fixText
      },
      verificationPlan: {
        rule: "R3",
        request: {
          method: "OPTIONS",
          url: facts.url,
          headers: {
            "access-control-request-method": requiredMethod,
            ...(requiredHeaders.length > 0
              ? { "access-control-request-headers": requiredHeaders.join(", ") }
              : {})
          }
        },
        assertionDescription: `OPTIONS preflight allows method ${requiredMethod} and headers [${requiredHeaders.join(", ")}]`,
        evaluate(response) {
          const methods = parseList(
            response.headers["access-control-allow-methods"],
            "upper"
          );
          const headers = parseList(
            response.headers["access-control-allow-headers"],
            "lower"
          );
          const responseCreds =
            response.headers["access-control-allow-credentials"]?.toLowerCase() ===
            "true";
          const okStatus = response.status >= 200 && response.status < 300;
          const okMethod =
            methods.includes(requiredMethod) ||
            (!responseCreds && methods.includes("*"));
          const okHeaders = requiredHeaders.every(
            (h) => headers.includes(h) || (!responseCreds && headers.includes("*"))
          );

          return {
            passed: okStatus && okMethod && okHeaders,
            observedValue: `status=${response.status}; Allow-Methods=${methods.join(",") || "(absent)"}; Allow-Headers=${headers.join(",") || "(absent)"}`,
            expectedCondition: `status 2xx; Allow-Methods includes ${requiredMethod}; Allow-Headers includes [${requiredHeaders.join(", ")}]`
          };
        }
      },
      evidence: [
        `preflight.status=${pf.status}`,
        `methodAllowed=${String(methodAllowed)} (${requiredMethod})`,
        `missingHeaders=[${missingHeaders.join(", ")}]`
      ],
      citations: CITATIONS
    };
  }
};
