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
}

export interface HypothesisLoopResult {
  verdict: Verdict;
  state: HypothesisState;
  turns: HypothesisTurnLog[];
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

export async function runHypothesisLoop(
  facts: Facts,
  router: LlmRouter,
  opts: HypothesisLoopOptions = {}
): Promise<HypothesisLoopResult> {
  const maxTurns = opts.maxTurns ?? 5;
  const docTokenBudget = opts.docTokenBudget ?? DEFAULT_DOC_TOKEN_BUDGET;
  const retriever = opts.retriever ?? new PinnedSnapshotRetriever();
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

  if (!router.configured) {
    const verdict = VerdictSchema.parse({
      kind: "ABSTAIN",
      reason:
        "P1 hypothesis loop was requested, but no OpenAI-compatible router API key is configured.",
      missingObservation:
        "OPENAI_API_KEY (and optional OPENAI_BASE_URL / OPENAI_MODEL) environment configuration",
      modelInvoked: false
    });
    return { verdict, state, turns };
  }

  for (let t = 1; t <= maxTurns; t += 1) {
    state.turn = t;
    let decision;
    try {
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
      return { verdict, state, turns };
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
        return { verdict, state, turns };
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
        return { verdict, state, turns };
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
        return { verdict, state, turns };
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
        return { verdict, state, turns };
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
        return { verdict, state, turns };
      }

      const verdict = VerdictSchema.parse({
        kind: "HYPOTHESIS",
        cause,
        evidence: citedEvidence,
        confidence: decision.confidence ?? 0.5,
        citations: validCitations,
        modelInvoked: true
      });
      return { verdict, state, turns };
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
    return { verdict, state, turns };
  }

  const verdict = VerdictSchema.parse({
    kind: "ABSTAIN",
    reason: `P1 hypothesis loop reached turn budget (${maxTurns}) without closing evidence.`,
    missingObservation: "Discriminating runtime evidence within turn budget",
    modelInvoked: true
  });
  return { verdict, state, turns };
}
