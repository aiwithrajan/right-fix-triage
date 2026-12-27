import { useEffect, useState, type FormEvent } from "react";
import { AgentChatPanel } from "./AgentChatPanel.js";
import { ByokPanel, loadByokProfile, type ByokProfile } from "./ByokPanel.js";
import type { RunRecord, SessionMetrics } from "./types.js";

function getOrCreateSessionId(): string {
  const key = "rft_session_id";
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const created =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `sess-${Date.now()}`;
  window.localStorage.setItem(key, created);
  return created;
}

function splitCommaList(value: string): string[] | undefined {
  const items = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function downloadEvalFixture(run: RunRecord): void {
  const fixture = {
    id: `${(run.matchedRule ?? "unknown").toLowerCase()}-${run.id.slice(0, 8)}`,
    description: `Exported triage run for ${run.targetUrl}`,
    errorClass: run.matchedRule ?? "UNKNOWN",
    isNegativeWindow: false,
    facts: run.facts,
    expectedVerdictKind: run.verdict.kind,
    expectedRule:
      run.verdict.kind === "SETTLED"
        ? run.verdict.rule
        : run.verdict.kind === "ABSTAIN"
          ? run.verdict.candidateRule
          : undefined,
    validity: {
      version: "0.1.0",
      validFrom: run.createdAt.slice(0, 10),
      stillValidWhenOld: true
    }
  };

  const blob = new Blob([JSON.stringify(fixture, null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${fixture.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const [sessionId] = useState(getOrCreateSessionId);
  const [activeTab, setActiveTab] = useState<"triage" | "chat" | "byok">("triage");
  const [byokProfile, setByokProfile] = useState<ByokProfile | null>(loadByokProfile);
  const [daemonOk, setDaemonOk] = useState<boolean | null>(null);
  const [p1Configured, setP1Configured] = useState(false);
  const [url, setUrl] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [origin, setOrigin] = useState("");
  const [allowlist, setAllowlist] = useState("");
  const [registeredUris, setRegisteredUris] = useState("");
  const [preflightMethod, setPreflightMethod] = useState("");
  const [preflightHeaders, setPreflightHeaders] = useState("");
  const [enableP1, setEnableP1] = useState(false);

  const [loading, setLoading] = useState(false);
  const [reverifying, setReverifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentRun, setCurrentRun] = useState<RunRecord | null>(null);
  const [history, setHistory] = useState<RunRecord[]>([]);
  const [metrics, setMetrics] = useState<SessionMetrics | null>(null);

  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [overrideMessage, setOverrideMessage] = useState<string | null>(null);

  async function refreshSession(): Promise<void> {
    try {
      const [metricsRes, runsRes] = await Promise.all([
        fetch(`/api/sessions/${encodeURIComponent(sessionId)}/metrics`),
        fetch(`/api/sessions/${encodeURIComponent(sessionId)}/runs`)
      ]);
      if (metricsRes.ok) {
        setMetrics((await metricsRes.json()) as SessionMetrics);
      }
      if (runsRes.ok) {
        const data = (await runsRes.json()) as { runs: RunRecord[] };
        setHistory(data.runs);
      }
    } catch {
      // Daemon offline handled by health indicator
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/health");
        setDaemonOk(res.ok);
        if (res.ok) {
          const info = (await res.json()) as { p1Configured?: boolean };
          setP1Configured(Boolean(info.p1Configured));
        }
      } catch {
        setDaemonOk(false);
      }
      await refreshSession();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);
    setOverrideMessage(null);
    setOverrideOpen(false);
    setLoading(true);
    try {
      const body: Record<string, unknown> = {
        url: url.trim(),
        sessionId
      };
      if (origin.trim()) body["origin"] = origin.trim();
      const allowlistOrigins = splitCommaList(allowlist);
      if (allowlistOrigins) body["allowlistOrigins"] = allowlistOrigins;
      const regUris = splitCommaList(registeredUris);
      if (regUris) {
        body["oauthContext"] = { registeredRedirectUris: regUris };
      }
      if (preflightMethod.trim()) {
        body["preflightProbe"] = {
          requestMethod: preflightMethod.trim().toUpperCase(),
          requestHeaders: splitCommaList(preflightHeaders) ?? []
        };
      }
      if (enableP1) body["enableP1"] = true;

      const res = await fetch("/api/triage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error ?? "Triage request failed");
      }
      setCurrentRun(payload as RunRecord);
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run triage");
    } finally {
      setLoading(false);
    }
  }

  async function handleReverify(): Promise<void> {
    if (!currentRun) return;
    setError(null);
    setReverifying(true);
    try {
      const res = await fetch(
        `/api/runs/${encodeURIComponent(currentRun.id)}/reverify`,
        { method: "POST" }
      );
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error ?? "Re-verify failed");
      }
      setCurrentRun(payload as RunRecord);
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-verify");
    } finally {
      setReverifying(false);
    }
  }

  async function handleOverrideSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!currentRun || !overrideReason.trim()) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/runs/${encodeURIComponent(currentRun.id)}/override`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: overrideReason.trim() })
        }
      );
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error ?? "Override failed");
      }
      setOverrideReason("");
      setOverrideOpen(false);
      setOverrideMessage("Override recorded for evaluation review.");
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to record override");
    }
  }

  const gateHitPct =
    metrics && metrics.total > 0
      ? `${Math.round(metrics.gateHitRate * 100)}%`
      : "0%";
  const overridePct =
    metrics && metrics.total > 0
      ? `${Math.round(metrics.overrideRate * 100)}%`
      : "0%";

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span
            className={`dot ${daemonOk === false ? "offline" : ""}`}
            title={daemonOk ? "Daemon connected" : "Daemon offline"}
          />
          <h1>Right Fix Triage</h1>
        </div>

        <div className="stats-row">
          <span className="pill strong">
            Gate Hit: {metrics?.gateHitCount ?? 0}/{metrics?.total ?? 0} ({gateHitPct})
          </span>
          <span className="pill">
            Median Gate: {(metrics?.medianGateLatencyMs ?? 0).toFixed(2)} ms
          </span>
          <span className="pill">
            Overrides: {metrics?.overrideCount ?? 0} ({overridePct})
          </span>
        </div>
      </header>

      <nav className="tabs" aria-label="Workspace views">
        <button
          type="button"
          className={`tab-btn ${activeTab === "triage" ? "active" : ""}`}
          onClick={() => setActiveTab("triage")}
        >
          Live Triage (R1–R9)
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "chat" ? "active" : ""}`}
          onClick={() => setActiveTab("chat")}
        >
          Agentic Web Chat
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "byok" ? "active" : ""}`}
          onClick={() => setActiveTab("byok")}
        >
          BYOK Settings{byokProfile?.apiKey ? " •" : ""}
        </button>
      </nav>

      {activeTab === "chat" && <AgentChatPanel byokProfile={byokProfile} />}
      {activeTab === "byok" && (
        <ByokPanel profile={byokProfile} onChange={setByokProfile} />
      )}

      {activeTab === "triage" && (
      <>
      <section className="card">
        <h2>Inspect Live URL (Read-Only)</h2>
        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="form-row">
            <input
              type="url"
              required
              placeholder="https://api.example.com/v1/profile"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <button type="submit" className="primary" disabled={loading}>
              {loading ? "Inspecting..." : "Run Triage"}
            </button>
          </div>

          <button
            type="button"
            className="link-btn"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? "Hide optional probe context" : "Add optional probe context (CORS / Preflight / OAuth)"}
          </button>

          {showAdvanced && (
            <div className="advanced-grid">
              <label className="field">
                Cross-Origin Header (Origin)
                <input
                  type="text"
                  placeholder="https://app.example.com"
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                />
              </label>
              <label className="field">
                Allowlisted Origins (comma-separated)
                <input
                  type="text"
                  placeholder="https://app.example.com"
                  value={allowlist}
                  onChange={(e) => setAllowlist(e.target.value)}
                />
              </label>
              <label className="field">
                OAuth Registered Redirect URIs
                <input
                  type="text"
                  placeholder="https://app.example.com/callback"
                  value={registeredUris}
                  onChange={(e) => setRegisteredUris(e.target.value)}
                />
              </label>
              <label className="field">
                Preflight Probe Method (R3)
                <input
                  type="text"
                  placeholder="DELETE"
                  value={preflightMethod}
                  onChange={(e) => setPreflightMethod(e.target.value)}
                />
              </label>
              <label className="field">
                Preflight Request Headers (comma-separated)
                <input
                  type="text"
                  placeholder="x-api-key, authorization"
                  value={preflightHeaders}
                  onChange={(e) => setPreflightHeaders(e.target.value)}
                />
              </label>
              <label className="field" style={{ justifyContent: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={enableP1}
                    disabled={!p1Configured}
                    onChange={(e) => setEnableP1(e.target.checked)}
                  />
                  Enable P1 Hypothesis Loop (only on NO_MATCH)
                </span>
                {!p1Configured && (
                  <span style={{ fontWeight: 400 }}>
                    Set OPENAI_API_KEY on daemon to enable
                  </span>
                )}
              </label>
            </div>
          )}
          <p className="hint">
            Observation never mutates your site. A verdict becomes{" "}
            <code>SETTLED</code> only after a replay assertion and structural safety check pass.
          </p>
        </form>
      </section>

      {error && <div className="error-banner">{error}</div>}
      {overrideMessage && (
        <div className="card" style={{ padding: "10px 14px", fontSize: "0.86rem" }}>
          {overrideMessage}
        </div>
      )}

      {currentRun && (
        <>
          <section className={`card verdict-card ${currentRun.verdict.kind}`}>
            <div className="verdict-header">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className={`badge ${currentRun.verdict.kind}`}>
                  {currentRun.verdict.kind}
                  {currentRun.verdict.kind === "SETTLED"
                    ? ` — ${currentRun.verdict.rule}`
                    : currentRun.verdict.kind === "ABSTAIN" &&
                        currentRun.verdict.candidateRule
                      ? ` (${currentRun.verdict.candidateRule})`
                      : ""}
                </span>
                {!currentRun.modelInvoked && (
                  <span className="pill zero-llm">
                    Deterministic — 0 LLM calls ({currentRun.gateLatencyMs.toFixed(2)} ms)
                  </span>
                )}
              </div>
              <span className="pill">{currentRun.id.slice(0, 8)}</span>
            </div>

            {currentRun.verdict.kind === "SETTLED" && (
              <p className="verdict-main">
                <strong>Verified fix:</strong> {currentRun.verdict.fix}
              </p>
            )}

            {currentRun.verdict.kind === "HYPOTHESIS" && (
              <>
                <p className="verdict-main">
                  <strong>Hypothesis:</strong> {currentRun.verdict.cause}
                </p>
                <div className="missing-box">
                  <strong>Collected evidence:</strong>{" "}
                  {currentRun.verdict.evidence.join(" · ")}
                </div>
                <p className="hint" style={{ marginTop: 8 }}>
                  Ranking score: {Math.round(currentRun.verdict.confidence * 100)}% (uncalibrated — treat as ranking only, not verified probability).
                </p>
              </>
            )}

            {currentRun.verdict.kind === "ABSTAIN" && (
              <>
                <p className="verdict-main">{currentRun.verdict.reason}</p>
                <div className="missing-box">
                  <strong>Missing observation:</strong>{" "}
                  {currentRun.verdict.missingObservation}
                </div>
                {currentRun.verdict.proposedFix && (
                  <p className="verdict-main" style={{ marginTop: 10 }}>
                    <strong>Proposed fix (unverified — not SETTLED):</strong>{" "}
                    {currentRun.verdict.proposedFix}
                  </p>
                )}
                {currentRun.verdict.safetyViolations &&
                  currentRun.verdict.safetyViolations.length > 0 && (
                    <div className="safety-list">
                      {currentRun.verdict.safetyViolations.map((v, i) => (
                        <div key={`${v.code}-${i}`} className="safety-item">
                          BLOCKED [{v.code}]: {v.message}
                        </div>
                      ))}
                    </div>
                  )}
              </>
            )}

            {currentRun.citations.length > 0 && (
              <div className="citations">
                {currentRun.citations.map((href) => (
                  <a
                    key={href}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {href.replace(/^https?:\/\//, "").split("/")[0]} doc ↗
                  </a>
                ))}
              </div>
            )}
          </section>

          <section className="card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
                marginBottom: 12
              }}
            >
              <h2 style={{ margin: 0 }}>Verification Receipt</h2>
              {(currentRun.receipt !== undefined ||
                currentRun.verdict.kind === "SETTLED" ||
                (currentRun.verdict.kind === "ABSTAIN" &&
                  Boolean(currentRun.verdict.proposedFix))) && (
                <button
                  type="button"
                  onClick={() => void handleReverify()}
                  disabled={reverifying}
                >
                  {reverifying ? "Replaying..." : "Re-verify Now"}
                </button>
              )}
            </div>

            {currentRun.receipt ? (
              <>
                <div className="receipt-grid">
                  <div className="kv">
                    <div className="kv-label">Replayed</div>
                    <div className="kv-value">
                      {currentRun.receipt.replayed ? "YES" : "NO"}
                    </div>
                  </div>
                  <div className="kv">
                    <div className="kv-label">Assertion Result</div>
                    <div
                      className={`kv-value ${
                        currentRun.receipt.passed ? "pass" : "fail"
                      }`}
                    >
                      {currentRun.receipt.passed ? "PASS" : "FAIL"}
                    </div>
                  </div>
                  <div className="kv">
                    <div className="kv-label">Safety Check</div>
                    <div
                      className={`kv-value ${
                        currentRun.receipt.safetyCheckPassed === false
                          ? "fail"
                          : "pass"
                      }`}
                    >
                      {currentRun.receipt.safetyCheckPassed === false
                        ? "FAIL (BLOCKED)"
                        : "PASS"}
                    </div>
                  </div>
                </div>
                <div className="mono-block">
                  Assertion: {currentRun.receipt.assertion}
                  {currentRun.receipt.requestSummary
                    ? `\nRequest:   ${currentRun.receipt.requestSummary}`
                    : ""}
                  {currentRun.receipt.observedValue
                    ? `\nObserved:  ${currentRun.receipt.observedValue}`
                    : ""}
                  {currentRun.receipt.expectedCondition
                    ? `\nExpected:  ${currentRun.receipt.expectedCondition}`
                    : ""}
                  {currentRun.receipt.failureReason
                    ? `\nDetail:    ${currentRun.receipt.failureReason}`
                    : ""}
                  {currentRun.receipt.replayedAt
                    ? `\nReplayed:  ${currentRun.receipt.replayedAt}`
                    : ""}
                </div>
              </>
            ) : (
              <p className="hint" style={{ margin: 0 }}>
                No replay receipt for this run (no rule matched or required observation was missing).
              </p>
            )}

            <div className="actions-row">
              <button
                type="button"
                onClick={() => setOverrideOpen((v) => !v)}
              >
                Disagree / Override Verdict
              </button>
              <button
                type="button"
                onClick={() => downloadEvalFixture(currentRun)}
              >
                Export Eval Fixture JSON
              </button>
            </div>

            {overrideOpen && (
              <form
                onSubmit={(e) => void handleOverrideSubmit(e)}
                style={{ marginTop: 12 }}
              >
                <label className="field">
                  Why do you disagree with this verdict?
                  <textarea
                    rows={2}
                    required
                    placeholder="e.g. Fix lives at CDN edge config, or this was a false positive"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  />
                </label>
                <div className="actions-row">
                  <button type="submit" className="primary">
                    Save Override
                  </button>
                  <button
                    type="button"
                    onClick={() => setOverrideOpen(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </section>

          {currentRun.hypothesisTurns && currentRun.hypothesisTurns.length > 0 && (
            <section className="card">
              <details>
                <summary>
                  P1 Hypothesis Loop Trace ({currentRun.hypothesisTurns.length} turn(s))
                </summary>
                <div className="mono-block">
                  {JSON.stringify(currentRun.hypothesisTurns, null, 2)}
                </div>
              </details>
            </section>
          )}

          <section className="card">
            <details>
              <summary>
                Observed Facts — HTTP {currentRun.facts.response.status} ·{" "}
                {currentRun.facts.response.mime || "no mime"} ·{" "}
                {currentRun.facts.redirects.length} redirect(s) ·{" "}
                {currentRun.facts.consoleErrors.length} console error(s)
              </summary>
              <div className="mono-block">
                {JSON.stringify(currentRun.facts, null, 2)}
              </div>
            </details>
          </section>
        </>
      )}

      {history.length > 0 && (
        <section className="card">
          <h2>Session History ({history.length})</h2>
          <div className="history-list">
            {history.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`history-item ${
                  currentRun?.id === item.id ? "active" : ""
                }`}
                onClick={() => {
                  setCurrentRun(item);
                  setOverrideMessage(null);
                  setOverrideOpen(false);
                }}
              >
                <span className="history-url">{item.targetUrl}</span>
                <span className={`badge ${item.verdict.kind}`}>
                  {item.verdict.kind}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      </>
      )}
    </div>
  );
}
