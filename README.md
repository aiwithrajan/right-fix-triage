# Right Fix Triage

A rule-gated triage tool that settles mechanically verifiable website faults, proves each fix by replaying the request, and refuses the rest with a named reason.

## Why

- **Deterministic gate before any LLM call:** Settles unambiguous configuration faults (`R1`–`R6`) with pure TypeScript rules before spending a token.
- **Verification receipt required:** A verdict is `SETTLED` only when a replay assertion passes. A failed replay demotes `SETTLED` to `ABSTAIN`.
- **Abstention as a first-class output:** When a required observation is missing (e.g. OAuth registered URI list, unmapped stack trace), the tool emits `ABSTAIN` naming the unavailable signal instead of guessing.
- **Hard safety blocks in code:** `Access-Control-Allow-Origin: *` with `Access-Control-Allow-Credentials: true`, unchecked `Origin` reflection, `null` origin allowlisting, and unsafe CSP weakening (`unsafe-inline` / `unsafe-eval`) are rejected structurally.

## Supported Gate Rules (`R1`–`R9`)

| Rule | Class | Refuses / Abstains When |
|---|---|---|
| `R1` | CORS header missing | `Origin` is `null`, redirect hop strips headers, or allowlist missing with credentials |
| `R2` | Redirect URI mismatch | Provider's registered URI list is unavailable |
| `R3` | Preflight failure | Preflight is cached or intercepted by an unobservable proxy |
| `R4` | 404 served SPA shell | Path is runtime-generated and non-enumerable |
| `R5` | Missing env var after deploy | Stack trace is not source-mapped or key name is missing |
| `R6` | CSP directive block | Fix would require weakening policy (e.g. `unsafe-inline`) |
| `R7` | Mixed content block | Blocked `http://` URL targets `localhost` / loopback |
| `R8` | Cookie `SameSite=None` without `Secure` | Page is served over plain `http://` (attributes only; cookie values redacted) |
| `R9` | Chrome Local Network Access block | Initiating page is non-HTTPS |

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

- [Project Log & Benchmark Report](docs/PROJECT-LOG.md)
- [PRD](docs/PRD-Right-Fix-Triage.md)
- [Tech Stack](docs/Tech-Stack-Right-Fix-Triage.md)
- [Software Design Document (SDD)](docs/SOFTWARE-DESIGN.md)
- [Research Report — Retrieving the Right Fix](docs/Retrieving-the-Right-Fix.md)

## Status

**v1.1 complete (`M0–M5` + `R7`–`R9` + P1 speed optimizations)**:
- `@right-fix-triage/core` — Zod schemas, CORS/CSP hard guards, **`R1`–`R9`** pure rule engine (`R3` before `R1`), quiet-window guard, stratified metrics (28/28 tests).
- `@right-fix-triage/collector-playwright` — Playwright/CDP facts collector, secret/cookie-value redaction, attribute-only cookie parsing, legacy & modern Chromium CSP parser, `OPTIONS` preflight probe, redirect-hop `ACAO` tracking, replay verifier (`R1`–`R9`, browser console replay for `R6`/`R7`/`R9`, live safety checks & demotion), `runTriageOnce`, 10-site smoke check, M2 demo (21/21 tests).
- `@right-fix-triage/hypothesis` — Optional P1 loop with weighted `h_t` state, strict 4-tool surface, opaque `sessionHandle`, version-pinned docs (`<= 1,050` tokens), **pre-seeded Turn 0 evidence (`2.0×` fewer LLM calls)**, **`maxTokens: 300`**, **`maxTurns: 3`**, **`HypothesisCache` (`0.09 ms` repeat hit, never caches `SETTLED`)**, OpenAI-compatible router, 3 hard gates on `CONFIRM` (9/9 tests).
- `@right-fix-triage/daemon` — `127.0.0.1` HTTP REST server + atomic JSON run store (`JsonRunStore`), optional P1 routing **only** on `NO_MATCH` with signature cache, static UI hosting (3/3 tests).
- `@right-fix-triage/ui` — React + Vite single-page verdict workspace (`SETTLED` / `HYPOTHESIS` / `ABSTAIN`, receipt, **Re-verify Now**, override, fixture JSON export, P1 turn trace, live session metrics).
- `@right-fix-triage/eval` — **57 stratified fixtures** (`R1`–`R9`, 10 `NEGATIVE` quiet windows, 6 `UNKNOWN`), `pass^5: 100.0%`, median gate latency `0.17 ms`, `0.0%` quiet-window FP rate, `46.3%` actionable gate hit rate, falsification check `PASS` (2/2 tests). *(See [docs/PROJECT-LOG.md](docs/PROJECT-LOG.md) for full timeline and live Ollama benchmark.)*

Next (Phase 2): **Chrome MV3 extension** (`chrome.debugger` / CDP) reusing `@right-fix-triage/core` unchanged.

## Quick Start

```bash
npm install
npm run build
npm run typecheck
npm test
npm run eval -w @right-fix-triage/eval
npm run bench -w @right-fix-triage/hypothesis
npm start                                               # Serves UI + API at http://127.0.0.1:4321
npm run demo -w @right-fix-triage/collector-playwright
npm run smoke -w @right-fix-triage/collector-playwright
```

### Optional P1 Hypothesis Loop (Only Runs on `NO_MATCH`)

```bash
OPENAI_API_KEY=... OPENAI_BASE_URL=https://api.openai.com/v1 OPENAI_MODEL=gpt-4o-mini npm start
```
