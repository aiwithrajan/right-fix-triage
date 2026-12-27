import { EvalScenarioSchema } from "@right-fix-triage/core";
import { z } from "zod";

export const ReplayFixtureSchema = z.object({
  response: z.object({
    status: z.number().int().min(100).max(599),
    mime: z.string(),
    headers: z.record(z.string(), z.string()),
    bodySnippet: z.string().optional()
  }),
  consoleErrors: z
    .array(
      z.object({
        text: z.string(),
        source: z.string().optional(),
        cspViolation: z
          .object({
            effectiveDirective: z.string(),
            blockedUri: z.string(),
            policy: z.string().optional()
          })
          .optional()
      })
    )
    .default([])
});

export const HarnessScenarioSchema = EvalScenarioSchema.extend({
  replayFixture: ReplayFixtureSchema.optional()
});

export type HarnessScenario = z.infer<typeof HarnessScenarioSchema>;
