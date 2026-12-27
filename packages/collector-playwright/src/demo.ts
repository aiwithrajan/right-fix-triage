import http from "node:http";
import type { AddressInfo } from "node:net";
import { PlaywrightFactsCollector } from "./collector.js";
import { PlaywrightVerifier } from "./replayer.js";
import { runTriageOnce } from "./triage.js";

type ServerMode = "broken" | "unsafe_wildcard_creds" | "fixed";

async function main(): Promise<void> {
  let corsMode: ServerMode = "broken";
  let assetFixed = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/api/me") {
      if (corsMode === "broken") {
        res.writeHead(200, { "content-type": "application/json" });
      } else if (corsMode === "unsafe_wildcard_creds") {
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
          "access-control-allow-credentials": "true"
        });
      } else {
        res.writeHead(200, {
          "content-type": "application/json",
          "access-control-allow-origin": "https://app.example.com",
          vary: "Origin"
        });
      }
      res.end(JSON.stringify({ user: "demo" }));
      return;
    }

    if (url.pathname === "/assets/app.js") {
      if (!assetFixed) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><html><body><div id="root"></div></body></html>`);
      } else {
        res.writeHead(200, { "content-type": "application/javascript" });
        res.end("export const ok = true;");
      }
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const collector = new PlaywrightFactsCollector({ defaultTimeoutMs: 8000 });
  const verifier = new PlaywrightVerifier({ defaultTimeoutMs: 8000 });

  const summary: Array<Record<string, unknown>> = [];

  try {
    // 1. Broken R1 -> demoted to ABSTAIN
    corsMode = "broken";
    const r1Broken = await runTriageOnce(
      {
        url: `${baseUrl}/api/me`,
        origin: "https://app.example.com",
        allowlistOrigins: ["https://app.example.com"],
        timeoutMs: 8000
      },
      { collector, verifier }
    );
    summary.push({
      scenario: "R1 broken (missing ACAO)",
      gate: r1Broken.evaluation.outcome,
      replayed: r1Broken.receipt?.replayed ?? false,
      safetyPassed: r1Broken.receipt?.safetyCheckPassed ?? "-",
      verdict: r1Broken.verdict.kind,
      modelInvoked: r1Broken.verdict.modelInvoked
    });

    // 2. Collect on broken, then server applies UNSAFE '* + credentials' fix
    const r1Facts = await collector.collect({
      url: `${baseUrl}/api/me`,
      origin: "https://app.example.com",
      allowlistOrigins: ["https://app.example.com"],
      timeoutMs: 8000
    });
    const { evaluateGate, finalizeVerdict } = await import("@right-fix-triage/core");
    const r1Eval = evaluateGate(r1Facts);
    corsMode = "unsafe_wildcard_creds";
    const unsafeReceipt =
      r1Eval.outcome === "MATCHED"
        ? await verifier.replay(r1Eval.verificationPlan, {
            allowlistOrigins: ["https://app.example.com"]
          })
        : undefined;
    const unsafeVerdict = finalizeVerdict(r1Eval, unsafeReceipt);
    summary.push({
      scenario: "R1 unsafe fix ('*' + creds)",
      gate: r1Eval.outcome,
      replayed: unsafeReceipt?.replayed ?? false,
      safetyPassed: unsafeReceipt?.safetyCheckPassed ?? "-",
      verdict: unsafeVerdict.kind,
      modelInvoked: unsafeVerdict.modelInvoked
    });

    // 3. Server applies safe allowlisted fix -> SETTLED
    corsMode = "fixed";
    const safeReceipt =
      r1Eval.outcome === "MATCHED"
        ? await verifier.replay(r1Eval.verificationPlan, {
            allowlistOrigins: ["https://app.example.com"]
          })
        : undefined;
    const safeVerdict = finalizeVerdict(r1Eval, safeReceipt);
    summary.push({
      scenario: "R1 safe fix (allowlist + Vary)",
      gate: r1Eval.outcome,
      replayed: safeReceipt?.replayed ?? false,
      safetyPassed: safeReceipt?.safetyCheckPassed ?? "-",
      verdict: safeVerdict.kind,
      modelInvoked: safeVerdict.modelInvoked
    });

    // 4. R4 broken -> fixed
    assetFixed = false;
    const r4Facts = await collector.collect({
      url: `${baseUrl}/assets/app.js`,
      timeoutMs: 8000
    });
    const r4Eval = evaluateGate(r4Facts);
    assetFixed = true;
    const r4Receipt =
      r4Eval.outcome === "MATCHED"
        ? await verifier.replay(r4Eval.verificationPlan)
        : undefined;
    const r4Verdict = finalizeVerdict(r4Eval, r4Receipt);
    summary.push({
      scenario: "R4 fixed (real JS MIME)",
      gate: r4Eval.outcome,
      replayed: r4Receipt?.replayed ?? false,
      safetyPassed: r4Receipt?.safetyCheckPassed ?? "-",
      verdict: r4Verdict.kind,
      modelInvoked: r4Verdict.modelInvoked
    });
  } finally {
    await collector.close();
    await verifier.close();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }

  console.table(summary);
}

void main();
