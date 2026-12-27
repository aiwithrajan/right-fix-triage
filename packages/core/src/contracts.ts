import type { Facts } from "./schemas/facts.js";
import type { Receipt, RuleId } from "./schemas/verdict.js";

export interface CaptureOptions {
  url: string;
  timeoutMs: number;
  allowlistOrigins?: string[];
  oauthContext?: Facts["oauthContext"];
  triggerAction?: "load" | "preflight";
}

export interface FactsCollector {
  readonly mode: "playwright" | "extension";
  collect(opts: CaptureOptions): Promise<Facts>;
}

export interface AssertionResult {
  passed: boolean;
  observedValue: string;
  expectedCondition: string;
}

export interface VerificationPlan {
  rule: RuleId;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
  };
  assertionDescription: string;
  evaluate: (
    response: Facts["response"],
    consoleErrors: Facts["consoleErrors"]
  ) => AssertionResult;
}

export interface Verifier {
  replay(plan: VerificationPlan): Promise<Receipt>;
}
