export interface PinnedDoc {
  id: string;
  title: string;
  url: string;
  version: string;
  validFrom: string;
  superseded: boolean;
  tags: string[];
  snippet: string;
  estimatedTokens: number;
}

export interface RetrievalResult {
  docs: PinnedDoc[];
  tokensUsed: number;
  truncated: boolean;
}

export interface DocsRetriever {
  lookup(query: string, tokenBudget?: number): Promise<RetrievalResult>;
}

/**
 * Curated, version-pinned authoritative documentation snapshot ONLY.
 * Zero blog posts; superseded entries are excluded structurally.
 */
export const PINNED_DOCS_SNAPSHOT: readonly PinnedDoc[] = [
  {
    id: "mdn-cors-missing-allow-origin",
    title: "MDN: CORS header 'Access-Control-Allow-Origin' missing",
    url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS/Errors/CORSMissingAllowOrigin",
    version: "mdn-2026-12",
    validFrom: "2020-01-01",
    superseded: false,
    tags: ["cors", "acao", "origin", "fetch", "vary"],
    snippet:
      "Private APIs should never use '*'. When echoing a specific Origin header, validate it against an exact allowlist and include Vary: Origin.",
    estimatedTokens: 110
  },
  {
    id: "owasp-cors-cheat-sheet",
    title: "OWASP CORS Security Cheat Sheet",
    url: "https://cheatsheetseries.owasp.org/cheatsheets/CORS_Security_Cheat_Sheet.html",
    version: "owasp-2026",
    validFrom: "2021-01-01",
    superseded: false,
    tags: ["cors", "credentials", "reflection", "security", "origin"],
    snippet:
      "Do not reflect arbitrary Origin headers without exact allowlist verification. Never combine Access-Control-Allow-Origin: * with credentials.",
    estimatedTokens: 115
  },
  {
    id: "rfc-6749-redirect-uri",
    title: "RFC 6749 §3.1.2.3: OAuth Redirect URI Comparison",
    url: "https://www.rfc-editor.org/info/rfc6749/",
    version: "rfc6749",
    validFrom: "2012-10-01",
    superseded: false,
    tags: ["oauth", "redirect_uri", "mismatch", "callback", "scheme"],
    snippet:
      "Authorization servers MUST compare the redirect URI using simple byte-for-byte string comparison (scheme, host case, path, and trailing slash must match).",
    estimatedTokens: 120
  },
  {
    id: "mdn-x-forwarded-proto",
    title: "MDN: X-Forwarded-Proto header",
    url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Forwarded-Proto",
    version: "mdn-2026-12",
    validFrom: "2019-01-01",
    superseded: false,
    tags: ["proxy", "tls", "502", "500", "redirect", "https", "scheme"],
    snippet:
      "When TLS terminates at a load balancer, the origin sees only its internal hop. Check whether X-Forwarded-Proto is forwarded and trusted by the framework.",
    estimatedTokens: 125
  },
  {
    id: "chrome-local-network-access",
    title: "Chrome for Developers: Local Network Access permission prompt",
    url: "https://developer.chrome.com/blog/local-network-access",
    version: "chrome-142",
    validFrom: "2025-10-01",
    superseded: false,
    tags: ["fetch", "failed to fetch", "localhost", "loopback", "permission", "lna"],
    snippet:
      "From Chrome 142, public HTTPS pages calling local-network or loopback addresses require a user-granted Local Network Access permission prompt.",
    estimatedTokens: 115
  },
  {
    id: "12factor-config",
    title: "12-Factor App: Config",
    url: "https://12factor.net/config",
    version: "12factor-v1",
    validFrom: "2011-01-01",
    superseded: false,
    tags: ["env", "deploy", "500", "502", "configuration"],
    snippet:
      "Store config strictly in environment variables. Verify required keys survived deployment before restarting failing services.",
    estimatedTokens: 90
  },
  {
    id: "legacy-oauth-oob-deprecated",
    title: "Deprecated OAuth OOB flow (superseded)",
    url: "https://developers.google.com/identity/protocols/oauth2/web-server",
    version: "oob-legacy",
    validFrom: "2015-01-01",
    superseded: true,
    tags: ["oauth", "oob", "deprecated", "redirect_uri"],
    snippet:
      "Superseded entry included to confirm retrieval filters out superseded documentation.",
    estimatedTokens: 80
  }
];

export const DEFAULT_DOC_TOKEN_BUDGET = 1050;

export class PinnedSnapshotRetriever implements DocsRetriever {
  private readonly docs: readonly PinnedDoc[];

  constructor(docs: readonly PinnedDoc[] = PINNED_DOCS_SNAPSHOT) {
    this.docs = docs;
  }

  async lookup(
    query: string,
    tokenBudget = DEFAULT_DOC_TOKEN_BUDGET
  ): Promise<RetrievalResult> {
    const terms = query
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((t) => t.length >= 2);

    const scored = this.docs
      .filter((doc) => !doc.superseded)
      .map((doc) => {
        const haystack = `${doc.title} ${doc.tags.join(" ")} ${doc.snippet}`.toLowerCase();
        const score = terms.reduce(
          (acc, term) => acc + (haystack.includes(term) ? 1 : 0),
          0
        );
        return { doc, score };
      })
      .filter((item) => item.score > 0 || terms.length === 0)
      .sort((a, b) => b.score - a.score);

    const selected: PinnedDoc[] = [];
    let tokensUsed = 0;
    let truncated = false;

    for (const { doc } of scored) {
      if (tokensUsed + doc.estimatedTokens > tokenBudget) {
        truncated = true;
        continue;
      }
      selected.push(doc);
      tokensUsed += doc.estimatedTokens;
    }

    return { docs: selected, tokensUsed, truncated };
  }
}
