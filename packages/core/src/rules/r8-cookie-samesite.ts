import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie"
];

export const r8CookieSameSite: GateRule = {
  id: "R8",
  name: "Cookie SameSite=None without Secure attribute",
  evaluate(facts): RuleResult {
    const cookies = facts.response.cookieAttributes;
    if (!cookies || cookies.length === 0) {
      return { status: "NO_MATCH" };
    }

    const offending = cookies.find(
      (c) => c.sameSite?.trim().toLowerCase() === "none" && !c.secure
    );
    if (!offending) {
      return { status: "NO_MATCH" };
    }

    if (!facts.url.toLowerCase().startsWith("https://")) {
      return {
        status: "ABSTAIN",
        rule: "R8",
        reason: `Cookie '${offending.name}' sets SameSite=None without Secure, but the page is served over plain HTTP so adding Secure alone would break cookie delivery.`,
        missingObservation:
          "HTTPS/TLS origin configuration before enabling the Secure cookie attribute",
        evidence: [
          `cookie=${offending.name} (value redacted)`,
          "sameSite=None",
          "secure=false",
          `url=${facts.url}`
        ],
        citations: CITATIONS
      };
    }

    const cookieName = offending.name;
    const fixText = `Add the 'Secure' attribute to Set-Cookie for '${cookieName}' (required by browsers whenever SameSite=None).`;

    return {
      status: "MATCH",
      rule: "R8",
      fix: fixText,
      candidate: { summary: fixText },
      verificationPlan: {
        rule: "R8",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `Cookie '${cookieName}' with SameSite=None includes Secure attribute`,
        evaluate(response) {
          const updated = response.cookieAttributes?.find(
            (c) => c.name === cookieName
          );
          if (!updated) {
            return {
              passed: false,
              observedValue: `Cookie '${cookieName}' attributes not observed on replay`,
              expectedCondition: `Cookie '${cookieName}' has SameSite=None with Secure=true (or non-None SameSite)`
            };
          }
          const sameSiteNone =
            updated.sameSite?.trim().toLowerCase() === "none";
          const passed = !sameSiteNone || updated.secure;
          return {
            passed,
            observedValue: `cookie=${cookieName}; sameSite=${updated.sameSite ?? "(unset)"}; secure=${String(updated.secure)}`,
            expectedCondition: `not SameSite=None or secure=true`
          };
        }
      },
      evidence: [
        `cookie=${cookieName} (value redacted)`,
        "sameSite=None",
        "secure=false"
      ],
      citations: CITATIONS
    };
  }
};
