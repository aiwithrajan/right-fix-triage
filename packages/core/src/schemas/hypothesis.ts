import { z } from "zod";

export const HypothesisActionSchema = z.enum([
  "TOOL_CALL",
  "ASK",
  "REFUSE",
  "CONFIRM"
]);

export const ConstrainedToolNameSchema = z.enum([
  "inspect_console",
  "inspect_network",
  "inspect_redirects",
  "assert_header"
]);

export const HypothesisClusterSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  weight: z.number().min(0).max(1),
  supportingEvidence: z.array(z.string())
});

export const HypothesisStateSchema = z.object({
  sessionHandle: z.string().min(1),
  turn: z.number().int().nonnegative(),
  maxTurns: z.number().int().positive(),
  hypotheses: z.array(HypothesisClusterSchema).min(1),
  collectedEvidence: z.array(z.string()),
  docTokensUsed: z.number().int().nonnegative(),
  docTokenBudget: z.number().int().positive().default(1050)
});

export type HypothesisAction = z.infer<typeof HypothesisActionSchema>;
export type ConstrainedToolName = z.infer<typeof ConstrainedToolNameSchema>;
export type HypothesisCluster = z.infer<typeof HypothesisClusterSchema>;
export type HypothesisState = z.infer<typeof HypothesisStateSchema>;
