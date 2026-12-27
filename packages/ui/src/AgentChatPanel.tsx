import { useEffect, useState, type FormEvent } from "react";
import type { ByokProfile } from "./ByokPanel.js";

interface TraceEntry {
  step: string;
  agent?: string;
  action?: string;
  effect?: string;
  origin?: string;
  model?: string;
  detail: string;
}

interface ChatMessage {
  role: "user" | "agent";
  text: string;
  modelInvoked?: boolean;
  trace?: TraceEntry[];
  contactedOrigins?: string[];
}

interface RuntimeModule {
  loadAndValidateNetwork: (
    manifestUrl: string,
    networkName: string,
    opts?: { registeredActionNames?: string[] }
  ) => Promise<{
    manifest: {
      brand?: string;
      networks?: Array<{
        name: string;
        front_man: string;
        sample_queries?: string[];
      }>;
    };
    validation: { frontAgent: string; agentCount: number };
  }>;
  runAgentNetwork: (opts: {
    manifestUrl: string;
    networkName: string;
    query: string;
    byokProfile: ByokProfile | null;
    siteActions: Array<{ name: string; effect: string; handler: (args: unknown) => Promise<unknown> }>;
  }) => Promise<{
    ok: boolean;
    answer: string;
    modelInvoked: boolean;
    trace: TraceEntry[];
    contactedOrigins: string[];
  }>;
  loadPeerNetwork: (opts: {
    peerNetworkUrl: string;
    onConsent: (origin: string, purpose: string) => Promise<boolean>;
  }) => Promise<{
    ok: boolean;
    denied?: boolean;
    origin: string;
    networkName?: string;
    frontAgent?: string;
    agentCount?: number;
    description?: string;
    reason?: string;
  }>;
}

interface SiteActionsModule {
  SITE_ACTIONS: Array<{
    name: string;
    purpose: string;
    effect: string;
    handler: (args: unknown) => Promise<unknown>;
  }>;
}

interface PendingConsent {
  origin: string;
  purpose: string;
  resolve: (approved: boolean) => void;
}

export function AgentChatPanel({ byokProfile }: { byokProfile: ByokProfile | null }) {
  const [runtimeMod, setRuntimeMod] = useState<RuntimeModule | null>(null);
  const [actionsMod, setActionsMod] = useState<SiteActionsModule | null>(null);
  const [validationFailed, setValidationFailed] = useState(false);
  const [statusText, setStatusText] = useState("Loading browser runtime & validating manifest...");
  const [sampleQueries, setSampleQueries] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [peerUrl, setPeerUrl] = useState("");
  const [peerResult, setPeerResult] = useState<string | null>(null);
  const [pendingConsent, setPendingConsent] = useState<PendingConsent | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const runtimeUrl = "/runtime/runtime.js";
        const actionsUrl = "/site-actions.js";
        const [rt, sa] = await Promise.all([
          import(/* @vite-ignore */ runtimeUrl) as Promise<RuntimeModule>,
          import(/* @vite-ignore */ actionsUrl) as Promise<SiteActionsModule>
        ]);
        const loaded = await rt.loadAndValidateNetwork(
          "/agent-manifest.json",
          "right_fix_triage",
          { registeredActionNames: sa.SITE_ACTIONS.map((a) => a.name) }
        );
        setRuntimeMod(rt);
        setActionsMod(sa);
        setValidationFailed(false);
        setStatusText(
          `Spec valid · ${loaded.validation.agentCount} agents · front_man: ${loaded.validation.frontAgent}`
        );
        const net = loaded.manifest.networks?.find((n) => n.name === "right_fix_triage");
        setSampleQueries(net?.sample_queries ?? []);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load browser runtime"
        );
        setValidationFailed(true);
        setStatusText("Runtime validation failed");
      }
    })();
  }, []);

  async function sendQuery(text: string): Promise<void> {
    const query = text.trim();
    if (!query || !runtimeMod || !actionsMod) return;
    setError(null);
    setBusy(true);
    setInput("");
    setMessages((prev) => [...prev, { role: "user", text: query }]);
    try {
      const result = await runtimeMod.runAgentNetwork({
        manifestUrl: "/agent-manifest.json",
        networkName: "right_fix_triage",
        query,
        byokProfile,
        siteActions: actionsMod.SITE_ACTIONS
      });
      setMessages((prev) => [
        ...prev,
        {
          role: "agent",
          text: result.answer,
          modelInvoked: result.modelInvoked,
          trace: result.trace,
          contactedOrigins: result.contactedOrigins
        }
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Agent runtime error");
    } finally {
      setBusy(false);
    }
  }

  function handleChatSubmit(e: FormEvent): void {
    e.preventDefault();
    void sendQuery(input);
  }

  async function handlePeerLoad(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!runtimeMod || !peerUrl.trim()) return;
    setPeerResult(null);
    setError(null);
    try {
      const res = await runtimeMod.loadPeerNetwork({
        peerNetworkUrl: peerUrl.trim(),
        onConsent: (origin, purpose) =>
          new Promise<boolean>((resolve) => {
            setPendingConsent({ origin, purpose, resolve });
          })
      });
      if (res.denied) {
        setPeerResult(`Consent denied: ${res.reason}`);
      } else if (res.ok) {
        setPeerResult(
          `Loaded peer '${res.networkName}' from ${res.origin} (${res.agentCount} agents, front_man='${res.frontAgent}'). BYOK key was NOT sent to peer.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Peer fetch failed");
    }
  }

  return (
    <>
      <section className="card">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            marginBottom: 10
          }}
        >
          <h2 style={{ margin: 0 }}>In-Browser Agent Runtime (Open Agentic Web MVP)</h2>
          <span className={`pill ${validationFailed ? "error" : "zero-llm"}`}>{statusText}</span>
        </div>

        <div className="citations" style={{ marginTop: 0, marginBottom: 12 }}>
          <a href="/agent-manifest.json" target="_blank" rel="noreferrer">
            /agent-manifest.json ↗
          </a>
          <a href="/right_fix_triage.network.json" target="_blank" rel="noreferrer">
            /right_fix_triage.network.json ↗
          </a>
          <a href="/links.json" target="_blank" rel="noreferrer">
            /links.json ↗
          </a>
          <a href="/runtime/runtime.js" target="_blank" rel="noreferrer">
            /runtime/runtime.js ↗
          </a>
          <a href="/site-actions.js" target="_blank" rel="noreferrer">
            /site-actions.js ↗
          </a>
        </div>

        <p className="hint" style={{ marginTop: 0, marginBottom: 10 }}>
          Mode:{" "}
          <strong>
            {byokProfile?.apiKey
              ? `BYOK (${byokProfile.model})`
              : "Zero-key deterministic browser actions (0 LLM calls)"}
          </strong>
        </p>

        {sampleQueries.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
            {sampleQueries.map((q) => (
              <button
                key={q}
                type="button"
                disabled={busy || !runtimeMod}
                style={{
                  fontSize: "0.78rem",
                  padding: "5px 10px",
                  fontWeight: 500,
                  whiteSpace: "normal",
                  textAlign: "left",
                  maxWidth: "100%"
                }}
                onClick={() => void sendQuery(q)}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={handleChatSubmit}>
          <div className="form-row">
            <input
              type="text"
              placeholder="Ask triage_front to audit CORS/CSP headers or list R1-R9 rules..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button type="submit" className="primary" disabled={busy || !runtimeMod}>
              {busy ? "Running..." : "Send"}
            </button>
          </div>
        </form>

        {error && (
          <div className="error-banner" style={{ marginTop: 12, marginBottom: 0 }}>
            {error}
          </div>
        )}

        {messages.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
            {messages.map((msg, idx) => (
              <div
                key={idx}
                className={msg.role === "user" ? "kv" : "missing-box"}
                style={{ marginTop: 0 }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 4
                  }}
                >
                  <strong style={{ fontSize: "0.78rem", textTransform: "uppercase" }}>
                    {msg.role === "user" ? "You" : "triage_front (browser runtime)"}
                  </strong>
                  {msg.role === "agent" && (
                    <span className="pill zero-llm">
                      {msg.modelInvoked ? "BYOK LLM invoked" : "0 LLM calls"}
                    </span>
                  )}
                </div>
                <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "0.88rem" }}>
                  {msg.text}
                </div>
                {msg.trace && msg.trace.length > 0 && (
                  <details style={{ marginTop: 8 }}>
                    <summary style={{ fontSize: "0.78rem" }}>
                      Observable Execution Trace ({msg.trace.length} steps)
                      {msg.contactedOrigins && msg.contactedOrigins.length > 0
                        ? ` · origins: ${msg.contactedOrigins.join(", ")}`
                        : " · origins: same-origin only"}
                    </summary>
                    <div className="mono-block">
                      {JSON.stringify(msg.trace, null, 2)}
                    </div>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <h2>Load Peer Agent Site (Consent-Gated)</h2>
        <form onSubmit={(e) => void handlePeerLoad(e)}>
          <div className="form-row">
            <input
              type="url"
              placeholder="https://peer.example.com/agents/network_name"
              value={peerUrl}
              onChange={(e) => setPeerUrl(e.target.value)}
            />
            <button type="submit" disabled={!runtimeMod}>
              Load Peer
            </button>
          </div>
        </form>
        <p className="hint">
          Enforces MVP Spec §3.2 consent-before-contact. Your BYOK key is never sent to any peer origin.
        </p>

        {pendingConsent && (
          <div className="verdict-card HYPOTHESIS card" style={{ marginTop: 12, marginBottom: 0 }}>
            <strong>Consent required before contacting {pendingConsent.origin}</strong>
            <p className="verdict-main" style={{ fontSize: "0.86rem" }}>
              {pendingConsent.purpose}
            </p>
            <div className="actions-row">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  pendingConsent.resolve(true);
                  setPendingConsent(null);
                }}
              >
                Approve Contact
              </button>
              <button
                type="button"
                onClick={() => {
                  pendingConsent.resolve(false);
                  setPendingConsent(null);
                }}
              >
                Deny
              </button>
            </div>
          </div>
        )}

        {peerResult && (
          <div className="mono-block" style={{ marginTop: 10 }}>
            {peerResult}
          </div>
        )}
      </section>
    </>
  );
}
