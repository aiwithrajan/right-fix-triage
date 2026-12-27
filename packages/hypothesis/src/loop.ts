import crypto from "node:crypto";
import {
  validateCorsFixText,
  VerdictSchema,
  type Facts,
  type HypothesisAction,
  type HypothesisCluster,
  type HypothesisState,
  type Verdict
} from "@right-fix-triage/core";
import {
  buildErrorSignature,
  type HypothesisCache
} from "./cache.js";
import {
  DEFAULT_DOC_TOKEN_BUDGET,
  PinnedSnapshotRetriever,
  type DocsRetriever,
  type PinnedDoc
} from "./retrieval.js";
import type { LlmRouter } from "./router.js";
import { executeConstrainedTool } from "./tools.js";

export interface HypothesisTurnLog {
  turn: number;
  action: HypothesisAction;
  weights: Record<string, number>;
  toolUsed?: string;
  evidenceAdded?: string;
  docTokensUsed: number;
  reasoning: string;
}

export interface HypothesisLoopOptions {
  maxTurns?: number;
  docTokenBudget?: number;
  retriever?: DocsRetriever;
  initialClusters?: HypothesisCluster[];
  /**
   * Pre-run the 3 free deterministic observations (console, network, redirects)
   * and prefetch matching pinned docs before Turn 1 so the LLM skips redundant
   * TOOL_CALL turns (typically 2-3x fewer LLM calls and lower latency).
   */
  preseedEvidence?: boolean;
  cache?: HypothesisCache;
  docsVersion?: string;
}

export interface HypothesisLoopResult {
  verdict: Verdict;
  state: HypothesisState;
  turns: HypothesisTurnLog[];
  cacheHit: boolean;
  llmCalls: number;
  elapsedMs: number;
}

const DEFAULT_CLUSTERS: HypothesisCluster[] = [
  {
    id: "proxy_x_forwarded_proto",
    label: "Reverse proxy scheme/header stripping (X-Forwarded-Proto)",
    weight: 0.25,
    supportingEvidence: []
  },
  {
    id: "chrome_lna_permission",
    label: "Browser Local Network Access permission block",
    weight: 0.2,
    supportingEvidence: []
  },
  {
    id: "upstream_tls_or_dns",
    label: "Upstream TLS, DNS, or gateway availability failure",
    weight: 0.25,
    supportingEvidence: []
  },
  {
    id: "auth_or_cookie_policy",
    label: "Session cookie SameSite/domain or auth token rejection",
    weight: 0.15,
    supportingEvidence: []
  },
  {
    id: "unknown_other",
    label: "Unclassified / insufficient signal",
    weight: 0.15,
    supportingEvidence: []
  }
];

function applyWeights(
  clusters: HypothesisCluster[],
  updates?: Record<string, number>
): HypothesisCluster[] {
  if (!updates) return clusters;
  const next = clusters.map((c) => ({
    ...c,
    weight: updates[c.id] !== undefined ? updates[c.id]! : c.weight
  }));
  const total = next.reduce((sum, c) => sum + c.weight, 0);
  if (total <= 0) return next;
  return next.map((c) => ({
    ...c,
    weight: Number((c.weight / total).toFixed(4))
  }));
}

function weightsSnapshot(clusters: readonly HypothesisCluster[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const c of clusters) {
    map[c.id] = c.weight;
  }
  return map;
}

function buildInitialDocQuery(facts: Facts): string {
  const tokens: string[] = [];
  if (facts.response.status >= 400) tokens.push(String(facts.response.status));
  if (facts.redirects.length > 0) tokens.push("proxy redirect scheme");
  if (facts.response.bodySnippet) {
    const snip = facts.response.bodySnippet.toLowerCase();
    if (snip.includes("cors") || snip.includes("origin")) tokens.push("cors");
    if (snip.includes("oauth") || snip.includes("redirect_uri")) tokens.push("oauth");
    if (snip.includes("env")) tokens.push("env");
    if (snip.includes("proxy") || snip.includes("gateway")) tokens.push("proxy");
  }
  for (const err of facts.consoleErrors.slice(0, 3)) {
    const lower = err.text.toLowerCase();
    if (lower.includes("cors")) tokens.push("cors");
    if (lower.includes("fetch")) tokens.push("fetch");
    if (lower.includes("loopback") || lower.includes("localhost")) tokens.push("loopback lna");
    if (lower.includes("csp")) tokens.push("csp");
  }
  return tokens.length > 0 ? Array.from(new Set(tokens)).join(" ") : "proxy 500 502 fetch";
}

export async function runHypothesisLoop(
  facts: Facts,
  router: LlmRouter,
  opts: HypothesisLoopOptions = {}
): Promise<HypothesisLoopResult> {
  const startedAt = performance.now();
  const maxTurns = opts.maxTurns ?? 3;
  const docTokenBudget = opts.docTokenBudget ?? DEFAULT_DOC_TOKEN_BUDGET;
  const retriever = opts.retriever ?? new PinnedSnapshotRetriever();
  const preseedEvidence = opts.preseedEvidence ?? true;
  const docsVersion = opts.docsVersion ?? "pinned-v1";
  const sessionHandle = crypto.randomUUID();

  const state: HypothesisState = {
    sessionHandle,
    turn: 0,
    maxTurns,
    hypotheses: (opts.initialClusters ?? DEFAULT_CLUSTERS).map((c) => ({
      ...c,
      supportingEvidence: [...c.supportingEvidence]
    })),
    collectedEvidence: [],
    docTokensUsed: 0,
    docTokenBudget
  };

  const turns: HypothesisTurnLog[] = [];
  const retrievedDocs = new Map<string, PinnedDoc>();
  let llmCalls = 0;

  if (opts.cache) {
    const sig = buildErrorSignature(facts, docsVersion);
    const cached = opts.cache.get(sig);
    if (cached) {
      state.docTokensUsed = cached.docTokensUsed;
      return {
        verdict: cached.verdict,
        state,
        turns: cached.turns,
        cacheHit: true,
        llmCalls: 0,
        elapsedMs: Math.max(0, performance.now() - startedAt)
      };
    }
  }

  if (!router.configured) {
    const verdict = VerdictSchema.parse({
      kind: "ABSTAIN",
      reason:
        "P1 hypothesis loop was requested, but no OpenAI-compatible router API key is configured.",
      missingObservation:
        "OPENAI_API_KEY (and optional OPENAI_BASE_URL / OPENAI_MODEL) environment configuration",
      modelInvoked: false
    });
    return {
      verdict,
      state,
      turns,
      cacheHit: false,
      llmCalls: 0,
      elapsedMs: Math.max(0, performance.now() - startedAt)
    };
  }

  // Speed optimization: pre-seed the 3 free deterministic observations + matching pinned docs
  // before Turn 1 so the model can CONFIRM/ASK/REFUSE in 1 call instead of 2-3 turns.
  if (preseedEvidence) {
    const preseedCalls = [
      { tool: "inspect_console", sessionHandle },
      { tool: "inspect_network", sessionHandle },
      { tool: "inspect_redirects", sessionHandle }
    ] as const;

    for (const call of preseedCalls) {
      const output = executeConstrainedTool(call, sessionHandle, facts);
      state.collectedEvidence.push(output.evidenceSummary);
    }

    const initialQuery = buildInitialDocQuery(facts);
    const initialDocs = await retriever.lookup(initialQuery, docTokenBudget);
    for (const doc of initialDocs.docs) {
      retrievedDocs.set(doc.url, doc);
    }
    state.docTokensUsed += initialDocs.tokensUsed;

    turns.push({
      turn: 0,
      action: "TOOL_CALL",
      weights: weightsSnapshot(state.hypotheses),
      toolUsed: "preseed(console,network,redirects)",
      evidenceAdded: `${preseedCalls.length} free observations pre-loaded`,
      docTokensUsed: initialDocs.tokensUsed,
      reasoning: `Pre-seeded deterministic observations + pinned docs for query '${initialQuery}' before Turn 1.`
    });
  }

  const finish = (verdict: Verdict): HypothesisLoopResult => {
    if (opts.cache && verdict.kind !== "SETTLED") {
      const sig = buildErrorSignature(facts, docsVersion);
      opts.cache.set(sig, {
        verdict,
        turns,
        docTokensUsed: state.docTokensUsed
      });
    }
    return {
      verdict,
      state,
      turns,
      cacheHit: false,
      llmCalls,
      elapsedMs: Math.max(0, performance.now() - startedAt)
    };
  };

  for (let t = 1; t <= maxTurns; t += 1) {
    state.turn = t;
    let decision;
    try {
      llmCalls += 1;
      decision = await router.nextTurn({
        facts,
        state,
        availableDocs: Array.from(retrievedDocs.values())
      });
    } catch (err) {
      const verdict = VerdictSchema.parse({
        kind: "ABSTAIN",
        reason: `P1 hypothesis loop failed safely: ${
          err instanceof Error ? err.message : "router error"
        }`,
        missingObservation: "Valid structured response from LLM router",
        modelInvoked: true
      });
      return finish(verdict);
    }

    state.hypotheses = applyWeights(state.hypotheses, decision.weights);

    if (decision.action === "TOOL_CALL") {
      if (!decision.toolCall) {
        turns.push({
          turn: t,
          action: "TOOL_CALL",
          weights: weightsSnapshot(state.hypotheses),
          docTokensUsed: 0,
          reasoning: `${decision.reasoning} (missing toolCall payload)`
        });
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason: "Router selected TOOL_CALL without providing a valid tool payload.",
          missingObservation: "Concrete tool call targeting one of the 4 allowed instruments",
          modelInvoked: true
        });
        return finish(verdict);
      }

      let toolOutput;
      try {
        toolOutput = executeConstrainedTool(
          decision.toolCall,
          sessionHandle,
          facts
        );
      } catch (err) {
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason: `Constrained tool call rejected: ${
            err instanceof Error ? err.message : "invalid tool call"
          }`,
          missingObservation: "Valid call to one of the 4 allowed tools with matching sessionHandle",
          modelInvoked: true
        });
        return finish(verdict);
      }

      state.collectedEvidence.push(toolOutput.evidenceSummary);

      let turnDocTokens = 0;
      if (decision.docQuery && state.docTokensUsed < state.docTokenBudget) {
        const remaining = state.docTokenBudget - state.docTokensUsed;
        const result = await retriever.lookup(decision.docQuery, remaining);
        for (const doc of result.docs) {
          if (!retrievedDocs.has(doc.url)) {
            retrievedDocs.set(doc.url, doc);
          }
        }
        state.docTokensUsed += result.tokensUsed;
        turnDocTokens = result.tokensUsed;
      }

      turns.push({
        turn: t,
        action: "TOOL_CALL",
        weights: weightsSnapshot(state.hypotheses),
        toolUsed: toolOutput.tool,
        evidenceAdded: toolOutput.evidenceSummary,
        docTokensUsed: turnDocTokens,
        reasoning: decision.reasoning
      });
      continue;
    }

    if (decision.action === "CONFIRM") {
      const cause = decision.cause?.trim() ?? "";
      const citedEvidence = (decision.citedEvidence ?? []).filter(
        (e) => state.collectedEvidence.includes(e)
      );
      const validCitations = (decision.citations ?? []).filter((url) =>
        retrievedDocs.has(url)
      );

      turns.push({
        turn: t,
        action: "CONFIRM",
        weights: weightsSnapshot(state.hypotheses),
        docTokensUsed: 0,
        reasoning: decision.reasoning
      });

      // Structural gate 1: Evidence closure (cannot fabricate evidence)
      if (!cause || citedEvidence.length === 0) {
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason:
            "P1 CONFIRM rejected: hypothesis lacked verified evidence collected by tools in this session (evidence closure failed).",
          missingObservation:
            "At least one exact evidence string collected via the 4 allowed diagnostic tools",
          modelInvoked: true
        });
        return finish(verdict);
      }

      // Structural gate 2: Cited pinned documentation required
      if (validCitations.length === 0) {
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason:
            "P1 CONFIRM rejected: hypothesis did not cite a version-pinned documentation source retrieved in this session.",
          missingObservation: "At least one non-superseded authoritative documentation citation",
          modelInvoked: true
        });
        return finish(verdict);
      }

      // Structural gate 3: Hard CORS safety block cannot be bypassed by LLM output
      const safety = validateCorsFixText(cause);
      if (!safety.safe) {
        const verdict = VerdictSchema.parse({
          kind: "ABSTAIN",
          reason:
            "P1 CONFIRM rejected: proposed hypothesis violated structural CORS safety checks (FR-5).",
          missingObservation: "A safe fix recommendation without wildcard+credentials or unchecked reflection",
          safetyViolations: safety.violations,
          modelInvoked: true
        });
        return finish(verdict);
      }

      const verdict = VerdictSchema.parse({
        kind: "HYPOTHESIS",
        cause,
        evidence: citedEvidence,
        confidence: decision.confidence ?? 0.5,
        citations: validCitations,
        modelInvoked: true
      });
      return finish(verdict);
    }

    // ASK or REFUSE -> honest ABSTAIN
    turns.push({
      turn: t,
      action: decision.action,
      weights: weightsSnapshot(state.hypotheses),
      docTokensUsed: 0,
      reasoning: decision.reasoning
    });
    const verdict = VerdictSchema.parse({
      kind: "ABSTAIN",
      reason: decision.reasoning,
      missingObservation:
        decision.missingObservation?.trim() ||
        "Additional runtime observation requested by hypothesis loop",
      modelInvoked: true
    });
    return finish(verdict);
  }

  const verdict = VerdictSchema.parse({
    kind: "ABSTAIN",
    reason: `P1 hypothesis loop reached turn budget (${maxTurns}) without closing evidence.`,
    missingObservation: "Discriminating runtime evidence within turn budget",
    modelInvoked: true
  });
  return finish(verdict);
}
