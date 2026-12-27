import { z } from "zod";

export const FACTS_SCHEMA_VERSION = "0.1.0" as const;

export const HeaderMapSchema = z.record(z.string(), z.string());

export const CredentialsModeSchema = z.enum(["omit", "same-origin", "include"]);

export const RedirectHopSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  status: z.number().int().min(100).max(599),
  acaoPresent: z.boolean().optional()
});

export const CspViolationSchema = z.object({
  effectiveDirective: z.string().min(1),
  blockedUri: z.string().min(1),
  policy: z.string().optional()
});

export const ConsoleErrorSchema = z.object({
  text: z.string(),
  source: z.string().optional(),
  cspViolation: CspViolationSchema.optional()
});

export const StackFrameSchema = z.object({
  file: z.string(),
  line: z.number().int().nonnegative(),
  col: z.number().int().nonnegative()
});

export const StackSchema = z.object({
  frames: z.array(StackFrameSchema),
  sourceMapped: z.boolean().optional()
});

export const PreflightFactsSchema = z.object({
  status: z.number().int().min(100).max(599),
  requestMethod: z.string().min(1),
  requestHeaders: z.array(z.string()),
  headers: HeaderMapSchema,
  servedFromCache: z.boolean().optional(),
  interceptedByProxy: z.boolean().optional()
});

export const OAuthContextSchema = z.object({
  sentRedirectUri: z.string().optional(),
  registeredRedirectUris: z.array(z.string()).optional()
});

export const CookieAttributeSchema = z.object({
  name: z.string().min(1),
  sameSite: z.string().optional(),
  secure: z.boolean(),
  httpOnly: z.boolean()
});

export const FactsSchema = z.object({
  url: z.string().url(),
  request: z.object({
    method: z.string().min(1),
    headers: HeaderMapSchema,
    pageOrigin: z.string().optional(),
    credentialsMode: CredentialsModeSchema.optional()
  }),
  response: z.object({
    status: z.number().int().min(100).max(599),
    mime: z.string(),
    headers: HeaderMapSchema,
    bodySnippet: z.string().max(2048).optional(),
    cookieAttributes: z.array(CookieAttributeSchema).optional()
  }),
  redirects: z.array(RedirectHopSchema),
  consoleErrors: z.array(ConsoleErrorSchema),
  stack: StackSchema.optional(),
  preflight: PreflightFactsSchema.optional(),
  oauthContext: OAuthContextSchema.optional(),
  allowlistOrigins: z.array(z.string()).optional()
});

export type CredentialsMode = z.infer<typeof CredentialsModeSchema>;
export type RedirectHop = z.infer<typeof RedirectHopSchema>;
export type CspViolation = z.infer<typeof CspViolationSchema>;
export type ConsoleError = z.infer<typeof ConsoleErrorSchema>;
export type StackFrame = z.infer<typeof StackFrameSchema>;
export type PreflightFacts = z.infer<typeof PreflightFactsSchema>;
export type OAuthContext = z.infer<typeof OAuthContextSchema>;
export type CookieAttribute = z.infer<typeof CookieAttributeSchema>;
export type Facts = z.infer<typeof FactsSchema>;

export function normalizeHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.trim().toLowerCase()] = value.trim();
  }
  return normalized;
}

export function normalizeFacts(input: Facts): Facts {
  const parsed = FactsSchema.parse(input);
  return {
    ...parsed,
    request: {
      ...parsed.request,
      method: parsed.request.method.trim().toUpperCase(),
      headers: normalizeHeaders(parsed.request.headers)
    },
    response: {
      ...parsed.response,
      mime: parsed.response.mime.trim().toLowerCase(),
      headers: normalizeHeaders(parsed.response.headers)
    },
    preflight: parsed.preflight
      ? {
          ...parsed.preflight,
          requestMethod: parsed.preflight.requestMethod.trim().toUpperCase(),
          requestHeaders: parsed.preflight.requestHeaders.map((h) =>
            h.trim().toLowerCase()
          ),
          headers: normalizeHeaders(parsed.preflight.headers)
        }
      : undefined
  };
}
