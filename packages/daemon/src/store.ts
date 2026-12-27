import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Facts,
  Receipt,
  RuleId,
  SafetyViolation,
  Verdict
} from "@right-fix-triage/core";
import { FACTS_SCHEMA_VERSION } from "@right-fix-triage/core";
import type { HypothesisTurnLog } from "@right-fix-triage/hypothesis";

export interface StoredOverride {
  id: string;
  runId: string;
  originalVerdictKind: Verdict["kind"];
  reason: string;
  createdAt: string;
}

export interface StoredRun {
  id: string;
  sessionId: string;
  targetUrl: string;
  schemaVersion: string;
  facts: Facts;
  verdict: Verdict;
  receipt?: Receipt;
  matchedRule?: RuleId;
  evidence: string[];
  citations: string[];
  safetyEvents: SafetyViolation[];
  hypothesisTurns?: HypothesisTurnLog[];
  modelInvoked: boolean;
  gateLatencyMs: number;
  createdAt: string;
  updatedAt: string;
  overrides: StoredOverride[];
}

export interface StoredSession {
  id: string;
  createdAt: string;
  collectorMode: "playwright" | "extension";
}

export interface SessionMetrics {
  sessionId: string;
  total: number;
  gateHitCount: number;
  gateHitRate: number;
  medianGateLatencyMs: number;
  overrideCount: number;
  overrideRate: number;
  byVerdict: {
    SETTLED: number;
    HYPOTHESIS: number;
    ABSTAIN: number;
  };
}

interface StoreFileShape {
  sessions: Record<string, StoredSession>;
  runs: Record<string, StoredRun>;
}

export interface RunStore {
  ensureSession(sessionId?: string, collectorMode?: "playwright" | "extension"): StoredSession;
  saveRun(input: Omit<StoredRun, "id" | "schemaVersion" | "createdAt" | "updatedAt" | "overrides">): StoredRun;
  getRun(runId: string): StoredRun | undefined;
  listSessionRuns(sessionId: string): StoredRun[];
  updateRunVerdict(
    runId: string,
    patch: { verdict: Verdict; receipt?: Receipt }
  ): StoredRun | undefined;
  addOverride(runId: string, reason: string): StoredOverride | undefined;
  getSessionMetrics(sessionId: string): SessionMetrics;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export class JsonRunStore implements RunStore {
  private readonly filePath: string;
  private data: StoreFileShape;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this.data = this.load();
  }

  private load(): StoreFileShape {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { sessions: {}, runs: {} };
      }
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreFileShape>;
      return {
        sessions: parsed.sessions ?? {},
        runs: parsed.runs ?? {}
      };
    } catch {
      return { sessions: {}, runs: {} };
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(tmpPath, this.filePath);
  }

  ensureSession(
    sessionId?: string,
    collectorMode: "playwright" | "extension" = "playwright"
  ): StoredSession {
    const id = sessionId && sessionId.trim().length > 0
      ? sessionId.trim()
      : crypto.randomUUID();
    const existing = this.data.sessions[id];
    if (existing) return existing;

    const session: StoredSession = {
      id,
      createdAt: new Date().toISOString(),
      collectorMode
    };
    this.data.sessions[id] = session;
    this.persist();
    return session;
  }

  saveRun(
    input: Omit<
      StoredRun,
      "id" | "schemaVersion" | "createdAt" | "updatedAt" | "overrides"
    >
  ): StoredRun {
    this.ensureSession(input.sessionId);
    const now = new Date().toISOString();
    const run: StoredRun = {
      ...input,
      id: crypto.randomUUID(),
      schemaVersion: FACTS_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
      overrides: []
    };
    this.data.runs[run.id] = run;
    this.persist();
    return run;
  }

  getRun(runId: string): StoredRun | undefined {
    return this.data.runs[runId];
  }

  listSessionRuns(sessionId: string): StoredRun[] {
    return Object.values(this.data.runs)
      .filter((r) => r.sessionId === sessionId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  updateRunVerdict(
    runId: string,
    patch: { verdict: Verdict; receipt?: Receipt }
  ): StoredRun | undefined {
    const run = this.data.runs[runId];
    if (!run) return undefined;
    run.verdict = patch.verdict;
    run.receipt = patch.receipt;
    run.updatedAt = new Date().toISOString();
    this.persist();
    return run;
  }

  addOverride(runId: string, reason: string): StoredOverride | undefined {
    const run = this.data.runs[runId];
    if (!run) return undefined;
    const override: StoredOverride = {
      id: crypto.randomUUID(),
      runId,
      originalVerdictKind: run.verdict.kind,
      reason: reason.trim(),
      createdAt: new Date().toISOString()
    };
    run.overrides.push(override);
    run.updatedAt = override.createdAt;
    this.persist();
    return override;
  }

  getSessionMetrics(sessionId: string): SessionMetrics {
    const runs = this.listSessionRuns(sessionId);
    const total = runs.length;
    const byVerdict = { SETTLED: 0, HYPOTHESIS: 0, ABSTAIN: 0 };
    let gateHitCount = 0;
    let overrideCount = 0;

    for (const run of runs) {
      byVerdict[run.verdict.kind] += 1;
      if (run.verdict.kind === "SETTLED" && !run.modelInvoked) {
        gateHitCount += 1;
      }
      if (run.overrides.length > 0) {
        overrideCount += 1;
      }
    }

    return {
      sessionId,
      total,
      gateHitCount,
      gateHitRate: total === 0 ? 0 : gateHitCount / total,
      medianGateLatencyMs: median(runs.map((r) => r.gateLatencyMs)),
      overrideCount,
      overrideRate: total === 0 ? 0 : overrideCount / total,
      byVerdict
    };
  }
}
