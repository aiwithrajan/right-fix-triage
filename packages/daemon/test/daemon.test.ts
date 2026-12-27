import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { LlmRouter } from "@right-fix-triage/hypothesis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDaemon, type DaemonHandle } from "../src/server.js";

describe("Daemon REST API (M3)", () => {
  let targetServer: http.Server;
  let targetBaseUrl: string;
  let daemon: DaemonHandle;
  let tmpDir: string;
  let corsFixed = false;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rft-daemon-"));
    targetServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/api/me") {
        if (!corsFixed) {
          res.writeHead(200, { "content-type": "application/json" });
        } else {
          res.writeHead(200, {
            "content-type": "application/json",
            "access-control-allow-origin": "https://app.example.com",
            vary: "Origin"
          });
        }
        res.end(JSON.stringify({ user: "ok" }));
        return;
      }
      if (url.pathname === "/healthy") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!doctype html><html><body>OK</body></html>");
        return;
      }
      if (url.pathname === "/mystery-500") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("upstream connection reset");
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    await new Promise<void>((resolve) =>
      targetServer.listen(0, "127.0.0.1", resolve)
    );
    targetBaseUrl = `http://127.0.0.1:${(targetServer.address() as AddressInfo).port}`;

    let routerCalls = 0;
    const mockRouter: LlmRouter = {
      configured: true,
      async nextTurn(input) {
        routerCalls += 1;
        // Pre-seeded P1 gives evidence + docs on Turn 1 directly!
        const firstEvidence = input.state.collectedEvidence[0] ?? "";
        const firstDocUrl = input.availableDocs[0]?.url;
        if (firstEvidence && firstDocUrl) {
          return {
            action: "CONFIRM",
            reasoning: "Confirmed HTTP 500 with pre-seeded evidence and pinned docs",
            cause: "Likely upstream proxy/load-balancer mismatch behind TLS termination.",
            citedEvidence: [firstEvidence],
            citations: [firstDocUrl],
            confidence: 0.55
          };
        }
        return {
          action: "TOOL_CALL",
          reasoning: "Inspect network response",
          toolCall: {
            tool: "inspect_network",
            sessionHandle: input.state.sessionHandle
          },
          docQuery: "proxy 500"
        };
      }
    };

    daemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      storePath: path.join(tmpDir, "runs.json"),
      router: mockRouter
    });
    // Expose call counter via closure on global test scope
    (daemon as DaemonHandle & { getRouterCalls: () => number }).getRouterCalls =
      () => routerCalls;
  });

  afterAll(async () => {
    await daemon.close();
    await new Promise<void>((resolve, reject) =>
      targetServer.close((err) => (err ? reject(err) : resolve()))
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reports healthy status and rejects non-http URLs", async () => {
    const health = await fetch(`${daemon.url}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      status: "ok",
      collector: "playwright"
    });

    const bad = await fetch(`${daemon.url}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "file:///etc/passwd" })
    });
    expect(bad.status).toBe(400);
  });

  it("runs triage -> reverify (ABSTAIN to SETTLED) -> override -> session metrics", async () => {
    corsFixed = false;
    const sessionId = "test-session-1";

    // 1. Broken R1 -> demoted ABSTAIN
    const triageRes = await fetch(`${daemon.url}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId,
        url: `${targetBaseUrl}/api/me`,
        origin: "https://app.example.com",
        allowlistOrigins: ["https://app.example.com"]
      })
    });
    expect(triageRes.status).toBe(200);
    const run = (await triageRes.json()) as {
      id: string;
      verdict: { kind: string; candidateRule?: string; proposedFix?: string };
      receipt?: { replayed: boolean; passed: boolean };
      modelInvoked: boolean;
    };
    expect(run.modelInvoked).toBe(false);
    expect(run.verdict.kind).toBe("ABSTAIN");
    expect(run.verdict.candidateRule).toBe("R1");
    expect(run.receipt?.replayed).toBe(true);
    expect(run.receipt?.passed).toBe(false);

    // 2. Apply safe fix on target, then click Re-verify Now
    corsFixed = true;
    const reverifyRes = await fetch(
      `${daemon.url}/api/runs/${run.id}/reverify`,
      { method: "POST" }
    );
    expect(reverifyRes.status).toBe(200);
    const reverified = (await reverifyRes.json()) as {
      verdict: { kind: string; rule?: string };
      receipt?: { passed: boolean; safetyCheckPassed?: boolean };
    };
    expect(reverified.verdict.kind).toBe("SETTLED");
    expect(reverified.verdict.rule).toBe("R1");
    expect(reverified.receipt?.passed).toBe(true);
    expect(reverified.receipt?.safetyCheckPassed).toBe(true);

    // 3. Quiet-window healthy run
    const healthyRes = await fetch(`${daemon.url}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId,
        url: `${targetBaseUrl}/healthy`
      })
    });
    expect(healthyRes.status).toBe(200);

    // 4. Record human override on first run
    const overrideRes = await fetch(
      `${daemon.url}/api/runs/${run.id}/override`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: "Header applied at CDN layer instead" })
      }
    );
    expect(overrideRes.status).toBe(200);
    expect(await overrideRes.json()).toMatchObject({
      recorded: true,
      overrideCount: 1
    });

    // 5. Session metrics (FR-6)
    const metricsRes = await fetch(
      `${daemon.url}/api/sessions/${sessionId}/metrics`
    );
    expect(metricsRes.status).toBe(200);
    expect(await metricsRes.json()).toMatchObject({
      sessionId,
      total: 2,
      gateHitCount: 1,
      gateHitRate: 0.5,
      overrideCount: 1,
      overrideRate: 0.5,
      byVerdict: {
        SETTLED: 1,
        HYPOTHESIS: 0,
        ABSTAIN: 1
      }
    });

    // 6. Store file exists on disk as valid JSON
    expect(fs.existsSync(path.join(tmpDir, "runs.json"))).toBe(true);
  });

  it("invokes P1 loop ONLY on NO_MATCH when enableP1 is true, never on quiet window", async () => {
    const getCalls = (
      daemon as DaemonHandle & { getRouterCalls: () => number }
    ).getRouterCalls;
    const before = getCalls();

    // Quiet window with enableP1=true -> router MUST NOT be called
    const healthyRes = await fetch(`${daemon.url}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "p1-session",
        url: `${targetBaseUrl}/healthy`,
        enableP1: true
      })
    });
    expect(healthyRes.status).toBe(200);
    const healthyBody = (await healthyRes.json()) as {
      verdict: { kind: string };
      modelInvoked: boolean;
    };
    expect(healthyBody.verdict.kind).toBe("ABSTAIN");
    expect(healthyBody.modelInvoked).toBe(false);
    expect(getCalls()).toBe(before);

    // Ambiguous 500 (NO_MATCH) with enableP1=true -> invokes mock P1 loop
    const p1Res = await fetch(`${daemon.url}/api/triage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "p1-session",
        url: `${targetBaseUrl}/mystery-500`,
        enableP1: true
      })
    });
    expect(p1Res.status).toBe(200);
    const p1Body = (await p1Res.json()) as {
      verdict: { kind: string; evidence?: string[]; citations?: string[] };
      modelInvoked: boolean;
      hypothesisTurns?: unknown[];
    };
    expect(p1Body.verdict.kind).toBe("HYPOTHESIS");
    expect(p1Body.modelInvoked).toBe(true);
    expect(p1Body.hypothesisTurns).toHaveLength(2); // Turn 0 preseed + Turn 1 CONFIRM
    expect(p1Body.verdict.evidence?.length).toBe(1);
    expect(p1Body.verdict.citations?.length).toBe(1);
    expect(getCalls()).toBe(before + 1); // Only 1 LLM call thanks to pre-seeding!
  });
});
