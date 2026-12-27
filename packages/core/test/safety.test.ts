import { describe, expect, it } from "vitest";
import {
  validateCorsFixText,
  validateCorsHeaders,
  validateCspSource
} from "../src/safety/index.js";

describe("CORS safety guard (FR-5)", () => {
  it("blocks '*' combined with Access-Control-Allow-Credentials: true", () => {
    const result = validateCorsHeaders(
      {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Credentials": "true"
      },
      { credentialsEnabled: true }
    );
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain(
      "WILDCARD_WITH_CREDS"
    );
  });

  it("blocks unchecked Origin reflection when not in allowlistOrigins", () => {
    const result = validateCorsHeaders(
      {
        "Access-Control-Allow-Origin": "https://evil.example.com",
        Vary: "Origin"
      },
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain(
      "UNCHECKED_REFLECTION"
    );
  });

  it("requires exact origin match (no suffix/substring spoofing)", () => {
    const result = validateCorsHeaders(
      {
        "Access-Control-Allow-Origin": "https://app.example.com.evil.com",
        Vary: "Origin"
      },
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain(
      "UNCHECKED_REFLECTION"
    );
  });

  it("blocks missing Vary: Origin when echoing an allowlisted Origin", () => {
    const result = validateCorsHeaders(
      { "Access-Control-Allow-Origin": "https://app.example.com" },
      { allowlistOrigins: ["https://app.example.com"] }
    );
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain(
      "MISSING_VARY_ORIGIN"
    );
  });

  it("blocks Origin 'null'", () => {
    const result = validateCorsHeaders(
      { "Access-Control-Allow-Origin": "null", Vary: "Origin" },
      { requestOrigin: "null" }
    );
    expect(result.safe).toBe(false);
    expect(result.violations.map((v) => v.code)).toContain("NULL_ORIGIN");
  });

  it("allows exact allowlisted Origin with Vary: Origin", () => {
    const result = validateCorsHeaders(
      {
        "Access-Control-Allow-Origin": "https://app.example.com",
        "Access-Control-Allow-Credentials": "true",
        Vary: "Origin, Accept-Encoding"
      },
      {
        requestOrigin: "https://app.example.com",
        credentialsEnabled: true,
        allowlistOrigins: ["https://app.example.com"]
      }
    );
    expect(result.safe).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("blocks unsafe fix text recommending wildcard+creds or reflection", () => {
    expect(
      validateCorsFixText(
        "Set Access-Control-Allow-Origin: * and Access-Control-Allow-Credentials: true"
      ).safe
    ).toBe(false);
    expect(
      validateCorsFixText("Echo req.headers.origin in the response header").safe
    ).toBe(false);
  });
});

describe("CSP safety guard", () => {
  it("blocks unsafe-inline, unsafe-eval, and broad wildcards on script-src", () => {
    expect(validateCspSource("script-src", "'unsafe-inline'").safe).toBe(false);
    expect(validateCspSource("script-src", "'unsafe-eval'").safe).toBe(false);
    expect(validateCspSource("script-src", "*").safe).toBe(false);
    expect(validateCspSource("script-src", "data:").safe).toBe(false);
  });

  it("allows exact https origin on script-src", () => {
    expect(
      validateCspSource("script-src", "https://cdn.example.com").safe
    ).toBe(true);
  });
});
