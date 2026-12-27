import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  PlaywrightFactsCollector,
  PlaywrightVerifier,
  runTriageOnce
} from "@right-fix-triage/collector-playwright";
import { evaluateGate, finalizeVerdict } from "@right-fix-triage/core";
import {
  HypothesisCache,
  OpenAICompatibleRouter,
  runHypothesisLoop,
  type HypothesisTurnLog,
  type LlmRouter
} from "@right-fix-triage/hypothesis";
import { z } from "zod";
import { JsonRunStore, type RunStore } from "./store.js";

const HttpUrlSchema = z
  .string()
  .url()
  .refine(
    (val) => {
      try {
        const protocol = new URL(val).protocol;
        return protocol === "http:" || protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "Only http:// and https:// URLs are allowed." }
  );

const TriageRequestSchema = z.object({
  url: HttpUrlSchema,
  sessionId: z.string().min(1).max(128).optional(),
  origin: z.string().min(1).max(512).optional(),
  allowlistOrigins: z.array(z.string().min(1)).optional(),
  oauthContext: z
    .object({
      sentRedirectUri: z.string().optional(),
      registeredRedirectUris: z.array(z.string()).optional()
    })
    .optional(),
  preflightProbe: z
    .object({
      requestMethod: z.string().min(1).max(16),
      requestHeaders: z.array(z.string().min(1)).optional()
    })
    .optional(),
  timeoutMs: z.number().int().min(1000).max(30000).optional(),
  enableP1: z.boolean().optional()
});

const OverrideRequestSchema = z.object({
  reason: z.string().trim().min(1).max(1000)
});

const ALLOWED_DEV_ORIGINS = new Set([
  "http://127.0.0.1:5173",
  "http://localhost:5173"
]);

const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

export interface DaemonOptions {
  host?: string;
  port?: number;
  storePath?: string;
  store?: RunStore;
  staticDir?: string;
  collector?: PlaywrightFactsCollector;
  verifier?: PlaywrightVerifier;
  router?: LlmRouter;
}

function applySafeCors(
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
  const origin = req.headers.origin;
  if (typeof origin === "string" && ALLOWED_DEV_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
  }
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown
): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 128 * 1024) {
      throw new Error("Request body exceeds 128KB limit.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw === "" ? {} : JSON.parse(raw);
}

const PUBLIC_AGENT_ARTIFACTS = new Set([
  "/agent-manifest.json",
  "/right_fix_triage.network.json",
  "/links.json",
  "/runtime/runtime.js",
  "/site-actions.js"
]);

function tryServeStatic(
  staticDir: string | undefined,
  pathname: string,
  res: http.ServerResponse
): boolean {
  if (!staticDir || !fs.existsSync(staticDir)) return false;
  const resolvedRoot = path.resolve(staticDir);
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const candidate = path.resolve(resolvedRoot, rel);
  if (!candidate.startsWith(resolvedRoot)) return false;

  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    const ext = path.extname(candidate).toLowerCase();
    const headers: Record<string, string> = {
      "content-type": STATIC_MIME[ext] ?? "application/octet-stream"
    };
    // Public non-credentialed Open Agentic Web artifacts permit cross-origin GET
    // without credentials (MVP Spec §3.4; never combined with ACAC: true).
    if (PUBLIC_AGENT_ARTIFACTS.has(pathname)) {
      headers["access-control-allow-origin"] = "*";
    }
    res.writeHead(200, headers);
    fs.createReadStream(candidate).pipe(res);
    return true;
  }

  // SPA fallback ONLY for non-API, extensionless page routes (dogfooding R4!)
  if (!pathname.startsWith("/api/") && path.extname(pathname) === "") {
    const indexPath = path.join(resolvedRoot, "index.html");
    if (fs.existsSync(indexPath)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      fs.createReadStream(indexPath).pipe(res);
      return true;
    }
  }

  return false;
}

export interface DaemonHandle {
  server: http.Server;
  url: string;
  store: RunStore;
  close(): Promise<void>;
}

export async function createDaemon(
  opts: DaemonOptions = {}
): Promise<DaemonHandle> {
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 4321;
  const store =
    opts.store ??
    new JsonRunStore(opts.storePath ?? path.resolve(process.cwd(), "data/runs.json"));
  const collector =
    opts.collector ?? new PlaywrightFactsCollector({ defaultTimeoutMs: 12000 });
  const verifier =
    opts.verifier ?? new PlaywrightVerifier({ defaultTimeoutMs: 12000 });
  const router = opts.router ?? new OpenAICompatibleRouter();
  const hypothesisCache = new HypothesisCache();
  const ownsPlaywright = !opts.collector && !opts.verifier;

  const server = http.createServer(async (req, res) => {
    applySafeCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? "/", `http://${host}:${port}`);
    const pathname = reqUrl.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          collector: collector.mode,
          schemaVersion: "0.1.0",
          p1Configured: router.configured
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/triage") {
        const parsed = TriageRequestSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Invalid triage request",
            issues: parsed.error.issues
          });
          return;
        }

        const body = parsed.data;
        const session = store.ensureSession(body.sessionId, collector.mode);
        const result = await runTriageOnce(
          {
            url: body.url,
            origin: body.origin,
            allowlistOrigins: body.allowlistOrigins,
            oauthContext: body.oauthContext,
            preflightProbe: body.preflightProbe,
            timeoutMs: body.timeoutMs ?? 12000
          },
          { collector, verifier }
        );

        let finalVerdict = result.verdict;
        let evidence =
          result.evaluation.outcome === "MATCHED" ||
          result.evaluation.outcome === "ABSTAIN"
            ? result.evaluation.evidence
            : [];
        let citations =
          result.evaluation.outcome === "MATCHED" ||
          result.evaluation.outcome === "ABSTAIN"
            ? result.evaluation.citations
            : [];
        let hypothesisTurns: HypothesisTurnLog[] | undefined;

        // Only enter P1 when Stage 0 found NO_MATCH and user opted in
        if (body.enableP1 === true && result.evaluation.outcome === "NO_MATCH") {
          const p1 = await runHypothesisLoop(result.facts, router, {
            cache: hypothesisCache,
            preseedEvidence: true,
            maxTurns: 3
          });
          finalVerdict = p1.verdict;
          hypothesisTurns = p1.turns;
          if (p1.verdict.kind === "HYPOTHESIS") {
            evidence = p1.verdict.evidence;
            citations = p1.verdict.citations;
          }
        }

        const safetyEvents =
          finalVerdict.kind === "ABSTAIN" && finalVerdict.safetyViolations
            ? finalVerdict.safetyViolations
            : [];

        const stored = store.saveRun({
          sessionId: session.id,
          targetUrl: body.url,
          facts: result.facts,
          verdict: finalVerdict,
          receipt: result.receipt,
          matchedRule:
            result.evaluation.outcome === "MATCHED"
              ? result.evaluation.rule
              : finalVerdict.kind === "ABSTAIN"
                ? finalVerdict.candidateRule
                : undefined,
          evidence,
          citations,
          safetyEvents,
          hypothesisTurns,
          modelInvoked: finalVerdict.modelInvoked,
          gateLatencyMs: Number(result.evaluation.gateLatencyMs.toFixed(2))
        });

        sendJson(res, 200, stored);
        return;
      }

      const reverifyMatch = /^\/api\/runs\/([^/]+)\/reverify$/.exec(pathname);
      if (req.method === "POST" && reverifyMatch?.[1]) {
        const runId = decodeURIComponent(reverifyMatch[1]);
        const existing = store.getRun(runId);
        if (!existing) {
          sendJson(res, 404, { error: "Run not found" });
          return;
        }

        const evaluation = evaluateGate(existing.facts);
        if (evaluation.outcome !== "MATCHED") {
          const verdict = finalizeVerdict(evaluation);
          const updated = store.updateRunVerdict(runId, { verdict });
          sendJson(res, 200, updated);
          return;
        }

        const receipt = await verifier.replay(evaluation.verificationPlan, {
          allowlistOrigins: existing.facts.allowlistOrigins,
          credentialsEnabled:
            existing.facts.request.credentialsMode === "include" ||
            existing.facts.response.headers[
              "access-control-allow-credentials"
            ]?.toLowerCase() === "true",
          timeoutMs: 12000
        });
        const verdict = finalizeVerdict(evaluation, receipt);
        const updated = store.updateRunVerdict(runId, { verdict, receipt });
        sendJson(res, 200, updated);
        return;
      }

      const overrideMatch = /^\/api\/runs\/([^/]+)\/override$/.exec(pathname);
      if (req.method === "POST" && overrideMatch?.[1]) {
        const runId = decodeURIComponent(overrideMatch[1]);
        const parsed = OverrideRequestSchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: "Override reason is required",
            issues: parsed.error.issues
          });
          return;
        }
        const override = store.addOverride(runId, parsed.data.reason);
        if (!override) {
          sendJson(res, 404, { error: "Run not found" });
          return;
        }
        const updated = store.getRun(runId);
        sendJson(res, 200, {
          recorded: true,
          override,
          overrideCount: updated?.overrides.length ?? 1
        });
        return;
      }

      const runGetMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);
      if (req.method === "GET" && runGetMatch?.[1]) {
        const runId = decodeURIComponent(runGetMatch[1]);
        const existing = store.getRun(runId);
        if (!existing) {
          sendJson(res, 404, { error: "Run not found" });
          return;
        }
        sendJson(res, 200, existing);
        return;
      }

      const sessionMetricsMatch = /^\/api\/sessions\/([^/]+)\/metrics$/.exec(
        pathname
      );
      if (req.method === "GET" && sessionMetricsMatch?.[1]) {
        const sessionId = decodeURIComponent(sessionMetricsMatch[1]);
        sendJson(res, 200, store.getSessionMetrics(sessionId));
        return;
      }

      const sessionRunsMatch = /^\/api\/sessions\/([^/]+)\/runs$/.exec(
        pathname
      );
      if (req.method === "GET" && sessionRunsMatch?.[1]) {
        const sessionId = decodeURIComponent(sessionRunsMatch[1]);
        sendJson(res, 200, { runs: store.listSessionRuns(sessionId) });
        return;
      }

      if (req.method === "GET" && tryServeStatic(opts.staticDir, pathname, res)) {
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : "Internal daemon error"
      });
    }
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    url,
    store,
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      if (ownsPlaywright) {
        await collector.close();
        await verifier.close();
      }
    }
  };
}
