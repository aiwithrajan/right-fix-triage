import { describe, expect, it } from "vitest";
import {
  buildJsonSchemas,
  EvalScenarioSchema,
  FactsSchema,
  normalizeFacts,
  VerdictSchema
} from "../src/schemas/index.js";

describe("Core Zod schemas", () => {
  it("normalizes request, response, and preflight headers to lowercase", () => {
    const normalized = normalizeFacts({
      url: "https://api.example.com/me",
      request: {
        method: "get",
        headers: { Origin: "https://app.example.com", "X-Custom": "1" }
      },
      response: {
        status: 200,
        mime: "Application/JSON",
        headers: { "Content-Type": "application/json", Vary: "Origin" }
      },
      redirects: [],
      consoleErrors: [],
      preflight: {
        status: 204,
        requestMethod: "patch",
        requestHeaders: ["X-Auth-Token"],
        headers: { "Access-Control-Allow-Methods": "GET, PATCH" }
      }
    });

    expect(normalized.request.method).toBe("GET");
    expect(normalized.request.headers["origin"]).toBe("https://app.example.com");
    expect(normalized.response.mime).toBe("application/json");
    expect(normalized.preflight?.requestMethod).toBe("PATCH");
    expect(normalized.preflight?.requestHeaders).toEqual(["x-auth-token"]);
  });

  it("rejects bodySnippet longer than 2048 bytes/chars", () => {
    const parsed = FactsSchema.safeParse({
      url: "https://example.com/",
      request: { method: "GET", headers: {} },
      response: {
        status: 200,
        mime: "text/html",
        headers: {},
        bodySnippet: "a".repeat(2049)
      },
      redirects: [],
      consoleErrors: []
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects SETTLED verdicts without a passing replayed receipt (FR-3)", () => {
    const notReplayed = VerdictSchema.safeParse({
      kind: "SETTLED",
      rule: "R1",
      fix: "Add ACAO",
      receipt: { replayed: false, assertion: "ACAO matches", passed: true },
      citations: ["https://developer.mozilla.org/"],
      modelInvoked: false
    });
    expect(notReplayed.success).toBe(false);

    const failedReplay = VerdictSchema.safeParse({
      kind: "SETTLED",
      rule: "R1",
      fix: "Add ACAO",
      receipt: { replayed: true, assertion: "ACAO matches", passed: false },
      citations: ["https://developer.mozilla.org/"],
      modelInvoked: false
    });
    expect(failedReplay.success).toBe(false);

    const unsafeReceipt = VerdictSchema.safeParse({
      kind: "SETTLED",
      rule: "R1",
      fix: "Add ACAO",
      receipt: {
        replayed: true,
        assertion: "ACAO matches",
        passed: true,
        safetyCheckPassed: false
      },
      citations: ["https://developer.mozilla.org/"],
      modelInvoked: false
    });
    expect(unsafeReceipt.success).toBe(false);
  });

  it("accepts a valid SETTLED verdict with passing replay receipt", () => {
    const valid = VerdictSchema.safeParse({
      kind: "SETTLED",
      rule: "R1",
      fix: "Add exact allowlisted Origin + Vary: Origin",
      receipt: {
        replayed: true,
        assertion: "ACAO === https://app.example.com",
        passed: true,
        safetyCheckPassed: true
      },
      citations: ["https://developer.mozilla.org/"],
      modelInvoked: false
    });
    expect(valid.success).toBe(true);
  });

  it("requires evidence and citations for HYPOTHESIS verdicts", () => {
    const missingEvidence = VerdictSchema.safeParse({
      kind: "HYPOTHESIS",
      cause: "Proxy stripped header",
      evidence: [],
      confidence: 0.7,
      citations: ["https://developer.mozilla.org/"],
      modelInvoked: true
    });
    expect(missingEvidence.success).toBe(false);
  });

  it("validates evaluation scenario fixtures with validity metadata", () => {
    const parsed = EvalScenarioSchema.safeParse({
      id: "r1-positive-01",
      description: "Missing ACAO on allowlisted cross-origin fetch",
      errorClass: "R1",
      isNegativeWindow: false,
      facts: {
        url: "https://api.example.com/me",
        request: {
          method: "GET",
          headers: { origin: "https://app.example.com" }
        },
        response: { status: 200, mime: "application/json", headers: {} },
        redirects: [],
        consoleErrors: [],
        allowlistOrigins: ["https://app.example.com"]
      },
      expectedVerdictKind: "SETTLED",
      expectedRule: "R1",
      validity: {
        version: "rfc6454",
        validFrom: "2026-01-01",
        stillValidWhenOld: true
      }
    });
    expect(parsed.success).toBe(true);
  });

  it("exports JSON schemas for all core contracts", () => {
    const schemas = buildJsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual([
      "evalScenario",
      "facts",
      "hypothesisState",
      "receipt",
      "verdict"
    ]);
  });
});
