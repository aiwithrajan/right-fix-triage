import http from "node:http";
import type { AddressInfo } from "node:net";
import { evaluateGate } from "@right-fix-triage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlaywrightFactsCollector } from "../src/collector.js";

describe("PlaywrightFactsCollector integration", () => {
  let server: http.Server;
  let baseUrl: string;
  let collector: PlaywrightFactsCollector;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");

      if (reqUrl.pathname === "/healthy") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": "sid=top-secret; HttpOnly"
        });
        res.end("<!doctype html><html><body><h1>Healthy</h1></body></html>");
        return;
      }

      if (reqUrl.pathname === "/api/no-cors") {
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "access-control-allow-methods": "GET, POST",
            "access-control-allow-headers": "content-type"
          });
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (reqUrl.pathname === "/redirect-strip") {
        res.writeHead(302, {
          location: "/api/no-cors",
          "access-control-allow-origin": "https://app.example.com"
        });
        res.end();
        return;
      }

      if (reqUrl.pathname === "/assets/app.js") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html><body><div id="root"></div></body></html>`
        );
        return;
      }

      if (reqUrl.pathname === "/oauth") {
        res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body>Error: redirect_uri_mismatch</body></html>");
        return;
      }

      if (reqUrl.pathname === "/csp-block") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "script-src 'self'"
        });
        res.end(
          `<!doctype html><html><head><script src="https://blocked-cdn.example.invalid/app.js"></script></head><body>CSP Test</body></html>`
        );
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    collector = new PlaywrightFactsCollector({ defaultTimeoutMs: 10000 });
  });

  afterAll(async () => {
    await collector.close();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("collects healthy page, redacts secrets, and triggers quiet-window ABSTAIN", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/healthy?code=oauth-secret-code`,
      timeoutMs: 10000
    });
    expect(facts.response.status).toBe(200);
    expect(facts.response.headers["set-cookie"]).toBe("[REDACTED]");
    expect(facts.url).toContain("code=REDACTED");

    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("ABSTAIN");
    expect(evaluation.modelInvoked).toBe(false);
    if (evaluation.outcome === "ABSTAIN") {
      expect(evaluation.verdict.reason).toContain("quiet window");
    }
  });

  it("detects R1 missing ACAO on allowlisted cross-origin probe with 0 LLM calls", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/api/no-cors`,
      origin: "https://app.example.com",
      allowlistOrigins: ["https://app.example.com"],
      timeoutMs: 10000
    });
    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("MATCHED");
    expect(evaluation.modelInvoked).toBe(false);
    if (evaluation.outcome === "MATCHED") {
      expect(evaluation.rule).toBe("R1");
    }
  });

  it("detects redirect hop stripping ACAO and emits R1 ABSTAIN", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/redirect-strip`,
      origin: "https://app.example.com",
      allowlistOrigins: ["https://app.example.com"],
      timeoutMs: 10000
    });
    expect(facts.redirects).toHaveLength(1);
    expect(facts.redirects[0]?.acaoPresent).toBe(true);

    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("ABSTAIN");
    if (evaluation.outcome === "ABSTAIN") {
      expect(evaluation.verdict.candidateRule).toBe("R1");
    }
  });

  it("probes OPTIONS preflight and matches R3 for missing method/header", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/api/no-cors`,
      origin: "https://app.example.com",
      preflightProbe: {
        requestMethod: "DELETE",
        requestHeaders: ["x-api-key"]
      },
      timeoutMs: 10000
    });
    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("MATCHED");
    if (evaluation.outcome === "MATCHED") {
      expect(evaluation.rule).toBe("R3");
      expect(evaluation.fix).toContain("DELETE");
      expect(evaluation.fix).toContain("x-api-key");
    }
  });

  it("matches R4 when /assets/app.js serves the SPA HTML shell", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/assets/app.js`,
      timeoutMs: 10000
    });
    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("MATCHED");
    if (evaluation.outcome === "MATCHED") {
      expect(evaluation.rule).toBe("R4");
    }
  });

  it("extracts redirect_uri for R2 mismatch and matches byte-for-byte", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/oauth?error=redirect_uri_mismatch&redirect_uri=${encodeURIComponent("https://app.example.com/cb/")}`,
      oauthContext: {
        registeredRedirectUris: ["https://app.example.com/cb"]
      },
      timeoutMs: 10000
    });
    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("MATCHED");
    if (evaluation.outcome === "MATCHED") {
      expect(evaluation.rule).toBe("R2");
      expect(evaluation.fix).toContain("Extra trailing slash");
    }
  });

  it("captures real Chromium CSP console error and matches R6", async () => {
    const facts = await collector.collect({
      url: `${baseUrl}/csp-block`,
      timeoutMs: 10000
    });
    expect(facts.consoleErrors.some((e) => e.cspViolation !== undefined)).toBe(
      true
    );
    const evaluation = evaluateGate(facts);
    expect(evaluation.outcome).toBe("MATCHED");
    if (evaluation.outcome === "MATCHED") {
      expect(evaluation.rule).toBe("R6");
      expect(evaluation.fix).toContain("https://blocked-cdn.example.invalid");
    }
  });
});
