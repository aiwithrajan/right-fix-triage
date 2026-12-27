import type { ConstrainedToolName, Facts } from "@right-fix-triage/core";
import { z } from "zod";

export const ALLOWED_TOOLS: readonly ConstrainedToolName[] = [
  "inspect_console",
  "inspect_network",
  "inspect_redirects",
  "assert_header"
];

export const ToolCallSchema = z.discriminatedUnion("tool", [
  z.object({
    tool: z.literal("inspect_console"),
    sessionHandle: z.string().min(1),
    filter: z.string().optional()
  }),
  z.object({
    tool: z.literal("inspect_network"),
    sessionHandle: z.string().min(1),
    urlPattern: z.string().optional()
  }),
  z.object({
    tool: z.literal("inspect_redirects"),
    sessionHandle: z.string().min(1)
  }),
  z.object({
    tool: z.literal("assert_header"),
    sessionHandle: z.string().min(1),
    url: z.string().min(1),
    header: z.string().min(1),
    expected: z.string()
  })
]);

export type ToolCallInput = z.infer<typeof ToolCallSchema>;

export interface ToolResult {
  tool: ConstrainedToolName;
  evidenceSummary: string;
  data: Record<string, unknown>;
}

/**
 * Strictly constrained 4-tool surface (per CUJBench / OWASP Excessive Agency / MCP 2026-07-28).
 * Every call must present the exact opaque sessionHandle minted for this investigation.
 */
export function executeConstrainedTool(
  rawCall: unknown,
  expectedSessionHandle: string,
  facts: Facts
): ToolResult {
  const call = ToolCallSchema.parse(rawCall);

  if (call.sessionHandle !== expectedSessionHandle) {
    throw new Error("Invalid or mismatched sessionHandle.");
  }

  switch (call.tool) {
    case "inspect_console": {
      const needle = call.filter?.trim().toLowerCase();
      const matched = needle
        ? facts.consoleErrors.filter((e) => e.text.toLowerCase().includes(needle))
        : facts.consoleErrors;
      const summary =
        matched.length === 0
          ? "inspect_console: 0 matching console errors"
          : `inspect_console: ${matched.length} error(s): ${matched.map((e) => e.text.slice(0, 120)).join(" | ")}`;
      return {
        tool: "inspect_console",
        evidenceSummary: summary,
        data: { count: matched.length, errors: matched }
      };
    }

    case "inspect_network": {
      const matchesPattern =
        !call.urlPattern ||
        facts.url.toLowerCase().includes(call.urlPattern.trim().toLowerCase());
      const summary = matchesPattern
        ? `inspect_network: ${facts.request.method} ${facts.url} -> HTTP ${facts.response.status} (${facts.response.mime || "no mime"})`
        : `inspect_network: no captured request matching '${call.urlPattern}'`;
      return {
        tool: "inspect_network",
        evidenceSummary: summary,
        data: matchesPattern
          ? {
              url: facts.url,
              method: facts.request.method,
              status: facts.response.status,
              mime: facts.response.mime,
              responseHeaders: facts.response.headers,
              preflight: facts.preflight
            }
          : { matched: false }
      };
    }

    case "inspect_redirects": {
      const hops = facts.redirects;
      const summary =
        hops.length === 0
          ? "inspect_redirects: 0 redirect hops"
          : `inspect_redirects: ${hops.length} hop(s): ${hops.map((h) => `${h.status} ${h.from} -> ${h.to} (acaoPresent=${String(h.acaoPresent ?? false)})`).join(" | ")}`;
      return {
        tool: "inspect_redirects",
        evidenceSummary: summary,
        data: { count: hops.length, hops }
      };
    }

    case "assert_header": {
      const key = call.header.trim().toLowerCase();
      const observed = facts.response.headers[key] ?? "";
      const passed = observed === call.expected;
      const summary = `assert_header: ${key} observed='${observed || "(absent)"}' expected='${call.expected}' passed=${String(passed)}`;
      return {
        tool: "assert_header",
        evidenceSummary: summary,
        data: {
          url: call.url,
          header: key,
          observedValue: observed || null,
          expected: call.expected,
          passed
        }
      };
    }
  }
}
