import { zodToJsonSchema } from "zod-to-json-schema";
import { FactsSchema } from "./facts.js";
import { ReceiptSchema, VerdictSchema } from "./verdict.js";
import { HypothesisStateSchema } from "./hypothesis.js";
import { EvalScenarioSchema } from "./eval.js";

export * from "./facts.js";
export * from "./verdict.js";
export * from "./hypothesis.js";
export * from "./eval.js";

export function buildJsonSchemas(): Record<string, unknown> {
  return {
    facts: zodToJsonSchema(FactsSchema, "Facts"),
    receipt: zodToJsonSchema(ReceiptSchema, "Receipt"),
    verdict: zodToJsonSchema(VerdictSchema, "Verdict"),
    hypothesisState: zodToJsonSchema(HypothesisStateSchema, "HypothesisState"),
    evalScenario: zodToJsonSchema(EvalScenarioSchema, "EvalScenario")
  };
}
