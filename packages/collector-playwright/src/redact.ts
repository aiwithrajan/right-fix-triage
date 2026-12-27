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
