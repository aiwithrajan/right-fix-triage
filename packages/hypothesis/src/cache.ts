import crypto from "node:crypto";
import type { Facts, Verdict } from "@right-fix-triage/core";
import type { HypothesisTurnLog } from "./loop.js";

export interface CachedHypothesisEntry {
  verdict: Verdict;
  turns: HypothesisTurnLog[];
  docTokensUsed: number;
  cachedAt: number;
}

/**
 * Computes a deterministic signature for an ambiguous NO_MATCH failure
 * so identical errors skip redundant LLM API calls.
 * Never used to cache SETTLED verdicts (FR-3 always requires a fresh replay).
 */
export function buildErrorSignature(facts: Facts, docsVersion = "pinned-v1"): string {
  const normalizedErrors = facts.consoleErrors
    .map((e) => e.text.replace(/:\d+:\d+/g, "").replace(/\b\d{4,}\b/g, "N").trim().toLowerCase())
    .sort()
    .slice(0, 5);

  const redirectShape = facts.redirects.map((r) => `${r.status}:${Boolean(r.acaoPresent)}`);
  const payload = JSON.stringify({
    docsVersion,
    method: facts.request.method.toUpperCase(),
    status: facts.response.status,
    mime: facts.response.mime.split(";")[0]?.trim().toLowerCase() ?? "",
    redirectShape,
    errors: normalizedErrors
  });

  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

export class HypothesisCache {
  private readonly store = new Map<string, CachedHypothesisEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(opts: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 10 * 60 * 1000;
    this.maxEntries = opts.maxEntries ?? 200;
  }

  get(signature: string): CachedHypothesisEntry | undefined {
    const entry = this.store.get(signature);
    if (!entry) return undefined;
    if (Date.now() - entry.cachedAt > this.ttlMs) {
      this.store.delete(signature);
      return undefined;
    }
    return entry;
  }

  set(
    signature: string,
    entry: Omit<CachedHypothesisEntry, "cachedAt">
  ): void {
    // Hard safety guard: never cache SETTLED verdicts
    if (entry.verdict.kind === "SETTLED") {
      return;
    }
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(signature, {
      ...entry,
      cachedAt: Date.now()
    });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
