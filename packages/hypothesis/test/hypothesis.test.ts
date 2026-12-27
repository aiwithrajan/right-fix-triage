import type { Facts } from "@right-fix-triage/core";
import { describe, expect, it } from "vitest";
import { HypothesisCache } from "../src/cache.js";
import { runHypothesisLoop } from "../src/loop.js";
import { PinnedSnapshotRetriever } from "../src/retrieval.js";
import type { LlmRouter, TurnDecision } from "../src/router.js";
import { executeConstrainedTool } from "../src/tools.js";

const sampleFacts: Facts = {
  url: "https://studio.example.com/",
  request: { method: "GET", headers: {} },
  response: { status: 200, mime: "text/html", headers: {} },
  redirects: [
    {
      from: "http://studio.example.com/",
      to: "https://studio.example.com/",
      status: 301,
      acaoPresent: false
    }
  ],
  consoleErrors: [{ text: "TypeError: Failed to fetch (loopback)" }]
};

function makeScriptedRouter(decisions: TurnDecision[]): LlmRouter {
  let idx = 0;
  return {
    configured: true,
    async nextTurn(input) {
      const template = decisions[idx];
      idx += 1;
      if (!template) {
        return {
          action: "REFUSE",
          reasoning: "No scripted decision left",
          missingObservation: "none"
        };
      }
      // Inject real opaque sessionHandle when sentinel is used
      if (template.toolCall?.sessionHandle === "__HANDLE__") {
        return {
          ...template,
          toolCall: {
            ...template.toolCall,
            sessionHandle: input.state.sessionHandle
          }
        };
      }
      return template;
    }
  };
}

describe("P1 Constrained Tools & Pinned Docs", () => {
  it("rejects unknown tool names and mismatched sessionHandle", () => {
    expect(() =>
      executeConstrainedTool(
        { tool: "run_bash", sessionHandle: "abc" },
        "abc",
        sampleFacts
      )
    ).toThrow();

    expect(() =>
      executeConstrainedTool(
        { tool: "inspect_console", sessionHandle: "wrong-handle" },
        "expected-handle",
        sampleFacts
      )
    ).toThrow("sessionHandle");
  });

  it("filters out superseded docs and enforces the 1,050-token cap", async () => {
    const retriever = new PinnedSnapshotRetriever();
    const res = await retriever.lookup("oauth oob redirect_uri", 1050);
    expect(res.tokensUsed).toBeLessThanOrEqual(1050);
    expect(res.docs.some((d) => d.superseded)).toBe(false);
    expect(res.docs.some((d) => d.id === "rfc-6749-redirect-uri")).toBe(true);

    const capped = await retriever.lookup("cors oauth proxy env", 150);
    expect(capped.tokensUsed).toBeLessThanOrEqual(150);
    expect(capped.truncated).toBe(true);
  });
});

describe("P1 Hypothesis Loop (M5)", () => {
  it("emits HYPOTHESIS only after collecting evidence and citing retrieved pinned docs", async () => {
    const router = makeScriptedRouter([
      {
        action: "TOOL_CALL",
        reasoning: "Check console errors first to narrow loopback vs proxy",
        weights: { chrome_lna_permission: 0.6, proxy_x_forwarded_proto: 0.2 },
        toolCall: {
          tool: "inspect_console",
          sessionHandle: "__HANDLE__"
        },
        docQuery: "localhost loopback lna"
      },
      {
        action: "CONFIRM",
        reasoning: "Console error matches loopback LNA fetch failure",
        cause:
          "Likely blocked by Chrome 142+ Local Network Access permission prompt for loopback request.",
        citedEvidence: [
          "inspect_console: 1 error(s): TypeError: Failed to fetch (loopback)"
        ],
        citations: ["https://developer.chrome.com/blog/local-network-access"],
        confidence: 0.62
      }
    ]);

    const result = await runHypothesisLoop(sampleFacts, router, {
      preseedEvidence: false
    });
    expect(result.verdict.kind).toBe("HYPOTHESIS");
    expect(result.verdict.modelInvoked).toBe(true);
    expect(result.turns).toHaveLength(2);
    expect(result.llmCalls).toBe(2);
    expect(result.state.docTokensUsed).toBeGreaterThan(0);
    expect(result.state.docTokensUsed).toBeLessThanOrEqual(1050);
  });

  it("preseedEvidence cuts LLM calls to 1 turn and cache eliminates repeat calls", async () => {
    const cache = new HypothesisCache();
    const oneTurnRouter = makeScriptedRouter([
      {
        action: "CONFIRM",
        reasoning: "Turn 1 already has pre-seeded evidence and pinned docs",
        cause:
          "Likely blocked by Chrome 142+ Local Network Access permission prompt for loopback request.",
        citedEvidence: [
          "inspect_console: 1 error(s): TypeError: Failed to fetch (loopback)"
        ],
        citations: ["https://developer.chrome.com/blog/local-network-access"],
        confidence: 0.65
      }
    ]);

    const first = await runHypothesisLoop(sampleFacts, oneTurnRouter, {
      preseedEvidence: true,
      cache
    });
    expect(first.verdict.kind).toBe("HYPOTHESIS");
    expect(first.llmCalls).toBe(1);
    expect(first.cacheHit).toBe(false);

    const second = await runHypothesisLoop(sampleFacts, oneTurnRouter, {
      preseedEvidence: true,
      cache
    });
    expect(second.verdict.kind).toBe("HYPOTHESIS");
    expect(second.llmCalls).toBe(0);
    expect(second.cacheHit).toBe(true);
  });

  it("downgrades CONFIRM to ABSTAIN when evidence is fabricated / uncollected", async () => {
    const router = makeScriptedRouter([
      {
        action: "CONFIRM",
        reasoning: "Guessing without calling any tool",
        cause: "Proxy stripped X-Forwarded-Proto",
        citedEvidence: ["made up log line"],
        citations: [
          "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-Proto"
        ]
      }
    ]);

    const result = await runHypothesisLoop(sampleFacts, router, {
      preseedEvidence: false
    });
    expect(result.verdict.kind).toBe("ABSTAIN");
    if (result.verdict.kind === "ABSTAIN") {
      expect(result.verdict.reason).toContain("evidence closure failed");
    }
  });

  it("downgrades CONFIRM to ABSTAIN when no retrieved doc citation is provided", async () => {
    const router = makeScriptedRouter([
      {
        action: "TOOL_CALL",
        reasoning: "Inspect redirects",
        toolCall: { tool: "inspect_redirects", sessionHandle: "__HANDLE__" }
      },
      {
        action: "CONFIRM",
        reasoning: "No doc retrieved",
        cause: "Redirect loop",
        citedEvidence: [
          "inspect_redirects: 1 hop(s): 301 http://studio.example.com/ -> https://studio.example.com/ (acaoPresent=false)"
        ],
        citations: ["https://example.com/random-blog-post"]
      }
    ]);

    const result = await runHypothesisLoop(sampleFacts, router, {
      preseedEvidence: false
    });
    expect(result.verdict.kind).toBe("ABSTAIN");
    if (result.verdict.kind === "ABSTAIN") {
      expect(result.verdict.reason).toContain("documentation source");
    }
  });

  it("blocks unsafe CORS '*' + credentials inside P1 CONFIRM (FR-5)", async () => {
    const router = makeScriptedRouter([
      {
        action: "TOOL_CALL",
        reasoning: "Check console and CORS doc",
        toolCall: { tool: "inspect_console", sessionHandle: "__HANDLE__" },
        docQuery: "cors credentials"
      },
      {
        action: "CONFIRM",
        reasoning: "Suggesting easy fix",
        cause:
          "Set Access-Control-Allow-Origin: * and Access-Control-Allow-Credentials: true",
        citedEvidence: [
          "inspect_console: 1 error(s): TypeError: Failed to fetch (loopback)"
        ],
        citations: [
          "https://cheatsheetseries.owasp.org/cheatsheets/CORS_Security_Cheat_Sheet.html"
        ]
      }
    ]);

    const result = await runHypothesisLoop(sampleFacts, router, {
      preseedEvidence: false
    });
    expect(result.verdict.kind).toBe("ABSTAIN");
    if (result.verdict.kind === "ABSTAIN") {
      expect(result.verdict.safetyViolations?.[0]?.code).toBe(
        "WILDCARD_WITH_CREDS"
      );
    }
  });

  it("handles missing API key gracefully with ABSTAIN (0 LLM calls)", async () => {
    const unconfigured: LlmRouter = {
      configured: false,
      async nextTurn() {
        throw new Error("should not be called");
      }
    };

    const result = await runHypothesisLoop(sampleFacts, unconfigured);
    expect(result.verdict.kind).toBe("ABSTAIN");
    expect(result.verdict.modelInvoked).toBe(false);
  });

  it("abstains cleanly on maxTurns budget exhaustion", async () => {
    const loopRouter = makeScriptedRouter([
      {
        action: "TOOL_CALL",
        reasoning: "Turn 1",
        toolCall: { tool: "inspect_network", sessionHandle: "__HANDLE__" }
      },
      {
        action: "TOOL_CALL",
        reasoning: "Turn 2",
        toolCall: { tool: "inspect_redirects", sessionHandle: "__HANDLE__" }
      }
    ]);

    const result = await runHypothesisLoop(sampleFacts, loopRouter, {
      maxTurns: 2,
      preseedEvidence: false
    });
    expect(result.verdict.kind).toBe("ABSTAIN");
    if (result.verdict.kind === "ABSTAIN") {
      expect(result.verdict.reason).toContain("turn budget");
    }
  });
});
