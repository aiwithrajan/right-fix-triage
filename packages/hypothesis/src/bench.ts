import type { Facts } from "@right-fix-triage/core";
import { HypothesisCache } from "./cache.js";
import { runHypothesisLoop } from "./loop.js";
import { OpenAICompatibleRouter, type LlmRouter } from "./router.js";

const mysteryFacts: Facts = {
  url: "https://api.example.com/checkout",
  request: { method: "GET", headers: {} },
  response: { status: 502, mime: "text/plain", headers: {}, bodySnippet: "Bad Gateway" },
  redirects: [
    { from: "http://api.example.com/checkout", to: "https://api.example.com/checkout", status: 301, acaoPresent: false }
  ],
  consoleErrors: [{ text: "HTTP 502 Bad Gateway" }]
};

function makeDelayedRouter(latencyMs: number): LlmRouter {
  return {
    configured: true,
    async nextTurn(input) {
      await new Promise((r) => setTimeout(r, latencyMs));
      const firstEv = input.state.collectedEvidence[0];
      const firstDoc = input.availableDocs[0];
      if (!firstEv || !firstDoc) {
        return {
          action: "TOOL_CALL",
          reasoning: "Fetch missing evidence and docs",
          toolCall: { tool: "inspect_network", sessionHandle: input.state.sessionHandle },
          docQuery: "proxy 502"
        };
      }
      return {
        action: "CONFIRM",
        reasoning: "Evidence and pinned doc already available",
        cause: "Likely upstream proxy/TLS header mismatch (check X-Forwarded-Proto).",
        citedEvidence: [firstEv],
        citations: [firstDoc.url],
        confidence: 0.6
      };
    }
  };
}

async function main(): Promise<void> {
  const rows: Array<Record<string, unknown>> = [];

  // 1. Controlled comparison (simulated 400ms API call latency)
  const before = await runHypothesisLoop(mysteryFacts, makeDelayedRouter(400), {
    preseedEvidence: false,
    maxTurns: 5
  });
  rows.push({
    mode: "Baseline (no preseed, 400ms/call)",
    llmCalls: before.llmCalls,
    cacheHit: before.cacheHit,
    elapsedMs: Number(before.elapsedMs.toFixed(1)),
    verdict: before.verdict.kind,
    docTokens: before.state.docTokensUsed
  });

  const cache = new HypothesisCache();
  const after = await runHypothesisLoop(mysteryFacts, makeDelayedRouter(400), {
    preseedEvidence: true,
    maxTurns: 3,
    cache
  });
  rows.push({
    mode: "Optimized (preseed + maxTurns=3)",
    llmCalls: after.llmCalls,
    cacheHit: after.cacheHit,
    elapsedMs: Number(after.elapsedMs.toFixed(1)),
    verdict: after.verdict.kind,
    docTokens: after.state.docTokensUsed
  });

  const cached = await runHypothesisLoop(mysteryFacts, makeDelayedRouter(400), {
    preseedEvidence: true,
    maxTurns: 3,
    cache
  });
  rows.push({
    mode: "Optimized (repeat signature cached)",
    llmCalls: cached.llmCalls,
    cacheHit: cached.cacheHit,
    elapsedMs: Number(cached.elapsedMs.toFixed(2)),
    verdict: cached.verdict.kind,
    docTokens: cached.state.docTokensUsed
  });

  // 2. Live Ollama probe (optional, quick 20s timeout on gemma:2b)
  if (process.env["BENCH_OLLAMA"] === "1") {
    const model = process.env["OLLAMA_MODEL"] ?? "gemma:2b";
    const ollamaRouter = new OpenAICompatibleRouter({
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "ollama",
      model,
      timeoutMs: 20000,
      maxTokens: 300
    });
    const live = await runHypothesisLoop(mysteryFacts, ollamaRouter, {
      preseedEvidence: true,
      maxTurns: 2
    });
    rows.push({
      mode: `Live Ollama (${model}, preseed, maxTokens=300)`,
      llmCalls: live.llmCalls,
      cacheHit: live.cacheHit,
      elapsedMs: Number(live.elapsedMs.toFixed(1)),
      verdict: live.verdict.kind,
      docTokens: live.state.docTokensUsed
    });
  }

  console.table(rows);
}

void main();
