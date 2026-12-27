export type RuleId = "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9";

export interface SafetyViolation {
  code: string;
  message: string;
  field?: string;
  blockedPayload?: string;
}

export interface Receipt {
  replayed: boolean;
  assertion: string;
  passed: boolean;
  replayedAt?: string;
  requestSummary?: string;
  observedValue?: string;
  expectedCondition?: string;
  safetyCheckPassed?: boolean;
  failureReason?: string;
}

export type Verdict =
  | {
      kind: "SETTLED";
      rule: RuleId;
      fix: string;
      receipt: Receipt;
      citations: string[];
      modelInvoked: false;
    }
  | {
      kind: "HYPOTHESIS";
      cause: string;
      evidence: string[];
      confidence: number;
      citations: string[];
      modelInvoked: true;
    }
  | {
      kind: "ABSTAIN";
      reason: string;
      missingObservation: string;
      candidateRule?: RuleId;
      proposedFix?: string;
      safetyViolations?: SafetyViolation[];
      receipt?: Receipt;
      modelInvoked: boolean;
    };

export interface Facts {
  url: string;
  request: {
    method: string;
    headers: Record<string, string>;
    pageOrigin?: string;
    credentialsMode?: string;
  };
  response: {
    status: number;
    mime: string;
    headers: Record<string, string>;
    bodySnippet?: string;
  };
  redirects: Array<{
    from: string;
    to: string;
    status: number;
    acaoPresent?: boolean;
  }>;
  consoleErrors: Array<{
    text: string;
    source?: string;
    cspViolation?: {
      effectiveDirective: string;
      blockedUri: string;
      policy?: string;
    };
  }>;
  preflight?: {
    status: number;
    requestMethod: string;
    requestHeaders: string[];
    headers: Record<string, string>;
  };
  oauthContext?: {
    sentRedirectUri?: string;
    registeredRedirectUris?: string[];
  };
  allowlistOrigins?: string[];
}

export interface HypothesisTurnLog {
  turn: number;
  action: "TOOL_CALL" | "ASK" | "REFUSE" | "CONFIRM";
  weights: Record<string, number>;
  toolUsed?: string;
  evidenceAdded?: string;
  docTokensUsed: number;
  reasoning: string;
}

export interface RunRecord {
  id: string;
  sessionId: string;
  targetUrl: string;
  schemaVersion: string;
  facts: Facts;
  verdict: Verdict;
  receipt?: Receipt;
  matchedRule?: RuleId;
  evidence: string[];
  citations: string[];
  safetyEvents: SafetyViolation[];
  hypothesisTurns?: HypothesisTurnLog[];
  modelInvoked: boolean;
  gateLatencyMs: number;
  createdAt: string;
  updatedAt: string;
  overrides: Array<{
    id: string;
    reason: string;
    originalVerdictKind: Verdict["kind"];
    createdAt: string;
  }>;
}

export interface SessionMetrics {
  sessionId: string;
  total: number;
  gateHitCount: number;
  gateHitRate: number;
  medianGateLatencyMs: number;
  overrideCount: number;
  overrideRate: number;
  byVerdict: {
    SETTLED: number;
    HYPOTHESIS: number;
    ABSTAIN: number;
  };
}
