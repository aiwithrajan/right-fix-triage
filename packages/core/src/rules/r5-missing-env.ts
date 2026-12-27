import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = ["https://12factor.net/config"];

const ENV_KEY_PATTERNS: RegExp[] = [
  /missing\s+(?:required\s+)?env(?:ironment)?\s+var(?:iable)?[:\s]+["']?([A-Z][A-Z0-9_]{2,})["']?/i,
  /process\.env\.([A-Z][A-Z0-9_]{2,})\s+is\s+(?:not\s+defined|undefined|missing|not\s+set)/i,
  /env(?:ironment)?\s+var(?:iable)?\s+["']?([A-Z][A-Z0-9_]{2,})["']?\s+(?:is\s+)?(?:missing|not\s+set|required|undefined)/i
];

const ENV_CLUE_RE =
  /\b(?:process\.env|environment\s+variable|missing\s+env|env\s+var|config(?:uration)?\s+key)\b/i;

function extractEnvKey(text: string): string | null {
  for (const pattern of ENV_KEY_PATTERNS) {
    const match = pattern.exec(text);
    const key = match?.[1];
    if (key) {
      return key;
    }
  }
  return null;
}

export const r5MissingEnv: GateRule = {
  id: "R5",
  name: "Missing environment variable after deploy",
  evaluate(facts): RuleResult {
    if (facts.response.status !== 500 && facts.response.status !== 502) {
      return { status: "NO_MATCH" };
    }

    const combinedText = [
      facts.response.bodySnippet ?? "",
      ...facts.consoleErrors.map((e) => e.text)
    ].join("\n");

    const extractedKey = extractEnvKey(combinedText);
    const hasEnvClue = extractedKey !== null || ENV_CLUE_RE.test(combinedText);

    if (!hasEnvClue) {
      return { status: "NO_MATCH" };
    }

    if (!facts.stack || facts.stack.frames.length === 0 || facts.stack.sourceMapped !== true) {
      return {
        status: "ABSTAIN",
        rule: "R5",
        reason:
          "500/502 error suggests a missing configuration key, but the stack trace is missing or not source-mapped.",
        missingObservation:
          "Source-mapped stack trace (stack.sourceMapped === true) confirming the failing configuration lookup",
        evidence: [
          `status=${facts.response.status}`,
          `keyHint=${extractedKey ?? "(none)"}`,
          `stackSourceMapped=${String(facts.stack?.sourceMapped ?? false)}`
        ],
        citations: CITATIONS
      };
    }

    if (!extractedKey) {
      return {
        status: "ABSTAIN",
        rule: "R5",
        reason:
          "500/502 error indicates a missing environment/config value, but no exact variable key name was reported.",
        missingObservation: "Exact missing environment variable key name",
        evidence: [
          `status=${facts.response.status}`,
          "stackSourceMapped=true",
          "extractedKey=(missing)"
        ],
        citations: CITATIONS
      };
    }

    const fixText = `Set the missing environment variable '${extractedKey}' in the deployment environment and redeploy.`;

    return {
      status: "MATCH",
      rule: "R5",
      fix: fixText,
      candidate: {
        summary: fixText
      },
      verificationPlan: {
        rule: "R5",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `Replayed request returns 2xx after setting ${extractedKey}`,
        evaluate(response) {
          const passed = response.status >= 200 && response.status < 300;
          return {
            passed,
            observedValue: `status=${response.status}`,
            expectedCondition: "status in 200..299"
          };
        }
      },
      evidence: [
        `status=${facts.response.status}`,
        `missingKey=${extractedKey}`,
        "stackSourceMapped=true"
      ],
      citations: CITATIONS
    };
  }
};
