import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://www.rfc-editor.org/info/rfc6749/",
  "https://developers.google.com/identity/protocols/oauth2/web-server"
];

function describeDiff(sent: string, registered: string[]): string {
  const sentLower = sent.toLowerCase();
  for (const reg of registered) {
    if (sent.length + 1 === reg.length && reg === `${sent}/`) {
      return `Trailing slash missing (sent '${sent}', registered '${reg}').`;
    }
    if (reg.length + 1 === sent.length && sent === `${reg}/`) {
      return `Extra trailing slash (sent '${sent}', registered '${reg}').`;
    }
    if (
      sent.replace(/^http:\/\//i, "https://") === reg ||
      sent.replace(/^https:\/\//i, "http://") === reg
    ) {
      return `Scheme mismatch http vs https (sent '${sent}', registered '${reg}').`;
    }
    if (sentLower === reg.toLowerCase()) {
      return `Case mismatch (sent '${sent}', registered '${reg}').`;
    }
  }
  return `No byte-for-byte match among ${registered.length} registered URI(s).`;
}

export const r2RedirectUri: GateRule = {
  id: "R2",
  name: "OAuth redirect URI mismatch",
  evaluate(facts): RuleResult {
    const urlHasMismatch = (() => {
      try {
        const parsed = new URL(facts.url);
        return parsed.searchParams.get("error") === "redirect_uri_mismatch";
      } catch {
        return false;
      }
    })();

    const bodyHasMismatch = (facts.response.bodySnippet ?? "")
      .toLowerCase()
      .includes("redirect_uri_mismatch");
    const consoleHasMismatch = facts.consoleErrors.some((e) =>
      e.text.toLowerCase().includes("redirect_uri_mismatch")
    );
    const hasMismatchSignal =
      urlHasMismatch || bodyHasMismatch || consoleHasMismatch;

    const sentRedirectUri = facts.oauthContext?.sentRedirectUri;
    const registered = facts.oauthContext?.registeredRedirectUris;

    if (!hasMismatchSignal && !sentRedirectUri) {
      return { status: "NO_MATCH" };
    }

    if (!sentRedirectUri) {
      return {
        status: "ABSTAIN",
        rule: "R2",
        reason:
          "OAuth redirect_uri_mismatch signal observed, but the exact redirect_uri sent by the browser was not captured.",
        missingObservation:
          "Exact redirect_uri parameter sent by the browser in the authorization request",
        evidence: ["errorSignal=redirect_uri_mismatch", "sentRedirectUri=(missing)"],
        citations: CITATIONS
      };
    }

    if (!registered || registered.length === 0) {
      return {
        status: "ABSTAIN",
        rule: "R2",
        reason:
          "Provider's registered redirect URI list is not visible to the tool.",
        missingObservation:
          "Provider's authorized redirect URI list (oauthContext.registeredRedirectUris)",
        evidence: [
          `sentRedirectUri=${sentRedirectUri}`,
          "registeredRedirectUris=(unavailable)"
        ],
        citations: CITATIONS
      };
    }

    // RFC 6749 §3.1.2.3: exact simple string comparison (no normalization)
    if (registered.includes(sentRedirectUri)) {
      return { status: "NO_MATCH" };
    }

    const diffHint = describeDiff(sentRedirectUri, registered);
    const fixText = `Register the exact string '${sentRedirectUri}' at the OAuth provider (matching scheme, case, and trailing slash byte-for-byte), or update the client to send one of the registered URIs. ${diffHint}`;

    return {
      status: "MATCH",
      rule: "R2",
      fix: fixText,
      candidate: {
        summary: fixText
      },
      verificationPlan: {
        rule: "R2",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription:
          "Authorization request no longer returns redirect_uri_mismatch",
        evaluate(response, consoleErrors) {
          const stillInBody = (response.bodySnippet ?? "")
            .toLowerCase()
            .includes("redirect_uri_mismatch");
          const stillInConsole = consoleErrors.some((e) =>
            e.text.toLowerCase().includes("redirect_uri_mismatch")
          );
          const passed =
            response.status < 400 && !stillInBody && !stillInConsole;
          return {
            passed,
            observedValue: `status=${response.status}; bodyMismatch=${String(stillInBody)}; consoleMismatch=${String(stillInConsole)}`,
            expectedCondition: "status < 400 and no redirect_uri_mismatch error"
          };
        }
      },
      evidence: [
        `sentRedirectUri=${sentRedirectUri}`,
        `registeredCount=${registered.length}`,
        diffHint
      ],
      citations: CITATIONS
    };
  }
};
