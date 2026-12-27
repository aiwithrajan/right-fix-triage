import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/Security/Mixed_content"
];

const MIXED_CONTENT_RE =
  /mixed\s+content:[\s\S]*?(http:\/\/[^\s'"<>]+)/i;

function isLocalHostUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export const r7MixedContent: GateRule = {
  id: "R7",
  name: "Mixed content block (HTTPS page loading HTTP resource)",
  evaluate(facts): RuleResult {
    if (!facts.url.toLowerCase().startsWith("https://")) {
      return { status: "NO_MATCH" };
    }

    let blockedHttpUrl: string | null = null;
    for (const err of facts.consoleErrors) {
      const match = MIXED_CONTENT_RE.exec(err.text);
      if (match?.[1]) {
        blockedHttpUrl = match[1];
        break;
      }
    }

    if (!blockedHttpUrl) {
      return { status: "NO_MATCH" };
    }

    if (isLocalHostUrl(blockedHttpUrl)) {
      return {
        status: "ABSTAIN",
        rule: "R7",
        reason:
          "Mixed content targets a localhost/loopback URL, which may be an intentional local dev service (not a TLS config typo).",
        missingObservation:
          "HTTPS endpoint URL or Local Network Access permission confirmation for the local dev server",
        evidence: [`pageUrl=${facts.url}`, `blockedHttpUrl=${blockedHttpUrl}`],
        citations: CITATIONS
      };
    }

    const upgradedUrl = blockedHttpUrl.replace(/^http:\/\//i, "https://");
    const fixText = `Upgrade the insecure resource URL from '${blockedHttpUrl}' to '${upgradedUrl}' (after confirming the target supports HTTPS).`;

    return {
      status: "MATCH",
      rule: "R7",
      fix: fixText,
      candidate: { summary: fixText },
      verificationPlan: {
        rule: "R7",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `No mixed-content console error for '${blockedHttpUrl}'`,
        evaluate(_response, consoleErrors) {
          const stillMixed = consoleErrors.some((e) =>
            e.text.toLowerCase().includes(blockedHttpUrl!.toLowerCase()) &&
            /mixed\s+content/i.test(e.text)
          );
          return {
            passed: !stillMixed,
            observedValue: stillMixed
              ? `Mixed content error still present for ${blockedHttpUrl}`
              : "No matching mixed-content console error",
            expectedCondition: `Zero mixed-content errors for ${blockedHttpUrl}`
          };
        }
      },
      evidence: [`pageUrl=${facts.url}`, `blockedHttpUrl=${blockedHttpUrl}`],
      citations: CITATIONS
    };
  }
};
