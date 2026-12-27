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

export function redactHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.trim().toLowerCase();
    output[lower] = SENSITIVE_HEADERS.has(lower) ? "[REDACTED]" : value.trim();
  }
  return output;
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

export function truncateSnippet(text: string, maxBytes = 2048): string {
  if (text.length <= maxBytes) {
    return text;
  }
  return text.slice(0, maxBytes);
}

/**
 * Extracts ONLY cookie name + security attributes from raw Set-Cookie headers.
 * Cookie values are intentionally discarded so secrets never enter Facts or logs.
 */
export function parseCookieAttributes(
  setCookieValues: readonly string[]
): Array<{ name: string; sameSite?: string; secure: boolean; httpOnly: boolean }> {
  const results: Array<{
    name: string;
    sameSite?: string;
    secure: boolean;
    httpOnly: boolean;
  }> = [];

  for (const raw of setCookieValues) {
    const parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
    const nameValue = parts[0];
    if (!nameValue) continue;
    const eqIndex = nameValue.indexOf("=");
    const name = (eqIndex >= 0 ? nameValue.slice(0, eqIndex) : nameValue).trim();
    if (!name) continue;

    let sameSite: string | undefined;
    let secure = false;
    let httpOnly = false;

    for (const attr of parts.slice(1)) {
      const lower = attr.toLowerCase();
      if (lower === "secure") {
        secure = true;
      } else if (lower === "httponly") {
        httpOnly = true;
      } else if (lower.startsWith("samesite=")) {
        sameSite = attr.slice("samesite=".length).trim();
      }
    }

    results.push({ name, sameSite, secure, httpOnly });
  }

  return results;
}
