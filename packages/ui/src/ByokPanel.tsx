import { useState, type FormEvent } from "react";

export interface ByokProfile {
  preset: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

const STORAGE_KEY = "rft_byok_profile";

const PRESETS: Record<string, { label: string; baseUrl: string; model: string }> = {
  otari: {
    label: "Mozilla Otari",
    baseUrl: "https://api.otari.ai/api/v1",
    model: "gpt-4o-mini"
  },
  groq: {
    label: "Groq (Open-Source)",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "llama-3.3-70b-versatile"
  },
  openrouter: {
    label: "OpenRouter (Open-Source)",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "qwen/qwen-2.5-coder-32b-instruct"
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini"
  },
  ollama: {
    label: "Local Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:7b-instruct"
  },
  custom: {
    label: "Custom OpenAI-Compatible",
    baseUrl: "",
    model: ""
  }
};

export function loadByokProfile(): ByokProfile | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as ByokProfile;
  } catch {
    return null;
  }
}

export function ByokPanel({
  profile,
  onChange
}: {
  profile: ByokProfile | null;
  onChange: (next: ByokProfile | null) => void;
}) {
  const [preset, setPreset] = useState(profile?.preset ?? "otari");
  const [baseUrl, setBaseUrl] = useState(
    profile?.baseUrl ?? PRESETS["otari"]!.baseUrl
  );
  const [model, setModel] = useState(profile?.model ?? PRESETS["otari"]!.model);
  const [apiKey, setApiKey] = useState(profile?.apiKey ?? "");
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  function applyPreset(nextKey: string): void {
    setPreset(nextKey);
    const entry = PRESETS[nextKey];
    if (entry && nextKey !== "custom") {
      setBaseUrl(entry.baseUrl);
      setModel(entry.model);
    }
    setSavedMsg(null);
  }

  function handleSave(e: FormEvent): void {
    e.preventDefault();
    const next: ByokProfile = {
      preset,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      apiKey: apiKey.trim()
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    onChange(next);
    setSavedMsg("BYOK profile saved locally in browser storage.");
  }

  function handleDelete(): void {
    window.localStorage.removeItem(STORAGE_KEY);
    setApiKey("");
    onChange(null);
    setSavedMsg("Stored BYOK profile and key deleted.");
  }

  return (
    <section className="card">
      <h2>Bring Your Own Key (BYOK) — Browser Local Only</h2>
      <p className="hint" style={{ marginTop: 0, marginBottom: 14 }}>
        Optional: Right Fix Triage runs deterministic <code>R1–R9</code> checks and
        safety audits with <strong>zero key required</strong>. Adding a key lets the
        in-browser agent runtime call your chosen OpenAI-compatible router directly.
      </p>

      <form onSubmit={handleSave}>
        <div className="advanced-grid" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
          <label className="field">
            Provider Preset
            <select value={preset} onChange={(e) => applyPreset(e.target.value)}>
              {Object.entries(PRESETS).map(([key, item]) => (
                <option key={key} value={key}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Router Base URL
            <input
              type="url"
              required
              placeholder="https://api.otari.ai/api/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </label>
          <label className="field">
            Model ID
            <input
              type="text"
              required
              placeholder="llama-3.3-70b-versatile"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          <label className="field">
            API Key (stored only in localStorage)
            <input
              type="password"
              autoComplete="off"
              placeholder="sk-... / gsk_... / ollama"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
        </div>

        <div className="actions-row">
          <button type="submit" className="primary">
            Save Profile
          </button>
          <button type="button" onClick={handleDelete}>
            Delete Key
          </button>
          {profile?.apiKey && (
            <span className="pill zero-llm">
              Active: {PRESETS[profile.preset]?.label ?? profile.preset} ({profile.model})
            </span>
          )}
        </div>
      </form>

      {savedMsg && (
        <div className="missing-box" style={{ marginTop: 12 }}>
          {savedMsg}
        </div>
      )}

      <div className="mono-block" style={{ marginTop: 14 }}>
        Security &amp; Threat Boundary (Open Agentic Web MVP Spec §4):
        {"\n"}- Your API key stays in origin-scoped browser localStorage and is sent ONLY to the selected router base URL.
        {"\n"}- It is NEVER placed in URLs, agent-manifest.json, .network.json, traces, or requests to peer agent sites.
        {"\n"}- You can delete the stored profile at any time with "Delete Key".
        {"\n"}- Direct browser calls require the chosen router to permit browser CORS.
      </div>
    </section>
  );
}
