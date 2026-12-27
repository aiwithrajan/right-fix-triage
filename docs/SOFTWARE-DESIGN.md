# Software Design Document (SDD) — Right Fix Triage

| | |
|---|---|
| **Status** | Draft v0.1 (Proposed) |
| **Date** | 2026-12-28 |
| **Source docs** | `PRD-Right-Fix-Triage.md`, `Tech-Stack-Right-Fix-Triage.md`, `Retrieving-the-Right-Fix.md` |
| **Build target** | Phase 1: M0–M2 in Playwright/CDP (M3–M5 follow); Phase 2: Chrome MV3 extension |
| **Runtime** | Node `>=20.18.0` (verified on `v20.18.0`; no Node 22-only APIs used) |

> [!NOTE]
> This SDD maps every standard type of software design directly onto **Right Fix Triage**. Where fields or mechanics extend the draft v0.1 baseline in `Tech-Stack-Right-Fix-Triage.md` (to make `R1`–`R6` unambiguous and testable), they are marked as **proposed additions** for approval before coding.

---

## 1. Architectural Design (High-Level Design / HLD)

### 1.1 System Context & Boundary

Observation runs **on the user's side** so the tool captures real console errors, redirect hops, cookies/session context, and proxy-modified headers. The deterministic rule gate executes **before any LLM call**. Safety blocks live in code and cannot be overridden by any model output.

```mermaid
flowchart TD
    User["Developer (URL / Failing Flow)"] --> UI["React + Vite Verdict UI"]
    UI --> Daemon["Local Node 22+ Daemon"]

    subgraph Obs["Observation Layer (User Side)"]
        PW["Playwright Runner (CDP) - Phase 1"]
        EXT["Chrome MV3 Extension (chrome.debugger) - Phase 2"]
    end

    Daemon --> PW
    Daemon -.-> EXT
    PW --> Facts["Validated Facts Object (Zod)"]
    EXT -.-> Facts

    Facts --> Gate["Stage 0: Deterministic Gate Engine (Pure TS, R1-R6)"]
    Gate --> Safety["Safety Validator (Hard Blocks in Code)"]
    Safety --> Replay["CDP / Fetch Replay & Assertion Verifier"]
    Replay -->|"Pass"| Settled["Verdict: SETTLED + Receipt"]
    Replay -->|"Fail / Unobservable"| Abstain["Verdict: ABSTAIN (Named Missing Signal)"]

    Gate -->|"No Rule Matched (Ambiguous)"| Hyp["P1: Hypothesis Loop (Weighted State)"]
    Hyp --> Tools["Constrained Tools (4 Only: console, network, redirect, header_assert)"]
    Hyp --> Docs["Pinned Docs Retrieval (Context7 / Snapshot, ~1k tok)"]
    Tools --> Hyp
    Docs --> Hyp
    Hyp -->|"Evidence Closed"| HypVerdict["Verdict: HYPOTHESIS + Evidence"]
    Hyp -->|"Missing Evidence / Refused"| Abstain

    Settled --> Store["SQLite / JSON Run Store (Eval Dataset)"]
    HypVerdict --> Store
    Abstain --> Store
    Store --> UI
```

### 1.2 Architectural Constraints (Non-Negotiable)

- **No vector DB** — six deterministic rules and a constrained 4-tool surface do not require semantic search.
- **No agent frameworks (e.g., LangChain)** — research shows wider tool access lowers diagnostic accuracy (`CUJBench`: browser-only outperformed full-toolset agents).
- **No server-side agent runtime** — observation stays where the browser lives.
- **No blog corpus** — unbenchmarked and highest server variance; changelogs/blogs are excluded as sources of truth.
- **Zero mutation during observation (FR-1)** — passive capture only; replay re-issues safe requests without mutating production config.

---

## 2. Component & Module Design (Low-Level Design / LLD)

### 2.1 Monorepo Structure (TypeScript, Node 22+)

One shared type system (`packages/core`) powers the Playwright runner, the future Chrome MV3 extension, the React UI, and the Vitest evaluation harness.

```text
right-fix-triage/
├── package.json                  # npm/pnpm workspaces, Node >= 22
├── tsconfig.base.json            # strict: true, ESM
├── packages/
│   ├── core/                     # Zero browser/Node-IO deps (pure TS + Zod)
│   │   ├── src/
│   │   │   ├── schemas/
│   │   │   │   ├── facts.ts      # Facts Zod schema + inferred TS type
│   │   │   │   ├── verdict.ts    # Verdict, Receipt, SafetyViolation schemas
│   │   │   │   ├── hypothesis.ts # P1 HypothesisState & Action schemas
│   │   │   │   ├── eval.ts       # Scenario fixture + validity metadata schema
│   │   │   │   └── index.ts      # Exported JSON Schema generator
│   │   │   ├── safety/
│   │   │   │   ├── cors-guard.ts # Hard blocks: '*' + creds, unchecked reflection, null origin
│   │   │   │   └── csp-guard.ts  # Hard blocks: unsafe-inline / unsafe-eval widening
│   │   │   ├── rules/
│   │   │   │   ├── r1-cors-missing.ts
│   │   │   │   ├── r2-redirect-uri.ts
│   │   │   │   ├── r3-preflight.ts
│   │   │   │   ├── r4-spa-shell-404.ts
│   │   │   │   ├── r5-missing-env.ts
│   │   │   │   ├── r6-csp-block.ts
│   │   │   │   └── registry.ts   # Ordered rule evaluator (pure function)
│   │   │   └── metrics/
│   │   │       └── compute.ts    # gateHitRate, per-class accuracy, abstention, ECR, pass^k
│   │   └── test/
│   │       └── rules/*.test.ts   # Vitest unit + snapshot tests (M0, no browser)
│   │
│   ├── collector-playwright/     # Phase 1 CDP collector + replay verifier (M1–M2)
│   │   └── src/
│   │       ├── collector.ts      # Implements FactsCollector via Playwright CDP
│   │       ├── replayer.ts       # Implements Verifier (fetch / CDP Network replay)
│   │       ├── redact.ts         # Strips auth tokens/cookies before logging
│   │       └── index.ts
│   │
│   ├── collector-extension/      # Phase 2 placeholder: Chrome MV3 + chrome.debugger
│   │   └── src/manifest.json     # Shares packages/core directly
│   │
│   ├── hypothesis/               # P1 loop (M5) — isolated from Stage 0 hot path
│   │   └── src/
│   │       ├── router.ts         # OpenAI-compatible structured output adapter
│   │       ├── tools.ts          # Strict 4-tool surface + opaque session handle
│   │       ├── retrieval.ts      # Version-pinned docs (Context7 MCP / snapshot, ~1k tok cap)
│   │       └── loop.ts           # Weighted h_t update + TOOL_CALL/ASK/REFUSE/CONFIRM
│   │
│   ├── daemon/                   # Local HTTP/JSON server + SQLite run store
│   │   └── src/
│   │       ├── server.ts         # REST endpoints for UI + live session state
│   │       ├── store.ts          # better-sqlite3 repository (run log = eval dataset)
│   │       └── triage-service.ts # Orchestrates Collector -> Gate -> Verifier -> (P1)
│   │
│   ├── ui/                       # React + Vite single-page verdict app (M3)
│   │   └── src/
│   │       ├── components/
│   │       │   ├── UrlForm.tsx
│   │       │   ├── FactsPanel.tsx
│   │       │   ├── VerdictBadge.tsx
│   │       │   ├── ReceiptCard.tsx
│   │       │   ├── AbstainCard.tsx
│   │       │   └── SessionStatsBar.tsx
│   │       └── App.tsx
│   │
│   └── eval/                     # Evaluation harness (M4)
│       ├── fixtures/             # Per-class JSON/YAML + negative-window slice
│       └── src/
│           ├── runner.ts         # Runs matrix + k-repeat pass^k
│           └── report.ts         # Per-class table + risk-coverage data
```

### 2.2 Module Dependency Rules

```mermaid
flowchart LR
    Core["packages/core (pure)"]
    PW["collector-playwright"] --> Core
    EXT["collector-extension"] --> Core
    HYP["hypothesis (P1)"] --> Core
    Daemon["daemon"] --> Core
    Daemon --> PW
    Daemon --> HYP
    UI["ui (React)"] --> Core
    Eval["eval (Vitest)"] --> Core
    Eval --> PW
    Eval --> HYP
```

- `packages/core` **never** imports Playwright, SQLite, HTTP libraries, or LLM SDKs.
- `daemon` never invokes `hypothesis` when `GateEngine.evaluate()` returns a matched rule.

---

## 3. Data & Database Design (Schemas & ER Model)

### 3.1 Core Contracts (Zod → TypeScript & JSON Schema)

Base fields from `Tech-Stack-Right-Fix-Triage.md` are preserved. Fields marked `// +` are **proposed additions** required for deterministic `R1`–`R6` matching and auditability.

```ts
// Facts emitted by any FactsCollector (Playwright or MV3 extension)
export interface Facts {
  url: string;
  request: {
    method: string;
    headers: Record<string, string>;          // lowercased keys
    pageOrigin?: string;                      // + initiator origin (cross-origin check for R1)
    credentialsMode?: "omit" | "same-origin" | "include"; // + R1/safety check
  };
  response: {
    status: number;
    mime: string;
    headers: Record<string, string>;          // lowercased keys
    bodySnippet?: string;                     // + capped <= 2KB (R4 HTML shell / R5 error key)
  };
  redirects: Array<{
    from: string;
    to: string;
    status: number;
    acaoPresent?: boolean;                    // + detect redirect hop stripping ACAO (R1)
  }>;
  consoleErrors: Array<{
    text: string;
    source?: string;
    cspViolation?: {                          // + structured data for R6
      effectiveDirective: string;
      blockedUri: string;
      policy?: string;
    };
  }>;
  stack?: {
    frames: Array<{ file: string; line: number; col: number }>;
    sourceMapped?: boolean;                   // + required guard for R5
  };
  // + Rule-specific optional context (absent => ABSTAIN where required)
  preflight?: {
    status: number;
    requestMethod: string;
    requestHeaders: string[];
    headers: Record<string, string>;
    servedFromCache?: boolean;                // + R3 refusal condition
    interceptedByProxy?: boolean;             // + R3 refusal condition
  };
  oauthContext?: {
    sentRedirectUri?: string;                 // + extracted from auth URL
    registeredRedirectUris?: string[];        // + user-supplied; missing => R2 ABSTAIN
  };
  allowlistOrigins?: string[];                // + required before echoing any Origin (R1)
}

export interface Receipt {
  replayed: boolean;
  assertion: string;
  passed: boolean;
  // + Audit details
  replayedAt?: string;                        // ISO timestamp
  requestSummary?: string;                    // e.g. "GET https://api.example/me (Origin: https://app.example)"
  observedValue?: string;
  expectedCondition?: string;
  safetyCheckPassed?: boolean;
  failureReason?: string;
}

export type Verdict =
  | {
      kind: "SETTLED";
      rule: "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
      fix: string;
      receipt: Receipt;
      citations: string[];                    // + spec/doc reference URL
      modelInvoked: false;                    // + structural proof for FR-2
    }
  | {
      kind: "HYPOTHESIS";
      cause: string;
      evidence: string[];
      confidence: number;                     // 0..1 (note: uncalibrated ranking score)
      citations: string[];
      modelInvoked: true;
    }
  | {
      kind: "ABSTAIN";
      reason: string;
      missingObservation: string;             // required by FR-4
      candidateRule?: "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
      proposedFix?: string;                   // optional advisory when unverified
      modelInvoked: boolean;
    };
```

> [!IMPORTANT]
> **Validity metadata** on evaluation fixtures (`eval.ts`): every gold answer carries `{ version, validFrom, validUntil?, stillValidWhenOld: boolean, isNegativeWindow: boolean, errorClass }` so the harness measures staleness and negative-window false positives directly.

### 3.2 SQLite Schema (Run Log = Evaluation Dataset)

```mermaid
erDiagram
    SESSIONS ||--o{ RUNS : contains
    RUNS ||--|| FACTS_SNAPSHOTS : captures
    RUNS ||--o| RECEIPTS : verifies
    RUNS ||--o{ SAFETY_EVENTS : records
    RUNS ||--o{ HYPOTHESIS_TURNS : logs
    RUNS ||--o{ HUMAN_OVERRIDES : receives

    SESSIONS {
        text id PK
        text created_at
        text collector_mode "playwright | extension"
    }
    RUNS {
        text id PK
        text session_id FK
        text target_url
        text error_class "R1..R6 | NEGATIVE | UNKNOWN"
        text verdict_kind "SETTLED | HYPOTHESIS | ABSTAIN"
        text verdict_json
        text matched_rule "nullable"
        integer model_invoked "0 or 1"
        integer gate_latency_ms
        text created_at
    }
    FACTS_SNAPSHOTS {
        text run_id PK_FK
        text facts_json "redacted"
        text schema_version
    }
    RECEIPTS {
        text id PK
        text run_id FK
        integer replayed "0 or 1"
        text assertion
        integer passed "0 or 1"
        integer safety_passed "0 or 1"
        text observed_value
        text replayed_at
    }
    SAFETY_EVENTS {
        text id PK
        text run_id FK
        text rule_id
        text violation_code "WILDCARD_WITH_CREDS | UNCHECKED_REFLECTION | NULL_ORIGIN | UNSAFE_CSP"
        text blocked_payload
    }
    HYPOTHESIS_TURNS {
        text id PK
        text run_id FK
        integer turn_index
        text action "TOOL_CALL | ASK | REFUSE | CONFIRM"
        text weights_json "h_t vector"
        text tool_used "nullable"
        text doc_tokens_used
    }
    HUMAN_OVERRIDES {
        text id PK
        text run_id FK
        text original_verdict
        text reason
        text created_at
    }
```

---

## 4. Interface & API Design (Internal & Daemon Contracts)

### 4.1 Collector & Verifier Interfaces (`packages/core`)

```ts
export interface CaptureOptions {
  url: string;
  timeoutMs: number;
  allowlistOrigins?: string[];
  oauthContext?: Facts["oauthContext"];
  triggerAction?: "load" | "preflight";
}

export interface FactsCollector {
  readonly mode: "playwright" | "extension";
  collect(opts: CaptureOptions): Promise<Facts>;
}

export interface VerificationPlan {
  rule: "R1" | "R2" | "R3" | "R4" | "R5" | "R6";
  request: { method: string; url: string; headers: Record<string, string> };
  assertionDescription: string;
  evaluate: (res: Facts["response"], consoleErrors: Facts["consoleErrors"]) => {
    passed: boolean;
    observedValue: string;
    expectedCondition: string;
  };
}

export interface Verifier {
  replay(plan: VerificationPlan): Promise<Receipt>;
}
```

### 4.2 Local Daemon REST API (Bound to `127.0.0.1` only)

| Method & Path | Request Body | Response | Purpose |
|---|---|---|---|
| `POST /api/triage` | `{ url, allowlistOrigins?, oauthContext?, enableP1? }` | `{ runId, facts, verdict, gateLatencyMs }` | Run collection → gate → verify → (optional P1) |
| `POST /api/runs/:id/reverify` | `{}` | `{ runId, verdict, receipt }` | Re-run replay assertion after user applies a fix |
| `POST /api/runs/:id/override` | `{ reason }` | `{ recorded: true }` | Record human rejection of a `SETTLED` verdict |
| `GET /api/sessions/:id/metrics` | — | `{ total, gateHitRate, medianGateLatencyMs, overrideRate, byVerdict }` | Populate session stats bar (FR-6) |
| `GET /api/runs/:id` | — | Full redacted run record + safety events + P1 turns | Inspect or export as eval fixture |
| `GET /api/health` | — | `{ status: "ok", collector: "playwright" }` | UI readiness check |

### 4.3 P1 Constrained Tool Surface (4 Tools Only)

Every stateful call requires an explicit opaque `sessionHandle` (per MCP 2026-07-28 guidance — no implicit transport session):

1. `inspect_console({ sessionHandle, filter? })` → source-mapped errors & CSP violations.
2. `inspect_network({ sessionHandle, urlPattern? })` → status, MIME, sanitized request/response headers.
3. `inspect_redirects({ sessionHandle })` → ordered hop chain + whether `ACAO` survived each hop.
4. `assert_header({ sessionHandle, url, header, expected })` → deterministic pass/fail verification feedback.

No bash tool, no arbitrary web search tool, no file-write tool.

---

## 5. Behavioral & Dynamic Design (Flows & State Machine)

### 5.1 Triage State Machine

```mermaid
stateDiagram-v2
    [*] --> Collecting
    Collecting --> FactsInvalid : "Timeout / nav error"
    FactsInvalid --> ABSTAIN : "Name unreachable signal"

    Collecting --> GateEvaluating : "Valid Facts"
    GateEvaluating --> RefusedOrAbstain : "Rule refuses (unsafe / unobservable)"
    GateEvaluating --> SafetyCheck : "Rule matched (R1-R6)"
    GateEvaluating --> HypothesisLoop : "No rule matched & P1 enabled"
    GateEvaluating --> ABSTAIN : "No rule matched & P1 disabled"

    SafetyCheck --> RefusedOrAbstain : "Hard block violated"
    SafetyCheck --> Verifying : "Safety passed"

    Verifying --> SETTLED : "Replay assertion PASSED"
    Verifying --> ABSTAIN : "Replay FAILED (demote SETTLED -> ABSTAIN)"

    HypothesisLoop --> HypothesisLoop : "TOOL_CALL (budget left)"
    HypothesisLoop --> HYPOTHESIS : "CONFIRM + evidence closed"
    HypothesisLoop --> ABSTAIN : "REFUSE / ASK / budget exhausted"

    RefusedOrAbstain --> ABSTAIN
    SETTLED --> [*]
    HYPOTHESIS --> [*]
    ABSTAIN --> [*]
```

### 5.2 Key Sequence — Gate Hit vs. Failed Verification Demotion

```mermaid
sequenceDiagram
    participant U as Developer (UI)
    participant D as Local Daemon
    participant C as Playwright Collector
    participant G as Gate Engine (Pure TS)
    participant S as Safety Guard
    participant V as Replay Verifier
    participant DB as SQLite Store

    U->>D: POST /api/triage { url }
    D->>C: collect(url) [non-mutating]
    C-->>D: Facts (redacted, Zod-validated)
    D->>G: evaluate(Facts) [0 LLM calls]
    alt Rule Matched (e.g. R1)
        G-->>D: GateHit { rule, fix, VerificationPlan }
        D->>S: validateFixSafety(fix, Facts)
        alt Hard Block Triggered
            S-->>D: SafetyViolation
            D->>DB: save(ABSTAIN + SAFETY_EVENTS)
            D-->>U: ABSTAIN (safety violation named)
        else Safety OK
            D->>V: replay(VerificationPlan)
            V-->>D: Receipt { replayed, assertion, passed }
            alt passed === true
                D->>DB: save(SETTLED + Receipt, model_invoked=0)
                D-->>U: SETTLED + Receipt
            else passed === false
                D->>DB: save(ABSTAIN [demoted], Receipt)
                D-->>U: ABSTAIN (fix not yet verified + Receipt)
            end
        end
    else No Rule Matched
        G-->>D: NoMatch
        D->>DB: save(ABSTAIN or enter P1)
        D-->>U: ABSTAIN / HYPOTHESIS
    end
```

---

## 6. Algorithm & Logic Design (Rules `R1`–`R6` & P1 Loop)

### 6.1 Stage 0 Deterministic Rule Engine (`registry.ts`)

Rules run in deterministic order `R3 → R1 → R2 → R4 → R5 → R6` (`R3` runs before `R1` so an active `OPTIONS` preflight failure is never shadowed by a missing `ACAO` on the actual response). First unambiguous match wins; any rule whose **refusal condition** triggers emits an explicit `ABSTAIN` (naming the unavailable signal or unsafe condition) instead of silently guessing downstream.

| Rule | Match Preconditions (All Must Hold) | Deterministic Fix Output | Replay Assertion | Refusal / `ABSTAIN` Trigger |
|---|---|---|---|---|
| **R1** CORS missing | Cross-origin (`pageOrigin !== responseOrigin`), no `access-control-allow-origin` on final response | Emit exact allowlisted `Origin` + `Vary: Origin`; credentials off unless allowlisted | Replay with `Origin`; assert `ACAO === origin` and NOT (`*` with `ACAC: true`) | `Origin` is `null`; redirect hop stripped headers; `allowlistOrigins` missing when credentials are on |
| **R2** Redirect URI mismatch | OAuth error `redirect_uri_mismatch` OR `sentRedirectUri` present | Register exact byte-for-byte string (scheme, case, trailing `/`), or update client | Replay auth request; assert provider accepts redirect | `registeredRedirectUris` not supplied/visible → `ABSTAIN` |
| **R3** Preflight failure | `preflight` present (`OPTIONS`) and lacks actual request method or non-simple headers | Add missing method/header to `Access-Control-Allow-Methods` / `-Headers` | Replay `OPTIONS`; assert required method/headers present | `servedFromCache` or `interceptedByProxy` is true |
| **R4** 404 served SPA shell | Path looks like static asset or `/api/*`, `response.mime` includes `text/html`, body contains HTML shell marker | Fix route, rewrite exclusion, or base path | Replay asset/API path; assert expected non-HTML status/MIME | Runtime-generated non-enumerable path |
| **R5** Missing env var | `response.status` is `500` or `502` AND stack/error names an exact missing env key | Set named env var and redeploy | Replay request; assert status in `200..299` | `!stack.sourceMapped` OR key name not present |
| **R6** CSP directive block | `consoleErrors` contains `cspViolation` with `effectiveDirective` + `blockedUri` | Add exact origin/source to `effectiveDirective` | Replay page; assert zero matching CSP violation in console | Fix requires `unsafe-inline` / `unsafe-eval` |

**Quiet-window guard (negative window):** if `response.status` is `2xx`, zero `consoleErrors`, no `redirect_uri_mismatch`, and no failed preflight → gate immediately returns `ABSTAIN` with `reason: "No verifiable defect observed"` (never invents a fault).

### 6.2 P1 Hypothesis Loop (`packages/hypothesis/src/loop.ts`)

Only invoked when Stage 0 returns `NoMatch` and `enableP1 === true`:

1. Initialize candidate cluster weights $h_0 \in \mathbb{R}^K$ (one cluster per root cause, e.g., proxy header `X-Forwarded-Proto`, LNA permission prompt, cookie SameSite, DNS/TLS, unknown).
2. At each turn $t \le T_{\max}$ (default $T_{\max} = 5$):
   - Require one of 4 explicit actions: `TOOL_CALL`, `ASK`, `REFUSE`, `CONFIRM`.
   - On `TOOL_CALL`: call one of the 4 constrained tools via `sessionHandle`, optionally fetch pinned docs (token cap ~1,050 tokens/lookup, zero blog results), recompute $h_t$.
   - On `CONFIRM`: enforce **evidence closure** — the chosen cause MUST cite at least one concrete tool observation collected in this run AND pass `SafetyGuard` AND cite a doc source. Otherwise force downgrade to `ABSTAIN`.
   - On `REFUSE` / `ASK` / budget hit: emit `ABSTAIN` naming the exact missing observation.

---

## 7. Security & Safety Design (Threat Model & Hard Blocks)

| Threat / Failure Mode | Structural Mitigation in Code |
|---|---|
| `ACAO: *` with `ACAC: true` | `cors-guard.ts` parses lowercased headers and throws `SafetyViolation("WILDCARD_WITH_CREDS")` — impossible to emit in `SETTLED` or `HYPOTHESIS`. |
| Arbitrary `Origin` reflection | `cors-guard.ts` requires exact string membership in `allowlistOrigins` whenever echoing an `Origin`, and requires `Vary: Origin`. Regex/substring/suffix matches are forbidden. |
| `Origin: null` allowlisting | Rejected outright in `cors-guard.ts` (`NULL_ORIGIN`). |
| CSP weakening (`unsafe-inline` / `unsafe-eval`) | `csp-guard.ts` rejects any suggested directive adding those keywords. |
| Secret / session leakage in SQLite logs | `redact.ts` strips `authorization`, `cookie`, `set-cookie`, and query tokens (`code`, `token`, `client_secret`) before persistence or UI display. |
| SSRF / local network abuse by daemon | Daemon binds exclusively to `127.0.0.1`; optional user confirmation before targeting loopback/private RFC1918 addresses; read-only HTTP methods during replay by default. |
| OWASP Excessive Agency (LLM tools) | Hard 4-tool allowlist; no shell, no code-write, no auto-deploy, no unverified `SETTLED`. |

---

## 8. UI / UX Design (Single-Page Verdict Workspace)

### 8.1 Layout Wireframe (M3)

```text
+-------------------------------------------------------------------+
| Right Fix Triage          [Session Gate Hit: 4/5 (80%)]  [142 ms] |
+-------------------------------------------------------------------+
| Target URL: [ https://app.example.com/api/me        ] [ Run ]     |
| Optional: Allowlisted Origins [ https://app.example.com ]         |
|           OAuth Registered URIs [ (expand) ]  [ ] Enable P1 Loop  |
+-------------------------------------------------------------------+
| VERDICT BANNER                                                    |
|   [● SETTLED — R1]  or  [◐ HYPOTHESIS]  or  [○ ABSTAIN]           |
|   Fix / Cause / Named Missing Observation                         |
|   Citation: MDN / OWASP / RFC link (version-pinned)               |
+-------------------------------------------------------------------+
| VERIFICATION RECEIPT                                              |
|   Replayed: YES    Assertion: ACAO === https://app.example.com    |
|   Status: PASS     Safety check: PASS   [ Re-verify Now ]         |
+-------------------------------------------------------------------+
| OBSERVED FACTS (collapsible raw signals)                          |
|   Status: 200 | MIME: application/json | Redirects: 0             |
|   Headers: ... (redacted) | Console errors: 1                     |
+-------------------------------------------------------------------+
| [ Disagree / Override Verdict ]     [ Export Eval Fixture JSON ]  |
+-------------------------------------------------------------------+
```

### 8.2 Visual & Copy Rules

- Verdict badges use fixed vocabulary only: `SETTLED`, `HYPOTHESIS`, `ABSTAIN` (never "Fixed!" without a passing receipt).
- `ABSTAIN` is styled as an honest, high-contrast neutral/info state — **not** a red crash error.
- `modelInvoked: false` displays a subtle badge (`Settled deterministically — 0 LLM calls`).

---

## 9. Test & Evaluation Design

### 9.1 Layered Test Strategy

1. **Unit & Snapshot Tests (`M0`, Vitest)**: every rule `R1`–`R6` has positive match, refusal condition, safety-block rejection, and snapshot assertions. Runs in milliseconds with zero browser.
2. **Collector Integration Tests (`M1`–`M2`, Playwright)**: local deterministic test HTTP server serving real CORS, preflight, redirect, SPA-404, 500-stack, and CSP pages — plus 10 live sites smoke check.
3. **Evaluation Harness (`M4`, Vitest + Fixture Matrix)**:
   - **Stratified classes**: `R1`, `R2`, `R3`, `R4`, `R5`, `R6` + `NEGATIVE` (healthy sites where nothing is wrong — mandatory because quiet-window false positives hit up to 55% in literature).
   - **Validity metadata**: each fixture records `version`, `validFrom`, `validUntil`, and `stillValidWhenOld` to catch recency regressions.
   - **Reported separately per class (never pooled)**:
     - Accuracy (`correct / total`)
     - Abstention rate (`abstained / total`)
     - Evidence-closure rate (`verdicts citing discriminating evidence / verdicts`)
     - `pass^k` (for P1 runs: fraction where all `k` repeated runs succeed; e.g., $0.9^8 \approx 43\%$)
     - Risk–coverage curve (JSON/CSV output, not a single hardcoded threshold)

### 9.2 Falsification Check

Logged in harness output: if `gateHitRate` is low and per-class accuracy approaches the un-gated literature floor (21.6% overall on CUJBench; 25.3% Medium / 10.0% Hard on ORCA-bench), flag the run as failing the design thesis.

---

## 10. Deployment & Observability Design

### 10.1 Two-Phase Rollout

### 10.1 Two-Phase Rollout & SDLC Milestones

- **Phase 1 (`M0–M6`):**
  - `M0`: `@right-fix-triage/core` (`Facts`/`Verdict`/`Receipt` schemas, hard CORS/CSP blocks, `R1`–`R9` pure functions, metrics, Vitest snapshots).
  - `M1`: `@right-fix-triage/collector-playwright` (CDP facts collector, redaction, CSP parser, 10-site smoke check).
  - `M2`: Replay verifier (`PlaywrightVerifier`), live-response safety check, `SETTLED → ABSTAIN` demotion.
  - `M3`: `@right-fix-triage/daemon` (`127.0.0.1` HTTP API + `JsonRunStore`) & `@right-fix-triage/ui` (React + Vite verdict workspace).
  - `M4`: `@right-fix-triage/eval` (57 stratified fixtures, negative-window slice, validity metadata, `pass^5`, falsification check).
  - `M5`: `@right-fix-triage/hypothesis` (optional P1 loop: pre-seeded evidence, `maxTokens: 300`, `maxTurns: 3`, `HypothesisCache`, strict 4-tool surface, hard closure gates).
  - `M6`: Open Agentic Web MVP Spec Conformance (`LICENSE`, `/agent-manifest.json`, `/right_fix_triage.network.json`, `/links.json`, `/runtime/runtime.js`, `/site-actions.js`, BYOK panel, consent-gated peer loader).
- **Phase 2 (`M7`):** `@right-fix-triage/collector-extension` — Chrome MV3 extension (`chrome.debugger` / CDP) reusing `@right-fix-triage/core` directly on the user's real authenticated browser tab (`packages/collector-extension/dist/` loaded unpacked).
- **Hackathon Delivery (`M8`):** Public HTTPS deployment (Docker / static host), screenshots, English description, and <2 min YouTube demo video.

### 10.2 Observability & Error Handling

- Every run writes a single structured record to SQLite (or JSONL fallback) with `gateLatencyMs`, `modelInvoked`, `matchedRule`, `verdictKind`, and `schemaVersion`.
- Collector timeouts (default 15s), DNS failures, and non-HTTP navigation errors never crash the daemon — they map cleanly to `ABSTAIN` with `missingObservation` naming the unreachable signal.
- `SIGINT` cleanly closes the Playwright browser context and SQLite connection.

---

## Open Design Decisions (Before Starting M0)

1. **Pre-fix vs. post-fix `SETTLED` semantics** (PRD Open Question #2): since v1 does not edit the user's live server, a live replay of a broken site will fail the post-fix assertion until the user applies the fix. Should we keep the strict 3-value `Verdict` union and return `ABSTAIN` with `proposedFix` + `candidateRule` until the user clicks **Re-verify Now** (recommended — matches FR-3 literally), or add a 4th UI sub-label ("Pending Replay")?
2. **Schema additions (`// +` fields)**: approve extending the base `Facts` and `Receipt` types with `pageOrigin`, `credentialsMode`, `preflight`, `oauthContext`, `cspViolation`, `allowlistOrigins`, and `sourceMapped` so `R1`–`R6` can actually fire deterministically?
3. **Evaluation set size** (PRD Open Question #3): minimum viable fixture count per class for M4 (e.g., 5–10 scenarios × 6 rules + 10 negative windows = 40–70 fixtures)?
4. **Workspace copy**: once approved, should we also save a copy of this SDD and begin scaffolding **M0**?
