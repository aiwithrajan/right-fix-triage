import type { GateRule, RuleResult } from "./types.js";

const CITATIONS = [
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/MIME_types"
];

const ASSET_EXTENSION_RE =
  /\.(?:js|mjs|cjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|json|map|xml|txt)$/i;

const HTML_SHELL_RE = /<!doctype\s+html|<html[\s>]|<div\s+id=["'](?:root|app)["']/i;

export const r4SpaShell404: GateRule = {
  id: "R4",
  name: "404 served the SPA shell",
  evaluate(facts): RuleResult {
    let pathname: string;
    try {
      pathname = new URL(facts.url).pathname;
    } catch {
      return { status: "NO_MATCH" };
    }

    const isApiPath = pathname.startsWith("/api/");
    const isAssetPath = ASSET_EXTENSION_RE.test(pathname);
    if (!isApiPath && !isAssetPath) {
      return { status: "NO_MATCH" };
    }

    const mimeIsHtml = facts.response.mime.toLowerCase().includes("text/html");
    const statusCandidate =
      facts.response.status === 200 || facts.response.status === 404;
    if (!mimeIsHtml || !statusCandidate) {
      return { status: "NO_MATCH" };
    }

    const snippet = facts.response.bodySnippet;
    if (snippet === undefined || snippet.trim() === "") {
      return {
        status: "ABSTAIN",
        rule: "R4",
        reason:
          "Asset/API path returned text/html, but response body snippet was unavailable to confirm an SPA shell.",
        missingObservation:
          "Response body snippet (<= 2KB) confirming HTML shell markup",
        evidence: [
          `pathname=${pathname}`,
          `status=${facts.response.status}`,
          `mime=${facts.response.mime}`,
          "bodySnippet=(missing)"
        ],
        citations: CITATIONS
      };
    }

    if (!HTML_SHELL_RE.test(snippet)) {
      return { status: "NO_MATCH" };
    }

    const targetKind = isApiPath ? "API route" : "static asset";
    const fixText = isApiPath
      ? `Exclude '${pathname}' (or '/api/*') from the SPA HTML rewrite fallback so the backend returns JSON or a proper 404 status.`
      : `Fix the asset route, rewrite exclusion, or base path so '${pathname}' returns the actual file with its real MIME type instead of index.html.`;

    return {
      status: "MATCH",
      rule: "R4",
      fix: fixText,
      candidate: {
        summary: fixText
      },
      verificationPlan: {
        rule: "R4",
        request: {
          method: facts.request.method,
          url: facts.url,
          headers: {}
        },
        assertionDescription: `${targetKind} returns 2xx with non-HTML Content-Type`,
        evaluate(response) {
          const isHtml = response.mime.toLowerCase().includes("text/html");
          const okStatus = response.status >= 200 && response.status < 300;
          const okMime = isApiPath
            ? response.mime.toLowerCase().includes("application/json")
            : !isHtml && response.mime.trim().length > 0;
          return {
            passed: okStatus && okMime,
            observedValue: `status=${response.status}; mime=${response.mime || "(absent)"}`,
            expectedCondition: isApiPath
              ? "status 2xx and mime includes application/json"
              : "status 2xx and mime is non-HTML"
          };
        }
      },
      evidence: [
        `pathname=${pathname} (${targetKind})`,
        `status=${facts.response.status}`,
        `mime=${facts.response.mime}`,
        "bodySnippet matched SPA HTML shell marker"
      ],
      citations: CITATIONS
    };
  }
};
