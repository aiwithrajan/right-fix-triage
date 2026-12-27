import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.chrome.com/blog/local-network-access"
];

const LNA_ERROR_RE =
  /permission\s+was\s+denied\s+for\s+this\s+request\s+to\s+access\s+the\s+['"](unknown|local-network|loopback)['"]\s+address\s+space/i;

export const r9ChromeLna: GateRule = {
  id: "R9",
  name: "Chrome Local Network Access permission block",
  evaluate(facts): RuleResult {
    let addressSpace: string | null = null;
    for (const err of facts.consoleErrors) {
      const match = LNA_ERROR_RE.exec(err.text);
      if (match?.[1]) {
        addressSpace = match[1].toLowerCase();
        break;
      }
    }

    if (!addressSpace) {
      return { status: "NO_MATCH" };
    }

    if (!facts.url.toLowerCase().startsWith("https://")) {
      return {
        status: "ABSTAIN",
        rule: "R9",
        reason:
          "Local Network Access denial was logged, but the initiating page is not HTTPS — verify secure-context origin first.",
        missingObservation: "HTTPS initiating page origin for Chrome LNA check",
        evidence: [`addressSpace=${addressSpace}`, `url=${facts.url}`],
        citations: CITATIONS
      };
    }

    const fixText = `Grant Chrome's Local Network Access permission prompt for '${new URL(facts.url).origin}' (address space: '${addressSpace}'), or expose the target endpoint over a public HTTPS origin.`;

    return {
      status: "MATCH",
      rule: "R9",
      fix: fixText,
      candidate: { summary: fixText },
      verificationPlan: {
        rule: "R9",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `No Chrome Local Network Access denial for '${addressSpace}' address space`,
        evaluate(_response, consoleErrors) {
          const stillDenied = consoleErrors.some((e) => LNA_ERROR_RE.test(e.text));
          return {
            passed: !stillDenied,
            observedValue: stillDenied
              ? `LNA permission denied for '${addressSpace}' address space`
              : "No LNA permission denial observed",
            expectedCondition: `Zero Chrome LNA permission-denied console errors`
          };
        }
      },
      evidence: [
        `addressSpace=${addressSpace}`,
        `pageOrigin=${new URL(facts.url).origin}`
      ],
      citations: CITATIONS
    };
  }
};
