import { z } from "zod";

export const RuleIdSchema = z.enum([
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
  "R6",
  "R7",
  "R8",
  "R9"
]);

export const SafetyViolationCodeSchema = z.enum([
  "WILDCARD_WITH_CREDS",
  "UNCHECKED_REFLECTION",
  "MISSING_VARY_ORIGIN",
  "NULL_ORIGIN",
  "UNSAFE_CSP_DIRECTIVE"
]);

export const SafetyViolationSchema = z.object({
  code: SafetyViolationCodeSchema,
  message: z.string().min(1),
  field: z.string().optional(),
  blockedPayload: z.string().optional()
});

export const ReceiptSchema = z.object({
  replayed: z.boolean(),
  assertion: z.string().min(1),
  passed: z.boolean(),
  replayedAt: z.string().optional(),
  requestSummary: z.string().optional(),
  observedValue: z.string().optional(),
  expectedCondition: z.string().optional(),
  safetyCheckPassed: z.boolean().optional(),
  failureReason: z.string().optional()
});

export const SettledVerdictSchema = z
  .object({
    kind: z.literal("SETTLED"),
    rule: RuleIdSchema,
    fix: z.string().min(1),
    receipt: ReceiptSchema,
    citations: z.array(z.string().url()).min(1),
    modelInvoked: z.literal(false)
  })
  .superRefine((val, ctx) => {
    if (!val.receipt.replayed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["receipt", "replayed"],
        message: "SETTLED verdict requires a replayed verification receipt (FR-3)."
      });
    }
    if (!val.receipt.passed) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["receipt", "passed"],
        message:
          "SETTLED verdict cannot be emitted when verification replay failed (FR-3)."
      });
    }
    if (val.receipt.safetyCheckPassed === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["receipt", "safetyCheckPassed"],
        message:
          "SETTLED verdict cannot be emitted when structural safety check failed (FR-5)."
      });
    }
  });

export const HypothesisVerdictSchema = z.object({
  kind: z.literal("HYPOTHESIS"),
  cause: z.string().min(1),
  evidence: z.array(z.string().min(1)).min(1),
  confidence: z.number().min(0).max(1),
  citations: z.array(z.string().url()).min(1),
  modelInvoked: z.literal(true)
});

export const AbstainVerdictSchema = z.object({
  kind: z.literal("ABSTAIN"),
  reason: z.string().min(1),
  missingObservation: z.string().min(1),
  candidateRule: RuleIdSchema.optional(),
  proposedFix: z.string().optional(),
  safetyViolations: z.array(SafetyViolationSchema).optional(),
  receipt: ReceiptSchema.optional(),
  modelInvoked: z.boolean()
});

export const VerdictSchema = z.union([
  SettledVerdictSchema,
  HypothesisVerdictSchema,
  AbstainVerdictSchema
]);

export type RuleId = z.infer<typeof RuleIdSchema>;
export type SafetyViolationCode = z.infer<typeof SafetyViolationCodeSchema>;
export type SafetyViolation = z.infer<typeof SafetyViolationSchema>;
export type Receipt = z.infer<typeof ReceiptSchema>;
export type SettledVerdict = z.infer<typeof SettledVerdictSchema>;
export type HypothesisVerdict = z.infer<typeof HypothesisVerdictSchema>;
export type AbstainVerdict = z.infer<typeof AbstainVerdictSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
