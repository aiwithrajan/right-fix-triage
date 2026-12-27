# Right Fix Triage

A rule-gated triage tool that settles mechanically verifiable website faults, proves each fix by replaying the request, and refuses the rest with a named reason.

## Why

- **Deterministic gate before any LLM call:** Settles unambiguous configuration faults (`R1`–`R6`) with pure TypeScript rules before spending a token.
- **Verification receipt required:** A verdict is `SETTLED` only when a replay assertion passes. A failed replay demotes `SETTLED` to `ABSTAIN`.
- **Abstention as a first-class output:** When a required observation is missing (e.g. OAuth registered URI list, unmapped stack trace), the tool emits `ABSTAIN` naming the unavailable signal instead of guessing.
- **Hard safety blocks in code:** `Access-Control-Allow-Origin: *` with `Access-Control-Allow-Credentials: true`, unchecked `Origin` reflection, `null` origin allowlisting, and unsafe CSP weakening (`unsafe-inline` / `unsafe-eval`) are rejected structurally.

## Supported Gate Rules (`R1`–`R6`)

| Rule | Class | Refuses / Abstains When |
|---|---|---|
| `R1` | CORS header missing | `Origin` is `null`, redirect hop strips headers, or allowlist missing with credentials |
| `R2` | Redirect URI mismatch | Provider's registered URI list is unavailable |
| `R3` | Preflight failure | Preflight is cached or intercepted by an unobservable proxy |
| `R4` | 404 served SPA shell | Path is runtime-generated and non-enumerable |
| `R5` | Missing env var after deploy | Stack trace is not source-mapped or key name is missing |
| `R6` | CSP directive block | Fix would require weakening policy (e.g. `unsafe-inline`) |

## Build Plan (Iterative & Eval-Gated)

| Milestone | Deliverable | Done When |
|---|---|---|
| **M0** | `Facts` / `Verdict` / `Receipt` schemas + safety guards + `R1`–`R6` pure TS functions | Vitest unit & snapshot tests pass (no browser needed) |
| **M1** | Playwright (CDP) facts collector | Runs on 10 live sites; zero model calls on rule hits |
| **M2** | Replay verifier + receipt | Failed verification demotes `SETTLED` → `ABSTAIN` |
| **M3** | React + Vite single-page verdict UI | Every `ABSTAIN` names the missing observation |
| **M4** | Evaluation harness | Per-class accuracy, abstention, evidence closure, negative-window slice |
| **M5** | P1 hypothesis loop | Model-assisted verdicts cite collected evidence or abstain (`pass^k` tracked) |

*Phase 2 packages a Chrome MV3 extension (`chrome.debugger`) reusing `packages/core` unchanged.*

## Non-Goals (v1)

- General "fix my website" diagnosis from ambiguous symptoms
- Blog posts as a source of truth
- Automatic code patching, PR creation, or deploy mutation
- Vector databases, bloated agent frameworks, or server-side agent runtimes

## Docs

- [PRD](docs/PRD-Right-Fix-Triage.md)
- [Tech Stack](docs/Tech-Stack-Right-Fix-Triage.md)
- [Software Design Document (SDD)](docs/SOFTWARE-DESIGN.md)
- [Research Report — Retrieving the Right Fix](docs/Retrieving-the-Right-Fix.md)

## Status

**v1 complete (M0–M5)**:
- `@right-fix-triage/core` — Zod schemas + JSON Schema export, CORS/CSP structural safety guards, `R1`–`R6` pure rule engine (`R3` before `R1`), quiet-window guard, stratified metrics helpers (28/28 tests).
- `@right-fix-triage/collector-playwright` — Playwright/CDP facts collector, secret/header/URL redaction, legacy & modern Chromium CSP parser, `OPTIONS` preflight probe, redirect-hop `ACAO` tracking, replay verifier (`PlaywrightVerifier`) with live-response safety checks & `SETTLED` → `ABSTAIN` demotion, `runTriageOnce`, 10-site smoke check (0 false positives, 0 LLM calls), and M2 demo (20/20 tests).
- `@right-fix-triage/hypothesis` — Optional P1 loop with weighted `h_t` hypothesis state, strict 4-tool allowlist (`inspect_console`, `inspect_network`, `inspect_redirects`, `assert_header`), explicit opaque `sessionHandle`, version-pinned docs snapshot (no blog posts, superseded filtered out, `<= 1,050` tokens/lookup), OpenAI-compatible router adapter, and hard evidence-closure / citation / safety gates on `CONFIRM` (8/8 tests).
- `@right-fix-triage/daemon` — `127.0.0.1` HTTP REST server + atomic JSON run store (`JsonRunStore`), optional P1 routing **only** on `NO_MATCH`, static UI hosting (3/3 integration tests).
- `@right-fix-triage/ui` — React + Vite single-page verdict workspace (`SETTLED` / `HYPOTHESIS` / `ABSTAIN`, `Missing observation`, `Deterministic — 0 LLM calls`, receipt, **Re-verify Now**, override, fixture JSON export, P1 turn trace, live session metrics).
- `@right-fix-triage/eval` — 48 stratified fixtures (`R1`–`R6`, 10 `NEGATIVE` quiet windows, 6 `UNKNOWN`) with validity metadata, per-class report, risk-coverage curve, `pass^5: 100.0%`, `0.0%` quiet-window FP rate, `50.0%` actionable gate hit rate (`33.3%` overall), falsification check `PASS` (2/2 tests). *(Synthetic baseline — track live `gateHitRate` and `overrideRate` per session in production.)*

Next (Phase 2): **Chrome MV3 extension** (`chrome.debugger` / CDP) reusing `@right-fix-triage/core` unchanged.

## Quick Start

```bash
npm install
npm run build
npm run typecheck
npm test
npm run eval -w @right-fix-triage/eval
npm start                                               # Serves UI + API at http://127.0.0.1:4321
npm run demo -w @right-fix-triage/collector-playwright
npm run smoke -w @right-fix-triage/collector-playwright
```

### Optional P1 Hypothesis Loop (Only Runs on `NO_MATCH`)

```bash
OPENAI_API_KEY=... OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_MODEL=gpt-4o-mini npm start
```
