# Technical Design — Right Fix Triage

**Stack and architecture for the rule-gated triage defined in `PRD-Right-Fix-Triage.md`.**

| | |
|---|---|
| **Status** | Draft v0.1 |
| **Date** | 2026-12-27 |
| **Companion docs** | `PRD-Right-Fix-Triage.md`, `Retrieving-the-Right-Fix.md` |

---

## 1. The one decision that shapes the stack

Where the tool observes from.

A hosted service sees only what a fresh browser sees. It cannot see the user's console, their session, the failing hop, or a header a proxy stripped. Since the product's value is a **verified verdict about the user's live site**, observation has to happen on the user's side.

| Option | Sees console / network | Sees user session | Install friction | Use for |
|---|---|---|---|---|
| **Chrome extension (MV3)** with `chrome.debugger` | Yes (CDP) | Yes | Medium (store or unpacked) | Product form |
| **Local runner** with Playwright (CDP) | Yes (CDP) | Only if scripted | Low | Harness, demos |
| Hosted headless Chrome | Yes | No | None | Reports only — not the gate |

**Recommendation:** build the gate against a **Facts schema** that both collectors produce. Start with the Playwright runner (fast, reproducible, no store review); ship the extension as the delivery vehicle once the gate is proven.

---

## 2. Architecture

```
┌─ Observation (user side) ─────────────────────────────┐
│  Chrome extension (MV3)  →  chrome.debugger / CDP      │
│  or local runner: Playwright (CDP)                     │
│  emits Facts: status, MIME, ACAO present?, redirects,  │
│               console errors, stack (source-mapped)    │
└──────────────────────┬─────────────────────────────────┘
                       ▼
┌─ Gate engine (deterministic, no LLM) ──────────────────┐
│  TS pure functions, R1–R6, Zod-validated Facts → Verdict│
│  fires → SETTLED + verification plan                   │
│  no fire → HYPOTHESIS path                            │
└──────────────────────┬─────────────────────────────────┘
          ┌────────────┴────────────┐
          ▼                         ▼
┌─ Verification ─────────┐  ┌─ Hypothesis loop (P1) ──────┐
│  replay request via CDP│  │  LLM + constrained tools    │
│  assert header/status  │  │  weighted hypothesis state  │
│  pass → SETTLED        │  │  evidence closure required  │
│  fail → ABSTAIN        │  │  else ABSTAIN               │
└────────────────────────┘  └──────────────┬──────────────┘
                                            ▼
                               ┌─ Retrieval ─────────────────┐
                               │  version-pinned docs only   │
                               │  ~1k tokens/lookup budget   │
                               └─────────────────────────────┘
```

---

## 3. Stack, layer by layer

| Layer | Choice | Why | Alternative |
|---|---|---|---|
| Language | **TypeScript**, Node 22+ | One type system shared by extension, gate and harness; the gate rules and verdict schema *are* the product | Python — fine for the harness, splits types across three artifacts |
| Observation | **Chrome MV3 extension** using `chrome.debugger` (CDP) | Sees the real console, network and redirect chain; the only place R1–R6 are observable | Playwright/CDP local runner — no install, no user session |
| Local runner | **Playwright** (CDP) | Drives replay and the evaluation harness; same protocol as the extension | Chrome DevTools MCP directly |
| Gate engine | **Pure TS functions + Zod** for Facts/Verdict | Deterministic, snapshot-testable, zero dependencies, no model call on the hot path | Rules in a DSL — overkill for six rules |
| Verdict schema | **Zod → JSON Schema** | Single source of truth for UI, API and eval fixtures | — |
| Hypothesis loop (P1) | Any **OpenAI-compatible router** with structured outputs (Otari fits the agentic-web track) | Router-agnostic; tool surface restricted to console / network / redirect / header-assert | Anthropic native |
| Retrieval | **Context7 MCP** or a pinned docs snapshot, ~1k tokens | 85.7% vs 86.2% accuracy at a fifth of the tokens; 2.3% vs 7.3–8.0% wrong-answer rate | Raw web search — noisier, induces overconfidence |
| Replay / verify | `fetch` / CDP `Network` replay + header assertions | The receipt is the product; no fix without it | — |
| Evaluation | **Vitest** + JSON/YAML scenario fixtures + a pass^k runner | Per-class accuracy, abstention, evidence closure, negative-window slice | — |
| UI | **React + Vite** served by the local daemon | One page: facts, verdict, receipt, gate hit rate | Next.js — more than needed |
| Storage | **SQLite** (better-sqlite3) or JSON run records | The run log *is* the evaluation dataset | Postgres — no |

---

## 4. What not to use

- **No vector database.** Six deterministic rules and a constrained tool surface do not need semantic retrieval.
- **No LangChain / agent framework.** The measured failure mode is *too much tool access* — browser-only agents outperformed full-toolset agents. Keep the surface small by construction.
- **No server-side agent runtime.** The observation has to happen where the browser is.
- **No blog corpus.** No benchmark exists; the only proxy shows the widest variance.

---

## 5. Core data contracts

### Facts — what the collector emits

```ts
type Facts = {
  url: string;
  request: { method: string; headers: Record<string, string> };
  response: { status: number; mime: string; headers: Record<string, string> };
  redirects: Array<{ from: string; to: string; status: number }>;
  consoleErrors: Array<{ text: string; source?: string }>;
  stack?: { frames: Array<{ file: string; line: number; col: number }> };
};
```

### Verdict — what the gate returns

```ts
type Verdict =
  | { kind: "SETTLED"; rule: "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
      fix: string; receipt: Receipt }
  | { kind: "HYPOTHESIS"; cause: string; evidence: string[]; confidence: number }
  | { kind: "ABSTAIN"; reason: string; missingObservation: string };

type Receipt = {
  replayed: boolean;
  assertion: string;      // e.g. "Access-Control-Allow-Origin === https://app.example"
  passed: boolean;
};
```

**Rule of the gate:** a failed verification demotes `SETTLED` to `ABSTAIN`. The system never keeps a claim it could not replay.

---

## 6. The six gate rules (implementation shape)

Each rule is `observation → fact → fix → verification → refusal condition`. A rule fires only on an unambiguous observation; otherwise it passes the case downstream.

| # | Class | Observation | Fix | Verification | Refuse when |
|---|---|---|---|---|---|
| R1 | CORS header missing | Cross-origin response without `Access-Control-Allow-Origin` | Echo exact origin + `Vary: Origin`, allowlist-checked, credentials off unless allowlisted | Replay; assert header equals origin; assert no `*` with credentials | Origin is `null`, or a redirect hop strips headers |
| R2 | Redirect URI mismatch | `redirect_uri` sent ≠ any registered URI byte-for-byte | Register the exact string, or correct the client | Replay authorization request; assert provider accepts | Registered list not visible → `ABSTAIN` |
| R3 | Preflight failure | `OPTIONS` response lacks method or header the request uses | Add method/header to preflight response | Replay preflight; assert `-Methods` / `-Headers` include them | Preflight cached or intercepted by a proxy |
| R4 | 404 served the SPA shell | HTML returned for an asset/API path | Correct route, rewrite, or base path | Replay; assert status and content type | Path generated at runtime and not enumerable |
| R5 | Missing env var after deploy | 502/500 with stack naming a missing key | Set variable, redeploy | Replay; assert status returns to 2xx | Stack not source-mapped, or key not named |
| R6 | CSP directive block | Console refusal naming directive and blocked resource | Add specific source to that directive | Replay; assert no violation | Fix would require `unsafe-inline` and weaken policy |

**Non-negotiable, enforced in code:** `*` + `Access-Control-Allow-Credentials: true` rejected outright; unchecked `Origin` reflection rejected outright; no `SETTLED` without a passing receipt.

---

## 7. Build order

| Milestone | Deliverable | Done when |
|---|---|---|
| M0 | Facts schema + R1–R6 as pure TS functions, Vitest snapshots | No browser needed; rules unit-tested |
| M1 | Playwright facts collector | Runs on 10 live sites; no model call when a rule fires |
| M2 | Replay + assertion receipt | Failed verification demotes `SETTLED` → `ABSTAIN` |
| M3 | React verdict page | Abstention names the missing observation |
| M4 | Evaluation harness | Per-class accuracy, abstention, evidence closure, negative-window slice |
| M5 | Hypothesis loop (P1) | Model-assisted verdicts carry named evidence or abstain |

**Cheapest path to a defensible demo: M0–M2 in Playwright only.** The extension is a delivery vehicle, not the evidence.

---

## 8. Metrics wired into the stack

| Metric | Where computed | Why it matters |
|---|---|---|
| **Rule-gate hit rate** | Gate engine, per session | Headline number — proves the gate is subtracting work |
| Accuracy | Harness, per class | Per-class, never pooled |
| Abstention rate | Harness, per class | Reported separately from error, never merged |
| Evidence-closure rate | Harness | Share of verdicts naming the discriminating evidence |
| pass^k | Harness (k repeated runs) | 90% per attempt ≈ 43% at pass^8 |
| Human override rate | UI | How often a user rejects a `SETTLED` verdict |
| Gate latency | Gate engine | Time to verdict for gate-settled cases |

**Falsification condition:** if gate hit rate is low and per-class accuracy sits near the literature's best-achieved rates (21.6% overall; 25.3% Medium, 10.0% Hard), the gate is not subtracting enough and the system is doing expensive guessing.

---

*Grounded in `Retrieving-the-Right-Fix.md`. Vendor figures are labelled self-reported there and are not used as targets here.*
