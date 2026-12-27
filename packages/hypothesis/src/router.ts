import {
  ConstrainedToolNameSchema,
  HypothesisActionSchema,
  type Facts,
  type HypothesisState
} from "@right-fix-triage/core";
import { z } from "zod";
import type { PinnedDoc } from "./retrieval.js";

export const TurnDecisionSchema = z.object({
  action: HypothesisActionSchema,
  reasoning: z.string().min(1),
  // Updated hypothesis weights h_t keyed by cluster id
  weights: z.record(z.string(), z.number().min(0).max(1)).optional(),
  // Required when action === "TOOL_CALL"
  toolCall: z
    .object({
      tool: ConstrainedToolNameSchema,
      sessionHandle: z.string().min(1),
      filter: z.string().optional(),
      urlPattern: z.string().optional(),
      url: z.string().optional(),
      header: z.string().optional(),
      expected: z.string().optional()
    })
    .optional(),
  docQuery: z.string().optional(),
  // Required when action === "CONFIRM"
  cause: z.string().optional(),
  citedEvidence: z.array(z.string()).optional(),
  citations: z.array(z.string().url()).optional(),
  confidence: z.number().min(0).max(1).optional(),
  // Used when action === "ASK" or "REFUSE"
  missingObservation: z.string().optional()
});

export type TurnDecision = z.infer<typeof TurnDecisionSchema>;

export interface RouterTurnInput {
  facts: Facts;
  state: HypothesisState;
  availableDocs: readonly PinnedDoc[];
}

export interface LlmRouter {
  readonly configured: boolean;
  nextTurn(input: RouterTurnInput): Promise<TurnDecision>;
}

export interface OpenAICompatibleConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  maxTokens?: number;
}

const SYSTEM_PROMPT = [
  "You are Right Fix Triage's constrained P1 hypothesis engine.",
  "Output ONLY a JSON object matching TurnDecisionSchema.",
  "Allowed actions: TOOL_CALL, ASK, REFUSE, CONFIRM.",
  "Allowed tools ONLY: inspect_console, inspect_network, inspect_redirects, assert_header.",
  "Every toolCall MUST echo the exact opaque sessionHandle provided in state.",
  "Never recommend Access-Control-Allow-Origin: * with credentials or unchecked Origin reflection.",
  "Do NOT CONFIRM without citing exact strings from state.collectedEvidence AND at least one URL from availableDocs.",
  "If discriminating evidence is unavailable, output ASK or REFUSE with missingObservation."
].join(" ");

export class OpenAICompatibleRouter implements LlmRouter {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens: number;

  constructor(config: OpenAICompatibleConfig = {}) {
    this.baseUrl = (
      config.baseUrl ??
      process.env["OPENAI_BASE_URL"] ??
      "https://api.openai.com/v1"
    ).replace(/\/+$/, "");
    this.apiKey = config.apiKey ?? process.env["OPENAI_API_KEY"];
    this.model = config.model ?? process.env["OPENAI_MODEL"] ?? "gpt-4o-mini";
    this.timeoutMs = config.timeoutMs ?? 8000;
    this.maxTokens = config.maxTokens ?? 300;
  }

  get configured(): boolean {
    return typeof this.apiKey === "string" && this.apiKey.trim().length > 0;
  }

  async nextTurn(input: RouterTurnInput): Promise<TurnDecision> {
    if (!this.configured) {
      throw new Error("OPENAI_API_KEY is not configured for P1 hypothesis loop.");
    }

    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        max_tokens: this.maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              factsSummary: {
                url: input.facts.url,
                method: input.facts.request.method,
                status: input.facts.response.status,
                mime: input.facts.response.mime,
                redirects: input.facts.redirects.length,
                consoleErrors: input.facts.consoleErrors.length
              },
              state: input.state,
              availableDocs: input.availableDocs.map((d) => ({
                title: d.title,
                url: d.url,
                version: d.version,
                snippet: d.snippet
              }))
            })
          }
        ]
      }),
      signal: AbortSignal.timeout(this.timeoutMs)
    });

    if (!res.ok) {
      throw new Error(`LLM router returned HTTP ${res.status}`);
    }

    const payload = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    if (!rawContent) {
      throw new Error("LLM router returned empty message content.");
    }

    return TurnDecisionSchema.parse(JSON.parse(rawContent));
  }
}
