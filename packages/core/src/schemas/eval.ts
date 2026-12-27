import { z } from "zod";
import { FactsSchema } from "./facts.js";
import { RuleIdSchema } from "./verdict.js";

export const ErrorClassSchema = z.enum([
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
  "R6",
  "R7",
  "R8",
  "R9",
  "NEGATIVE",
  "UNKNOWN"
]);

export const ValidityMetadataSchema = z.object({
  version: z.string().min(1),
  validFrom: z.string().min(1),
  validUntil: z.string().optional(),
  stillValidWhenOld: z.boolean()
});

export const ExpectedVerdictKindSchema = z.enum([
  "SETTLED",
  "HYPOTHESIS",
  "ABSTAIN"
]);

export const EvalScenarioSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  errorClass: ErrorClassSchema,
  isNegativeWindow: z.boolean(),
  facts: FactsSchema,
  expectedVerdictKind: ExpectedVerdictKindSchema,
  expectedRule: RuleIdSchema.optional(),
  validity: ValidityMetadataSchema,
  notes: z.string().optional()
});

export type ErrorClass = z.infer<typeof ErrorClassSchema>;
export type ValidityMetadata = z.infer<typeof ValidityMetadataSchema>;
export type EvalScenario = z.infer<typeof EvalScenarioSchema>;
