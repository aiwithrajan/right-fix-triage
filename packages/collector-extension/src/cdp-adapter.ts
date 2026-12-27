import {
  FactsSchema,
  type ConsoleError,
  type CookieAttribute,
  type CspViolation,
  type Facts,
  type RedirectHop
} from "@right-fix-triage/core";

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token"
]);

const SENSITIVE_QUERY_PARAMS = new Set([
  "code",
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "client_secret",
  "api_key",
  "apikey",
  "password",
  "secret",
  "state"
]);

export interface CdpCaptureBuffer {
  initialUrl: string;
  mainRequestMethod?: string;
  mainRequestHeaders?: Record<string, string>;
  mainResponseUrl?: string;
  mainResponseStatus?: number;
  mainResponseHeaders?: Record<string, string>;
  mainResponseBodySnippet?: string;
  rawSetCookies: string[];
  redirects: RedirectHop[];
  consoleErrors: ConsoleError[];
  originOverride?: string;
  allowlistOrigins?: string[];
  oauthRegisteredUris?: string[];
}

export function redactHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.trim().toLowerCase();
    out[lower] = SENSITIVE_HEADERS.has(lower) ? "[REDACTED]" : v.trim();
  }
  return out;
}

export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "REDACTED");
        mutated = true;
      }
    }
    return mutated ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

export function parseCookieAttributes(
  setCookieValues: readonly string[]
): CookieAttribute[] {
  const results: CookieAttribute[] = [];
  for (const raw of setCookieValues) {
    const parts = raw
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean);
    const nv = parts[0];
    if (!nv) continue;
    const eq = nv.indexOf("=");
    const name = (eq >= 0 ? nv.slice(0, eq) : nv).trim();
    if (!name) continue;

    let sameSite: string | undefined;
    let secure = false;
    let httpOnly = false;
    for (const attr of parts.slice(1)) {
      const lower = attr.toLowerCase();
      if (lower === "secure") secure = true;
      else if (lower === "httponly") httpOnly = true;
      else if (lower.startsWith("samesite=")) {
        sameSite = attr.slice("samesite=".length).trim();
      }
    }
    results.push({ name, sameSite, secure, httpOnly });
  }
  return results;
}

export function parseCspViolationText(text: string): CspViolation | undefined {
  const inlineMatch =
    /(?:Refused to (?:execute|apply) inline|Executing inline|Applying inline) (?:script|style|event handler)[\s\S]*?directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (inlineMatch?.[1]) {
    const policy = inlineMatch[1].trim();
    return {
      effectiveDirective: policy.split(/\s+/)[0]?.toLowerCase() ?? "default-src",
      blockedUri: "inline",
      policy
    };
  }

  const evalMatch =
    /(?:Refused to evaluate|Evaluating) a string as JavaScript[\s\S]*?directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (evalMatch?.[1]) {
    const policy = evalMatch[1].trim();
    return {
      effectiveDirective: policy.split(/\s+/)[0]?.toLowerCase() ?? "script-src",
      blockedUri: "eval",
      policy
    };
  }

  const fallbackNote = /Note that '([^']+)' was not explicitly set/i.exec(text);
  const resourceMatch =
    /(?:Refused to (?:load|connect to|frame)|Loading|Connecting to|Framing) [a-z -]*?'([^']+)' (?:because it )?violates (?:the following )?Content Security Policy directive:\s*"([^"]+)"/i.exec(
      text
    );
  if (resourceMatch?.[1] && resourceMatch[2]) {
    const policy = resourceMatch[2].trim();
    const policyDirective =
      policy.split(/\s+/)[0]?.toLowerCase() ?? "default-src";
    return {
      effectiveDirective: fallbackNote?.[1]
        ? fallbackNote[1].trim().toLowerCase()
        : policyDirective,
      blockedUri: resourceMatch[1].trim(),
      policy
    };
  }
  return undefined;
}

function extractRedirectUri(urls: readonly string[]): string | undefined {
  for (const raw of urls) {
    try {
      const value = new URL(raw).searchParams.get("redirect_uri");
      if (value) return value;
    } catch {
      // Ignore malformed URLs
    }
  }
  return undefined;
}

export function normalizeCdpHeaders(
  headers: Record<string, unknown> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [key, value] of Object.entries(headers)) {
    out[key.trim().toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value ?? "");
  }
  return out;
}

export function buildFactsFromCdpBuffer(buf: CdpCaptureBuffer): Facts {
  const rawResHeaders = normalizeCdpHeaders(buf.mainResponseHeaders);
  const rawReqHeaders = normalizeCdpHeaders(buf.mainRequestHeaders);
  const mime = (rawResHeaders["content-type"] ?? "").trim().toLowerCase();

  const headerSetCookies = rawResHeaders["set-cookie"]
    ? rawResHeaders["set-cookie"].split(/\n+/).filter(Boolean)
    : [];
  const allSetCookies = [...buf.rawSetCookies, ...headerSetCookies];
  const cookieAttributes =
    allSetCookies.length > 0 ? parseCookieAttributes(allSetCookies) : undefined;

  const finalUrl = buf.mainResponseUrl ?? buf.initialUrl;
  const sentRedirectUri = extractRedirectUri([
    buf.initialUrl,
    finalUrl,
    ...buf.redirects.map((r) => r.from)
  ]);

  const oauthContext =
    sentRedirectUri || (buf.oauthRegisteredUris && buf.oauthRegisteredUris.length > 0)
      ? {
          sentRedirectUri,
          registeredRedirectUris: buf.oauthRegisteredUris
        }
      : undefined;

  const facts: Facts = {
    url: redactUrl(finalUrl),
    request: {
      method: (buf.mainRequestMethod ?? "GET").toUpperCase(),
      headers: redactHeaders(rawReqHeaders),
      pageOrigin: buf.originOverride
    },
    response: {
      status: buf.mainResponseStatus ?? 0,
      mime,
      headers: redactHeaders(rawResHeaders),
      bodySnippet: buf.mainResponseBodySnippet
        ? buf.mainResponseBodySnippet.slice(0, 2048)
        : undefined,
      cookieAttributes
    },
    redirects: buf.redirects.map((r) => ({
      from: redactUrl(r.from),
      to: redactUrl(r.to),
      status: r.status,
      acaoPresent: r.acaoPresent
    })),
    consoleErrors: buf.consoleErrors.map((e) => ({
      text: e.text,
      source: e.source ? redactUrl(e.source) : undefined,
      cspViolation: e.cspViolation ?? parseCspViolationText(e.text)
    })),
    oauthContext,
    allowlistOrigins: buf.allowlistOrigins
  };

  return FactsSchema.parse({
    ...facts,
    response: {
      ...facts.response,
      status: facts.response.status >= 100 ? facts.response.status : 502
    }
  });
}
