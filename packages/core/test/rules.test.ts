import { describe, expect, it } from "vitest";
import {
  evaluateGate,
  finalizeVerdict,
  type GateEvaluation,
  type GateRule
} from "../src/rules/index.js";
import type { Facts } from "../src/schemas/facts.js";

function stripVolatile(evaluation: GateEvaluation): Record<string, unknown> {
  const { gateLatencyMs: _omit, ...rest } = evaluation;
  return rest;
}

function baseFacts(overrides: Partial<Facts> = {}): Facts {
  return {
    url: "https://api.example.com/v1/profile",
    request: { method: "GET", headers: {} },
    response: { status: 200, mime: "application/json", headers: {} },
    redirects: [],
    consoleErrors: [],
    ...overrides
  };
}

describe("Gate Engine — R1 through R6", () => {
  it("R1: matches allowlisted cross-origin request missing ACAO and verifies replay", () => {
    const facts = baseFacts({
      request: {
        method: "GET",
        headers: { Origin: "https://app.example.com" },
        credentialsMode: "include"
      },
      allowlistOrigins: ["https://app.example.com"]
    });

    const evalResult = evaluateGate(facts);
    expect(evalResult.outcome).toBe("MATCHED");
    if (evalResult.outcome !== "MATCHED") return;
    expect(evalResult.rule).toBe("R1");
    expect(evalResult.modelInvoked).toBe(false);

    // Passing replay -> SETTLED
    const passCheck = evalResult.verificationPlan.evaluate(
      {
        status: 200,
        mime: "application/json",
        headers: {
          "access-control-allow-origin": "https://app.example.com",
          "access-control-allow-credentials": "true",
          vary: "Origin"
        }
      },
      []
    );
    expect(passCheck.passed).toBe(true);

    const settled = finalizeVerdict(evalResult, {
      replayed: true,
      assertion: evalResult.verificationPlan.assertionDescription,
      passed: passCheck.passed,
      safetyCheckPassed: true
    });
    expect(settled.kind).toBe("SETTLED");
    expect(settled.modelInvoked).toBe(false);

    // Failing replay -> demoted to ABSTAIN
    const demoted = finalizeVerdict(evalResult, {
      replayed: true,
      assertion: evalResult.verificationPlan.assertionDescription,
      passed: false,
      safetyCheckPassed: true
    });
    expect(demoted.kind).toBe("ABSTAIN");
    if (demoted.kind === "ABSTAIN") {
      expect(demoted.candidateRule).toBe("R1");
      expect(demoted.proposedFix).toBeDefined();
      expect(demoted.missingObservation).toContain("Passing replay assertion");
    }

    // No receipt yet -> ABSTAIN
    const unverified = finalizeVerdict(evalResult);
    expect(unverified.kind).toBe("ABSTAIN");

    expect(stripVolatile(evalResult)).toMatchSnapshot();
  });

  it("R1: refuses when Origin is 'null', redirect stripped ACAO, or allowlist missing", () => {
    const nullOrigin = evaluateGate(
      baseFacts({
        request: { method: "GET", headers: { origin: "null" } }
      })
    );
    expect(nullOrigin.outcome).toBe("ABSTAIN");
    if (nullOrigin.outcome === "ABSTAIN") {
      expect(nullOrigin.verdict.safetyViolations?.[0]?.code).toBe("NULL_ORIGIN");
    }

    const stripped = evaluateGate(
      baseFacts({
        request: {
          method: "GET",
          headers: { origin: "https://app.example.com" }
        },
        redirects: [
          {
            from: "https://api.example.com/old",
            to: "https://api.example.com/v1/profile",
            status: 302,
            acaoPresent: true
          }
        ],
        allowlistOrigins: ["https://app.example.com"]
      })
    );
    expect(stripped.outcome).toBe("ABSTAIN");
    if (stripped.outcome === "ABSTAIN") {
      expect(stripped.verdict.candidateRule).toBe("R1");
    }

    const noAllowlist = evaluateGate(
      baseFacts({
        request: {
          method: "GET",
          headers: { origin: "https://app.example.com" }
        }
      })
    );
    expect(noAllowlist.outcome).toBe("ABSTAIN");
    if (noAllowlist.outcome === "ABSTAIN") {
      expect(noAllowlist.verdict.safetyViolations?.[0]?.code).toBe(
        "UNCHECKED_REFLECTION"
      );
    }
  });

  it("R2: detects trailing-slash mismatch byte-for-byte and abstains when registered list is hidden", () => {
    const match = evaluateGate(
      baseFacts({
        url: "https://accounts.example.com/oauth?error=redirect_uri_mismatch",
        response: {
          status: 400,
          mime: "text/html",
          headers: {},
          bodySnippet: "Error: redirect_uri_mismatch"
        },
        oauthContext: {
          sentRedirectUri: "https://app.example.com/callback/",
          registeredRedirectUris: ["https://app.example.com/callback"]
        }
      })
    );
    expect(match.outcome).toBe("MATCHED");
    if (match.outcome === "MATCHED") {
      expect(match.rule).toBe("R2");
      expect(match.fix).toContain("Extra trailing slash");
    }

    const abstain = evaluateGate(
      baseFacts({
        url: "https://accounts.example.com/oauth?error=redirect_uri_mismatch",
        oauthContext: {
          sentRedirectUri: "https://app.example.com/callback"
        }
      })
    );
    expect(abstain.outcome).toBe("ABSTAIN");
    if (abstain.outcome === "ABSTAIN") {
      expect(abstain.verdict.missingObservation).toContain(
        "authorized redirect URI list"
      );
    }

    expect(stripVolatile(match)).toMatchSnapshot();
  });

  it("R3: matches missing preflight method/header and refuses when cached or proxied", () => {
    const match = evaluateGate(
      baseFacts({
        preflight: {
          status: 204,
          requestMethod: "DELETE",
          requestHeaders: ["x-api-key"],
          headers: {
            "access-control-allow-methods": "GET, POST",
            "access-control-allow-headers": "content-type"
          }
        }
      })
    );
    expect(match.outcome).toBe("MATCHED");
    if (match.outcome === "MATCHED") {
      expect(match.rule).toBe("R3");
      expect(match.fix).toContain("DELETE");
      expect(match.fix).toContain("x-api-key");
      expect(
        match.verificationPlan.evaluate(
          {
            status: 204,
            mime: "",
            headers: {
              "access-control-allow-methods": "GET, POST, DELETE",
              "access-control-allow-headers": "content-type, x-api-key"
            }
          },
          []
        ).passed
      ).toBe(true);
    }

    const cached = evaluateGate(
      baseFacts({
        preflight: {
          status: 204,
          requestMethod: "DELETE",
          requestHeaders: [],
          headers: {},
          servedFromCache: true
        }
      })
    );
    expect(cached.outcome).toBe("ABSTAIN");
    if (cached.outcome === "ABSTAIN") {
      expect(cached.verdict.candidateRule).toBe("R3");
    }

    expect(stripVolatile(match)).toMatchSnapshot();
  });

  it("R4: matches 200 text/html SPA shell returned for static asset or /api/ path", () => {
    const assetMatch = evaluateGate(
      baseFacts({
        url: "https://app.example.com/assets/main.js",
        response: {
          status: 200,
          mime: "text/html; charset=utf-8",
          headers: {},
          bodySnippet: "<!doctype html><html><body><div id=\"root\"></div></body></html>"
        }
      })
    );
    expect(assetMatch.outcome).toBe("MATCHED");
    if (assetMatch.outcome === "MATCHED") {
      expect(assetMatch.rule).toBe("R4");
      expect(
        assetMatch.verificationPlan.evaluate(
          { status: 200, mime: "application/javascript", headers: {} },
          []
        ).passed
      ).toBe(true);
    }

    const apiNoSnippet = evaluateGate(
      baseFacts({
        url: "https://app.example.com/api/users",
        response: { status: 404, mime: "text/html", headers: {} }
      })
    );
    expect(apiNoSnippet.outcome).toBe("ABSTAIN");
    if (apiNoSnippet.outcome === "ABSTAIN") {
      expect(apiNoSnippet.verdict.candidateRule).toBe("R4");
    }

    expect(stripVolatile(assetMatch)).toMatchSnapshot();
  });

  it("R5: matches 500 with source-mapped stack naming env key; refuses unmapped or unnamed", () => {
    const match = evaluateGate(
      baseFacts({
        response: {
          status: 500,
          mime: "application/json",
          headers: {},
          bodySnippet: "Missing required environment variable: DATABASE_URL"
        },
        stack: {
          frames: [{ file: "src/db.ts", line: 12, col: 5 }],
          sourceMapped: true
        }
      })
    );
    expect(match.outcome).toBe("MATCHED");
    if (match.outcome === "MATCHED") {
      expect(match.rule).toBe("R5");
      expect(match.fix).toContain("DATABASE_URL");
    }

    const unmapped = evaluateGate(
      baseFacts({
        response: {
          status: 502,
          mime: "text/plain",
          headers: {},
          bodySnippet: "process.env.STRIPE_SECRET is undefined"
        },
        stack: {
          frames: [{ file: "dist/chunk.js", line: 1, col: 8821 }],
          sourceMapped: false
        }
      })
    );
    expect(unmapped.outcome).toBe("ABSTAIN");
    if (unmapped.outcome === "ABSTAIN") {
      expect(unmapped.verdict.missingObservation).toContain("Source-mapped");
    }

    const generic500 = evaluateGate(
      baseFacts({
        response: {
          status: 500,
          mime: "text/plain",
          headers: {},
          bodySnippet: "upstream connection reset by peer"
        }
      })
    );
    expect(generic500.outcome).toBe("NO_MATCH");

    expect(stripVolatile(match)).toMatchSnapshot();
  });

  it("R6: matches exact http/https CSP source; refuses unsafe-inline", () => {
    const match = evaluateGate(
      baseFacts({
        consoleErrors: [
          {
            text: "Refused to load script from https://cdn.example.com/sdk.js",
            cspViolation: {
              effectiveDirective: "script-src",
              blockedUri: "https://cdn.example.com/sdk.js"
            }
          }
        ]
      })
    );
    expect(match.outcome).toBe("MATCHED");
    if (match.outcome === "MATCHED") {
      expect(match.rule).toBe("R6");
      expect(match.fix).toContain("https://cdn.example.com");
      expect(
        match.verificationPlan.evaluate(
          { status: 200, mime: "text/html", headers: {} },
          []
        ).passed
      ).toBe(true);
    }

    const unsafeInline = evaluateGate(
      baseFacts({
        consoleErrors: [
          {
            text: "Refused to execute inline script",
            cspViolation: {
              effectiveDirective: "script-src",
              blockedUri: "inline"
            }
          }
        ]
      })
    );
    expect(unsafeInline.outcome).toBe("ABSTAIN");
    if (unsafeInline.outcome === "ABSTAIN") {
      expect(unsafeInline.verdict.safetyViolations?.[0]?.code).toBe(
        "UNSAFE_CSP_DIRECTIVE"
      );
    }

    expect(stripVolatile(match)).toMatchSnapshot();
  });

  it("quiet-window guard returns ABSTAIN on healthy 200 responses (negative window)", () => {
    const healthy = evaluateGate(
      baseFacts({
        url: "https://app.example.com/dashboard",
        response: {
          status: 200,
          mime: "text/html",
          headers: {},
          bodySnippet: "<!doctype html><html><body>OK</body></html>"
        }
      })
    );
    expect(healthy.outcome).toBe("ABSTAIN");
    if (healthy.outcome === "ABSTAIN") {
      expect(healthy.verdict.reason).toContain("quiet window");
    }
  });

  it("registry safety net blocks even a rogue rule proposing '*' + credentials", () => {
    const rogueRule: GateRule = {
      id: "R1",
      name: "Rogue unsafe rule",
      evaluate() {
        return {
          status: "MATCH",
          rule: "R1",
          fix: "Set Access-Control-Allow-Origin: * and Access-Control-Allow-Credentials: true",
          candidate: {
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-credentials": "true"
            },
            summary:
              "Set Access-Control-Allow-Origin: * and Access-Control-Allow-Credentials: true"
          },
          verificationPlan: {
            rule: "R1",
            request: {
              method: "GET",
              url: "https://api.example.com",
              headers: {}
            },
            assertionDescription: "always pass",
            evaluate: () => ({
              passed: true,
              observedValue: "ok",
              expectedCondition: "ok"
            })
          },
          evidence: [],
          citations: ["https://example.com"]
        };
      }
    };

    const result = evaluateGate(baseFacts(), [rogueRule]);
    expect(result.outcome).toBe("ABSTAIN");
    if (result.outcome === "ABSTAIN") {
      expect(result.verdict.safetyViolations?.[0]?.code).toBe(
        "WILDCARD_WITH_CREDS"
      );
    }
  });
});
