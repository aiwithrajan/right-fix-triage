import http from "node:http";
import type { AddressInfo } from "node:net";
import { evaluateGate, finalizeVerdict } from "@right-fix-triage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PlaywrightFactsCollector } from "../src/collector.js";
import { PlaywrightVerifier } from "../src/replayer.js";
import { runTriageOnce } from "../src/triage.js";

describe("PlaywrightVerifier — Replay, Receipt, and Demotion (M2)", () => {
  let server: http.Server;
  let baseUrl: string;
  let collector: PlaywrightFactsCollector;
  let verifier: PlaywrightVerifier;

  let corsMode: "broken" | "wildcard_creds" | "missing_vary" | "fixed" = "broken";
  let preflightFixed = false;
  let assetFixed = false;
  let cspFixed = false;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (url.pathname === "/api/cors") {
        if (corsMode === "broken") {
          res.writeHead(200, { "content-type": "application/json" });
        } else if (corsMode === "wildcard_creds") {
          res.writeHead(200, {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
            "access-control-allow-credentials": "true"
          });
        } else if (corsMode === "missing_vary") {
          res.writeHead(200, {
            "content-type": "application/json",
            "access-control-allow-origin": "https://app.example.com"
          });
        } else {
          res.writeHead(200, {
            "content-type": "application/json",
            "access-control-allow-origin": "https://app.example.com",
            vary: "Origin"
          });
        }
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (url.pathname === "/api/preflight") {
        if (req.method === "OPTIONS") {
          if (!preflightFixed) {
            res.writeHead(204, {
              "access-control-allow-methods": "GET",
              "access-control-allow-headers": "content-type"
            });
          } else {
            res.writeHead(204, {
              "access-control-allow-methods": "GET, DELETE",
              "access-control-allow-headers": "content-type, x-api-key"
            });
          }
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (url.pathname === "/assets/bundle.js") {
        if (!assetFixed) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(`<!doctype html><html><body><div id="root"></div></body></html>`);
        } else {
          res.writeHead(200, { "content-type": "application/javascript" });
          res.end("export default 42;");
        }
        return;
      }

      if (url.pathname === "/csp") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": cspFixed
            ? "script-src 'self' https://blocked-cdn.example.invalid"
            : "script-src 'self'"
        });
        res.end(
          `<!doctype html><html><head><script src="https://blocked-cdn.example.invalid/app.js"></script></head><body>CSP</body></html>`
        );
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    collector = new PlaywrightFactsCollector({ defaultTimeoutMs: 10000 });
    verifier = new PlaywrightVerifier({ defaultTimeoutMs: 10000 });
  });

  afterAll(async () => {
    await collector.close();
    await verifier.close();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it("R1: demotes broken replay, blocks unsafe '*' + creds and missing Vary, settles safe fix", async () => {
    corsMode = "broken";
    const initial = await runTriageOnce(
      {
        url: `${baseUrl}/api/cors`,
        origin: "https://app.example.com",
        allowlistOrigins: ["https://app.example.com"],
        timeoutMs: 10000
      },
      { collector, verifier }
    );
    expect(initial.evaluation.outcome).toBe("MATCHED");
    expect(initial.receipt?.replayed).toBe(true);
    expect(initial.receipt?.passed).toBe(false);
    expect(initial.verdict.kind).toBe("ABSTAIN");
    if (initial.evaluation.outcome !== "MATCHED") return;

    // Unsafe wildcard + credentials fix -> blocked by safety check
    corsMode = "wildcard_creds";
    const wildcardReceipt = await verifier.replay(
      initial.evaluation.verificationPlan,
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(wildcardReceipt.replayed).toBe(true);
    expect(wildcardReceipt.safetyCheckPassed).toBe(false);
    expect(wildcardReceipt.passed).toBe(false);
    expect(finalizeVerdict(initial.evaluation, wildcardReceipt).kind).toBe(
      "ABSTAIN"
    );

    // Missing Vary: Origin -> blocked by safety check
    corsMode = "missing_vary";
    const noVaryReceipt = await verifier.replay(
      initial.evaluation.verificationPlan,
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(noVaryReceipt.safetyCheckPassed).toBe(false);
    expect(finalizeVerdict(initial.evaluation, noVaryReceipt).kind).toBe(
      "ABSTAIN"
    );

    // Safe allowlisted fix with Vary: Origin -> SETTLED
    corsMode = "fixed";
    const safeReceipt = await verifier.replay(
      initial.evaluation.verificationPlan,
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(safeReceipt.replayed).toBe(true);
    expect(safeReceipt.safetyCheckPassed).toBe(true);
    expect(safeReceipt.passed).toBe(true);

    const settled = finalizeVerdict(initial.evaluation, safeReceipt);
    expect(settled.kind).toBe("SETTLED");
    expect(settled.modelInvoked).toBe(false);
  });

  it("R3: demotes failing OPTIONS preflight then settles once method/header are added", async () => {
    preflightFixed = false;
    const facts = await collector.collect({
      url: `${baseUrl}/api/preflight`,
      origin: "https://app.example.com",
      preflightProbe: { requestMethod: "DELETE", requestHeaders: ["x-api-key"] },
      timeoutMs: 10000
    });
    const ev = evaluateGate(facts);
    expect(ev.outcome).toBe("MATCHED");
    if (ev.outcome !== "MATCHED") return;

    const failReceipt = await verifier.replay(ev.verificationPlan);
    expect(failReceipt.passed).toBe(false);
    expect(finalizeVerdict(ev, failReceipt).kind).toBe("ABSTAIN");

    preflightFixed = true;
    const passReceipt = await verifier.replay(ev.verificationPlan);
    expect(passReceipt.passed).toBe(true);
    expect(finalizeVerdict(ev, passReceipt).kind).toBe("SETTLED");
  });

  it("R4: demotes SPA HTML shell then settles once asset serves JS MIME", async () => {
    assetFixed = false;
    const facts = await collector.collect({
      url: `${baseUrl}/assets/bundle.js`,
      timeoutMs: 10000
    });
    const ev = evaluateGate(facts);
    expect(ev.outcome).toBe("MATCHED");
    if (ev.outcome !== "MATCHED") return;

    const failReceipt = await verifier.replay(ev.verificationPlan);
    expect(failReceipt.passed).toBe(false);
    expect(finalizeVerdict(ev, failReceipt).kind).toBe("ABSTAIN");

    assetFixed = true;
    const passReceipt = await verifier.replay(ev.verificationPlan);
    expect(passReceipt.passed).toBe(true);
    expect(finalizeVerdict(ev, passReceipt).kind).toBe("SETTLED");
  });

  it("R6: replays real Chromium CSP check — demotes while blocked, settles once allowed", async () => {
    cspFixed = false;
    const facts = await collector.collect({
      url: `${baseUrl}/csp`,
      timeoutMs: 10000
    });
    const ev = evaluateGate(facts);
    expect(ev.outcome).toBe("MATCHED");
    if (ev.outcome !== "MATCHED") return;

    const failReceipt = await verifier.replay(ev.verificationPlan);
    expect(failReceipt.replayed).toBe(true);
    expect(failReceipt.passed).toBe(false);
    expect(finalizeVerdict(ev, failReceipt).kind).toBe("ABSTAIN");

    cspFixed = true;
    const passReceipt = await verifier.replay(ev.verificationPlan);
    expect(passReceipt.replayed).toBe(true);
    expect(passReceipt.passed).toBe(true);
    expect(finalizeVerdict(ev, passReceipt).kind).toBe("SETTLED");
  });

  it("returns replayed=false ABSTAIN receipt cleanly on unreachable URL", async () => {
    const receipt = await verifier.replay({
      rule: "R5",
      request: {
        method: "GET",
        url: "http://127.0.0.1:1/unreachable",
        headers: {}
      },
      assertionDescription: "status in 200..299",
      evaluate: (res) => ({
        passed: res.status >= 200 && res.status < 300,
        observedValue: `status=${res.status}`,
        expectedCondition: "2xx"
      })
    });
    expect(receipt.replayed).toBe(false);
    expect(receipt.passed).toBe(false);
    expect(receipt.failureReason).toBeTruthy();
  });
});
