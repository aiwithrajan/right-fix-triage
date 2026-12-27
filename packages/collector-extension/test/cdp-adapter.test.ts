import { evaluateGate } from "@right-fix-triage/core";
import { describe, expect, it } from "vitest";
import { buildFactsFromCdpBuffer } from "../src/cdp-adapter.js";

describe("Chrome MV3 CDP-to-Facts adapter (Phase 2 / M7)", () => {
  it("redacts secret headers, cookie values, and query tokens while keeping attributes for R8", () => {
    const facts = buildFactsFromCdpBuffer({
      initialUrl: "https://api.example.com/login?code=SECRET_CODE&token=JWT",
      mainRequestMethod: "POST",
      mainRequestHeaders: { Authorization: "Bearer secret", Cookie: "a=b" },
      mainResponseStatus: 200,
      mainResponseHeaders: {
        "Content-Type": "application/json",
        "Set-Cookie": "sid=SUPER_SECRET_COOKIE; SameSite=None; HttpOnly"
      },
      rawSetCookies: [],
      redirects: [],
      consoleErrors: []
    });

    expect(facts.url).toContain("code=REDACTED");
    expect(facts.url).toContain("token=REDACTED");
    expect(facts.request.headers["authorization"]).toBe("[REDACTED]");
    expect(facts.request.headers["cookie"]).toBe("[REDACTED]");
    expect(facts.response.headers["set-cookie"]).toBe("[REDACTED]");
    expect(JSON.stringify(facts)).not.toContain("SUPER_SECRET_COOKIE");
    expect(facts.response.cookieAttributes).toEqual([
      { name: "sid", sameSite: "None", secure: false, httpOnly: true }
    ]);

    const ev = evaluateGate(facts);
    expect(ev.outcome).toBe("MATCHED");
    expect(ev.modelInvoked).toBe(false);
    if (ev.outcome === "MATCHED") {
      expect(ev.rule).toBe("R8");
      expect(ev.fix).toContain("sid");
    }
  });

  it("matches R1 missing ACAO and catches redirect-stripped ACAO", () => {
    const stripped = buildFactsFromCdpBuffer({
      initialUrl: "https://api.example.com/old",
      mainResponseUrl: "https://api.example.com/new",
      mainResponseStatus: 200,
      mainResponseHeaders: { "content-type": "application/json" },
      rawSetCookies: [],
      redirects: [
        {
          from: "https://api.example.com/old",
          to: "https://api.example.com/new",
          status: 302,
          acaoPresent: true
        }
      ],
      consoleErrors: [],
      originOverride: "https://app.example.com",
      allowlistOrigins: ["https://app.example.com"]
    });
    const ev = evaluateGate(stripped);
    expect(ev.outcome).toBe("ABSTAIN");
    if (ev.outcome === "ABSTAIN") {
      expect(ev.verdict.candidateRule).toBe("R1");
    }
  });

  it("parses modern Chromium CSP console error for R6 and LNA denial for R9", () => {
    const cspFacts = buildFactsFromCdpBuffer({
      initialUrl: "https://app.example.com/",
      mainResponseStatus: 200,
      mainResponseHeaders: { "content-type": "text/html" },
      rawSetCookies: [],
      redirects: [],
      consoleErrors: [
        {
          text: `Loading the script 'https://cdn.example.com/sdk.js' violates the following Content Security Policy directive: "script-src 'self'". The action has been blocked.`
        }
      ]
    });
    const cspEv = evaluateGate(cspFacts);
    expect(cspEv.outcome).toBe("MATCHED");
    if (cspEv.outcome === "MATCHED") expect(cspEv.rule).toBe("R6");

    const lnaFacts = buildFactsFromCdpBuffer({
      initialUrl: "https://studio.example.com/",
      mainResponseStatus: 200,
      mainResponseHeaders: { "content-type": "text/html" },
      rawSetCookies: [],
      redirects: [],
      consoleErrors: [
        {
          text: "Permission was denied for this request to access the 'unknown' address space."
        }
      ]
    });
    const lnaEv = evaluateGate(lnaFacts);
    expect(lnaEv.outcome).toBe("MATCHED");
    if (lnaEv.outcome === "MATCHED") expect(lnaEv.rule).toBe("R9");
  });

  it("triggers quiet-window ABSTAIN on healthy HTTPS tab", () => {
    const healthy = buildFactsFromCdpBuffer({
      initialUrl: "https://example.com/",
      mainResponseStatus: 200,
      mainResponseHeaders: { "content-type": "text/html; charset=utf-8" },
      mainResponseBodySnippet: "<!doctype html><html><body>OK</body></html>",
      rawSetCookies: [],
      redirects: [],
      consoleErrors: []
    });
    const ev = evaluateGate(healthy);
    expect(ev.outcome).toBe("ABSTAIN");
    if (ev.outcome === "ABSTAIN") {
      expect(ev.verdict.reason).toContain("quiet window");
    }
  });
});
