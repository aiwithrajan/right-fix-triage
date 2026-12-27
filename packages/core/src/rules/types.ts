import type { VerificationPlan } from "../contracts.js";
import type { CandidateFix } from "../safety/index.js";
import type { Facts } from "../schemas/facts.js";
import type {
  AbstainVerdict,
  RuleId,
  SafetyViolation
} from "../schemas/verdict.js";

export type RuleResult =
  | {
      status: "MATCH";
      rule: RuleId;
      fix: string;
      candidate: CandidateFix;
      verificationPlan: VerificationPlan;
      evidence: string[];
      citations: string[];
    }
  | {
      status: "ABSTAIN";
      rule: RuleId;
      reason: string;
      missingObservation: string;
      evidence: string[];
      citations: string[];
      safetyViolations?: SafetyViolation[];
    }
  | {
      status: "NO_MATCH";
    };

export interface GateRule {
  readonly id: RuleId;
  readonly name: string;
  evaluate(facts: Facts): RuleResult;
}

export type GateEvaluation =
  | {
      outcome: "MATCHED";
      rule: RuleId;
      fix: string;
      candidate: CandidateFix;
      verificationPlan: VerificationPlan;
      evidence: string[];
      citations: string[];
      modelInvoked: false;
      gateLatencyMs: number;
    }
  | {
      outcome: "ABSTAIN";
      verdict: AbstainVerdict;
      evidence: string[];
      citations: string[];
      modelInvoked: false;
      gateLatencyMs: number;
    }
  | {
      outcome: "NO_MATCH";
      modelInvoked: false;
      gateLatencyMs: number;
    };
