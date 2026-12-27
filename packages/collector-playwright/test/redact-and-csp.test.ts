import { describe, expect, it } from "vitest";
import { parseCspConsoleMessage } from "../src/csp-parser.js";
import {
  parseCookieAttributes,
  redactHeaders,
  redactUrl,
  truncateSnippet
} from "../src/redact.js";

describe("Redaction helpers", () => {
  it("redacts sensitive headers and lowercases keys", () => {
    const out = redactHeaders({
      Authorization: "Bearer super-secret",
      Cookie: "session=abc",
      "Set-Cookie": "sid=xyz; HttpOnly",
      "X-API-Key": "k-123",
      "Content-Type": "application/json"
    });

    expect(out["authorization"]).toBe("[REDACTED]");
    expect(out["cookie"]).toBe("[REDACTED]");
    expect(out["set-cookie"]).toBe("[REDACTED]");
    expect(out["x-api-key"]).toBe("[REDACTED]");
    expect(out["content-type"]).toBe("application/json");
  });

  it("redacts secret query parameters while preserving error and redirect_uri", () => {
    const raw =
      "https://app.example.com/oauth?code=abc123&token=t99&client_secret=s&error=redirect_uri_mismatch&redirect_uri=https://app.example.com/cb";
    const redacted = redactUrl(raw);
    expect(redacted).toContain("code=REDACTED");
    expect(redacted).toContain("token=REDACTED");
    expect(redacted).toContain("client_secret=REDACTED");
    expect(redacted).toContain("error=redirect_uri_mismatch");
    expect(redacted).toContain("redirect_uri=");
  });

  it("truncates snippets to maxBytes", () => {
    expect(truncateSnippet("x".repeat(3000), 2048)).toHaveLength(2048);
  });

  it("extracts cookie attributes without retaining cookie values", () => {
    const attrs = parseCookieAttributes([
      "sid=SUPER_SECRET_VALUE; SameSite=None; HttpOnly",
      "prefs=dark; SameSite=Lax; Secure"
    ]);
    expect(attrs).toEqual([
      { name: "sid", sameSite: "None", secure: false, httpOnly: true },
      { name: "prefs", sameSite: "Lax", secure: true, httpOnly: false }
    ]);
    expect(JSON.stringify(attrs)).not.toContain("SUPER_SECRET_VALUE");
  });
});

describe("CSP console message parser", () => {
  it("parses blocked external script resource with explicit directive", () => {
    const msg =
      `Refused to load the script 'https://cdn.example.com/sdk.js' because it violates the following Content Security Policy directive: "script-src 'self'".`;
    expect(parseCspConsoleMessage(msg)).toEqual({
      effectiveDirective: "script-src",
      blockedUri: "https://cdn.example.com/sdk.js",
      policy: "script-src 'self'"
    });
  });

  it("prefers explicit fallback directive note emitted by Chromium", () => {
    const msg =
      `Refused to load the script 'https://cdn.example.com/sdk.js' because it violates the following Content Security Policy directive: "default-src 'self'". Note that 'script-src-elem' was not explicitly set, so 'default-src' is used as a fallback.`;
    expect(parseCspConsoleMessage(msg)).toEqual({
      effectiveDirective: "script-src-elem",
      blockedUri: "https://cdn.example.com/sdk.js",
      policy: "default-src 'self'"
    });
  });

  it("parses inline script violation", () => {
    const msg =
      `Refused to execute inline script because it violates the following Content Security Policy directive: "script-src 'self'". Either the 'unsafe-inline' keyword, a hash, or a nonce is required.`;
    expect(parseCspConsoleMessage(msg)).toEqual({
      effectiveDirective: "script-src",
      blockedUri: "inline",
      policy: "script-src 'self'"
    });
  });

  it("parses modern Chromium CSP violation wording", () => {
    const msg =
      `Loading the script 'https://blocked-cdn.example.invalid/app.js' violates the following Content Security Policy directive: "script-src 'self'". Note that 'script-src-elem' was not explicitly set, so 'script-src' is used as a fallback. The action has been blocked.`;
    expect(parseCspConsoleMessage(msg)).toEqual({
      effectiveDirective: "script-src-elem",
      blockedUri: "https://blocked-cdn.example.invalid/app.js",
      policy: "script-src 'self'"
    });
  });

  it("parses eval violation", () => {
    const msg =
      `Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: "script-src 'self'".`;
    expect(parseCspConsoleMessage(msg)).toEqual({
      effectiveDirective: "script-src",
      blockedUri: "eval",
      policy: "script-src 'self'"
    });
  });
});
