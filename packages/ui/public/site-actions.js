/**
 * Right Fix Triage — Registered Local Site Actions (Open Agentic Web MVP Spec)
 * Executes deterministically in the browser with zero backend required for
 * safety auditing, rule catalog inspection, and local CORS/CSP checks.
 */

export const SUPPORTED_RULES = [
  { id: "R3", name: "Preflight failure", refuseWhen: "OPTIONS preflight served from cache or intercepted by unobservable proxy" },
  { id: "R1", name: "CORS header missing", refuseWhen: "Origin is 'null', redirect hop stripped ACAO, or allowlistOrigins missing" },
  { id: "R2", name: "OAuth redirect URI mismatch", refuseWhen: "Provider's registered redirect URI list is unavailable" },
  { id: "R4", name: "404 served SPA shell", refuseWhen: "Response body snippet missing to confirm HTML shell markup" },
  { id: "R5", name: "Missing env var after deploy", refuseWhen: "Stack trace is not source-mapped or key name is missing" },
  { id: "R6", name: "CSP directive block", refuseWhen: "Fix would require unsafe-inline / unsafe-eval or non-http(s) origin" },
  { id: "R7", name: "Mixed content block", refuseWhen: "Blocked http:// URL targets localhost/loopback" },
  { id: "R8", name: "Cookie SameSite=None without Secure", refuseWhen: "Page is served over plain http:// (attributes only; values redacted)" },
  { id: "R9", name: "Chrome Local Network Access block", refuseWhen: "Initiating page is non-HTTPS" }
];

function canonicalOrigin(raw) {
  const trimmed = String(raw ?? "").trim();
  if (trimmed === "null") return "null";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function checkCorsSafetyLocal(args = {}) {
  const acao = String(args.acao ?? "").trim();
  const acac = String(args.acac ?? "").trim().toLowerCase();
  const vary = String(args.vary ?? "").toLowerCase();
  const allowlist = Array.isArray(args.allowlistOrigins)
    ? args.allowlistOrigins.map(canonicalOrigin).filter((x) => x && x !== "null")
    : [];

  const violations = [];
  if (acao === "*" && acac === "true") {
    violations.push({
      code: "WILDCARD_WITH_CREDS",
      message: "Access-Control-Allow-Origin: * combined with Access-Control-Allow-Credentials: true is forbidden."
    });
  }
  if (acao && acao !== "*") {
    if (acao.toLowerCase() === "null") {
      violations.push({
        code: "NULL_ORIGIN",
        message: "Allowing Origin 'null' is forbidden."
      });
    } else {
      const canon = canonicalOrigin(acao);
      if (!canon || !allowlist.includes(canon)) {
        violations.push({
          code: "UNCHECKED_REFLECTION",
          message: `Origin '${acao}' is not an exact match in allowlistOrigins.`
        });
      }
      const varyTokens = vary.split(",").map((t) => t.trim()).filter(Boolean);
      if (!varyTokens.includes("origin")) {
        violations.push({
          code: "MISSING_VARY_ORIGIN",
          message: "Echoing an allowlisted Origin requires 'Vary: Origin'."
        });
      }
    }
  }

  return {
    safe: violations.length === 0,
    verdict: violations.length === 0 ? "PASS" : "ABSTAIN",
    violations,
    citation: "https://cheatsheetseries.owasp.org/cheatsheets/CORS_Security_Cheat_Sheet.html"
  };
}

export function checkCspSafetyLocal(args = {}) {
  const directive = String(args.directive ?? "script-src").trim().toLowerCase();
  const source = String(args.source ?? "").trim().toLowerCase();
  const forbidden = new Set([
    "'unsafe-inline'",
    "'unsafe-eval'",
    "'wasm-unsafe-eval'",
    "unsafe-inline",
    "unsafe-eval",
    "wasm-unsafe-eval"
  ]);
  const broad = new Set(["*", "data:", "blob:", "http:", "https:", "javascript:"]);
  const strictDirs = new Set([
    "default-src",
    "script-src",
    "script-src-elem",
    "script-src-attr",
    "object-src",
    "base-uri"
  ]);

  const violations = [];
  if (forbidden.has(source)) {
    violations.push({
      code: "UNSAFE_CSP_DIRECTIVE",
      message: `Adding '${source}' to '${directive}' weakens CSP policy and is refused.`
    });
  } else if (strictDirs.has(directive) && broad.has(source)) {
    violations.push({
      code: "UNSAFE_CSP_DIRECTIVE",
      message: `Broad wildcard/scheme '${source}' on '${directive}' weakens CSP policy and is refused.`
    });
  }

  return {
    safe: violations.length === 0,
    verdict: violations.length === 0 ? "PASS" : "ABSTAIN",
    violations,
    citation: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP"
  };
}

export function evaluateRulesLocal(args = {}) {
  const url = String(args.url ?? "").trim();
  const requestOrigin = String(args.origin ?? "").trim();
  const acao = String(args.acao ?? "").trim();
  const allowlist = Array.isArray(args.allowlistOrigins) ? args.allowlistOrigins : [];

  if (!url) {
    return {
      verdict: "ABSTAIN",
      reason: "Missing target URL.",
      missingObservation: "url (http:// or https://)"
    };
  }
  const respOrigin = canonicalOrigin(url);
  if (requestOrigin && respOrigin && canonicalOrigin(requestOrigin) !== respOrigin && !acao) {
    const check = checkCorsSafetyLocal({
      acao: requestOrigin,
      acac: args.credentials ? "true" : "false",
      vary: "Origin",
      allowlistOrigins: allowlist
    });
    if (!check.safe) {
      return {
        verdict: "ABSTAIN",
        candidateRule: "R1",
        reason: "Cannot emit Access-Control-Allow-Origin without exact allowlist confirmation.",
        missingObservation: `Explicit allowlistOrigins entry matching '${requestOrigin}'`,
        violations: check.violations
      };
    }
    return {
      verdict: "PENDING_REPLAY",
      candidateRule: "R1",
      proposedFix: `Add 'Access-Control-Allow-Origin: ${requestOrigin}' and 'Vary: Origin' (exact allowlist match).`,
      missingObservation: "Passing live replay receipt via /api/triage (FR-3)."
    };
  }
  return {
    verdict: "ABSTAIN",
    reason: "Provide cross-origin header details or run live triage via the companion daemon.",
    missingObservation: "Live HTTP headers, redirect chain, and console errors"
  };
}

export const SITE_ACTIONS = [
  {
    name: "list_supported_rules",
    purpose: "Returns the 9 deterministic triage rules (R1-R9) and their refusal conditions.",
    effect: "read",
    schema: { type: "object", properties: {} },
    handler: async () => ({ rules: SUPPORTED_RULES })
  },
  {
    name: "check_cors_safety_local",
    purpose: "Audits proposed CORS response headers against hard blocks (* + creds, unchecked reflection, null origin, missing Vary: Origin).",
    effect: "read",
    schema: {
      type: "object",
      properties: {
        acao: { type: "string" },
        acac: { type: "string" },
        vary: { type: "string" },
        allowlistOrigins: { type: "array", items: { type: "string" } }
      }
    },
    handler: async (args) => checkCorsSafetyLocal(args)
  },
  {
    name: "check_csp_safety_local",
    purpose: "Audits a proposed CSP directive source against unsafe-inline, unsafe-eval, and broad wildcards.",
    effect: "read",
    schema: {
      type: "object",
      properties: {
        directive: { type: "string" },
        source: { type: "string" }
      },
      required: ["directive", "source"]
    },
    handler: async (args) => checkCspSafetyLocal(args)
  },
  {
    name: "evaluate_rules_local",
    purpose: "Runs client-side deterministic CORS check for a URL + Origin + allowlist without mutating anything.",
    effect: "read",
    schema: {
      type: "object",
      properties: {
        url: { type: "string" },
        origin: { type: "string" },
        acao: { type: "string" },
        credentials: { type: "boolean" },
        allowlistOrigins: { type: "array", items: { type: "string" } }
      },
      required: ["url"]
    },
    handler: async (args) => evaluateRulesLocal(args)
  },
  {
    name: "triage_live_url",
    purpose: "Invokes the same-origin companion daemon (/api/triage) to capture real browser facts, run R1-R9, and verify by replay.",
    effect: "read",
    schema: {
      type: "object",
      properties: {
        url: { type: "string" },
        origin: { type: "string" },
        allowlistOrigins: { type: "array", items: { type: "string" } }
      },
      required: ["url"]
    },
    handler: async (args) => {
      const res = await fetch("/api/triage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: args.url,
          origin: args.origin,
          allowlistOrigins: args.allowlistOrigins
        })
      });
      if (!res.ok) {
        return { ok: false, status: res.status, reason: "Companion daemon unavailable or rejected request." };
      }
      return res.json();
    }
  }
];
