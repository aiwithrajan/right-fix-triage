# Right Fix Triage — Project Log & Benchmark Report

> Living chronological log documenting every milestone, design choice, bug caught, test result, and speed benchmark from project start. Keep updating this file whenever a milestone or optimization lands.

---

## Timeline Overview

| # | Date / Time (IST) | Commit | Phase | Summary |
|---|---|---|---|---|
| 1 | `2026-12-28 02:18` | — | Discovery | Read source docs (`Retrieving-the-Right-Fix.md`, `PRD-Right-Fix-Triage.md`, `Tech-Stack-Right-Fix-Triage.md`) |
| 2 | `2026-12-28 02:28` | — | Design | Created complete SDD covering 10 software design types; selected Iterative + Incremental + Eval-Gated SDLC (`M0 → M5`) |
| 3 | `2026-12-28 02:35` | `5ea64e1` | Repo Setup | Privacy-scanned docs, initialized public repo `aiwithrajan/right-fix-triage`, pushed `README.md`, `.gitignore`, and `docs/` |
| 4 | `2026-12-28 02:40` | `5f07b82` | **M0** | Built `@right-fix-triage/core` (Zod schemas, JSON Schema export, CORS/CSP hard guards, `R1`–`R6`, metrics, Vitest snapshots — **28/28 tests**) |
| 5 | `2026-12-28 02:43` | `d3cd7e8` | **M1** | Built `@right-fix-triage/collector-playwright` (CDP collector, redaction, CSP parser, preflight probe, browser auto-resolver, 10-site smoke check — **43/43 tests**) |
| 6 | `2026-12-28 02:46` | `b83b140` | **M2** | Added `PlaywrightVerifier`, replay safety checks, `SETTLED → ABSTAIN` demotion, `runTriageOnce`, CLI demo (**48/48 tests**) |
| 7 | `2026-12-28 02:54` | `4a511b4` | **M3** | Built `@right-fix-triage/daemon` (`127.0.0.1` API + atomic JSON store) & `@right-fix-triage/ui` (React + Vite single-page workspace); live browser-verified (**50/50 tests**) |
| 8 | `2026-12-28 02:58` | `9806171` | **M4** | Built `@right-fix-triage/eval` (48 stratified fixtures, validity metadata, `NEGATIVE` quiet-window slice, `pass^5`, risk–coverage curve, falsification check — **52/52 tests**) |
| 9 | `2026-12-28 03:01` | `c16a943` | **M5** | Built `@right-fix-triage/hypothesis` (weighted `h_t` state, strict 4-tool surface, opaque `sessionHandle`, version-pinned docs `<=1,050` tokens, OpenAI-compatible router, 3 hard gates on `CONFIRM`), wired optionally into daemon & UI (**61/61 tests**) |
| 10 | `2026-12-28 03:11` | `b67bc1b` | **M5.1 Speed + Rules** | Expanded deterministic gate to **`R1`–`R9`**, added P1 evidence pre-seeding, `max_tokens: 300`, `maxTurns: 3`, `timeoutMs: 8000`, `HypothesisCache`, 57 eval scenarios, and live Ollama benchmark (**63/63 tests**) |
| 11 | `2026-12-28 03:25` | `86f2eab` | **M6 Spec Conformance** | Made repo **Open Agentic Web MVP Profile 0.3 compliant** (Stage 1 Pass/Fail): `LICENSE` (MIT), `/agent-manifest.json`, `/right_fix_triage.network.json` (4-agent Neuro SAN graph), `/links.json`, `/runtime/runtime.js`, `/site-actions.js`, CORS-safe public GET serving, **Agentic Web Chat** + **BYOK Settings** tabs, consent-gated peer loader, and live browser verification (**65/65 tests**) |
| 12 | `2026-12-28 03:30` | `c6000b0` | **Phase 2 / M7 (MV3 Extension)** | Synced SDLC roadmap (`M0–M8`) across `PRD`, `SOFTWARE-DESIGN.md`, and `README.md`; built unpacked **Chrome MV3 extension** (`@right-fix-triage/collector-extension`) using `chrome.debugger` CDP and reusing `@right-fix-triage/core` directly (`background.js` 24.11 kB gz, `popup.js` 1.64 kB gz, **69/69 tests**) |
| 13 | `2026-12-28 03:33` | `09c40bb` | **MV3 Live Chrome Test** | Tested unpacked extension in Google Chrome for Testing (`chrome.debugger` 1.3): `SW_ERRORS: []`, secret redaction confirmed, `R1`/`R6`/`R8` + `REVERIFY_ACTIVE_TAB` (`ABSTAIN → SETTLED`), popup screenshot verified |
| 14 | `2026-12-28 03:41` | *(this commit)* | **M7.1 QA Polish (All 4 Gaps Closed)** | Added two-snapshot staleness diff test (`staleness.test.ts`), displayed `overrideRate %` in UI header pill, added 15 real captured fixtures (`live-captures.json` — 10 live public sites + 5 Chromium faults, privacy-scanned clean), added distinct cross-origin peer test, and verified live interop with Cognizant's official 13-agent `marrow_point_harbor_tours` network (**71/71 tests**) |

---

## Detailed Step-by-Step Log

### 1. Discovery & Grounding
- Read all three reference documents:
  - `docs/Retrieving-the-Right-Fix.md` (research report: retrieval vs. attribution vs. verification, freshness cliff, unsafe CORS fixes, evaluation gap, hard refusals).
  - `docs/PRD-Right-Fix-Triage.md` (Draft v0.1: `R1`–`R6`, `FR-1`–`FR-7`, non-goals, falsification condition, `M0`–`M5`).
  - `docs/Tech-Stack-Right-Fix-Triage.md` (TypeScript, Zod, Playwright/CDP first, Chrome MV3 extension Phase 2, no vector DB, no LangChain, no blog corpus).

### 2. Software Design & SDLC
- Authored `docs/SOFTWARE-DESIGN.md` covering all 10 standard software design views (HLD, LLD, Data/ER, API/Contracts, State/Sequence, Algorithms `R1`–`R6` + P1, Security/Safety, UI/UX, Test/Eval, Deployment/Observability).
- Identified core vs. deferred designs: **5 designs** needed for M0–M2 demo, **9** for full local v1, **10th** (cloud/MV3 packaging) deferred to Phase 2.
- Chose **Iterative & Incremental SDLC (Agile) with TDD / Evaluation-Gated Milestones** (`M0 → M5`).

### 3. GitHub Public Repository (`5ea64e1`)
- Privacy scan verified zero secrets, tokens, emails, or local home paths.
- Created public repo: `https://github.com/aiwithrajan/right-fix-triage` on branch `main`.
- Initial commit contained `README.md`, `.gitignore`, and all 4 markdown docs inside `docs/`.

### 4. M0 — `@right-fix-triage/core` (`5f07b82`)
- **Built:** Zod schemas (`Facts`, `Receipt`, strict 3-way `Verdict` with `superRefine` blocking `SETTLED` without `replayed: true && passed: true && safetyCheckPassed !== false`), JSON Schema exporter, `cors-guard.ts` (`WILDCARD_WITH_CREDS`, `UNCHECKED_REFLECTION`, `MISSING_VARY_ORIGIN`, `NULL_ORIGIN`), `csp-guard.ts` (`UNSAFE_CSP_DIRECTIVE`), rules `R1`–`R6`, quiet-window guard, stratified metrics helpers.
- **Environment note:** Local Node is `v20.18.0` (doc listed `22+`); set `engines.node >= 20.18.0` and avoided Node 22-only APIs.
- **Fix during M0:** Added `"DOM"` to `tsconfig.base.json` `lib` so standard `URL` and `performance` types resolve cleanly in both Node and browser consumers.
- **Verified:** `typecheck` OK, `build` OK, **28/28 tests + 6/6 snapshots passed**.

### 5. M1 — `@right-fix-triage/collector-playwright` (`d3cd7e8`)
- **Built:** `PlaywrightFactsCollector` (implements `FactsCollector`), `browser-resolver.ts` (reuses cached Playwright Chromium binary — zero extra download), `redact.ts` (strips secret headers/query params), `csp-parser.ts`, `OPTIONS` preflight probe, redirect-hop `acaoPresent` tracking, `smoke.ts`.
- **2 real bugs caught & fixed by Chromium integration tests:**
  1. **Rule shadowing:** `R1` fired before `R3` when an `OPTIONS` preflight failed on an endpoint also missing `ACAO`. Moved `r3Preflight` ahead of `r1CorsMissing` in `registry.ts`.
  2. **Modern Chromium CSP phrasing:** Newer Chromium logs `Loading the script '...' violates ... The action has been blocked.` rather than `Refused to load ... because it violates ...`. Added both formats and fallback directive note (`script-src-elem`).
- **Verified:** **43/43 tests passed**. Live smoke check across **10 public sites**: **10/10 HTTP 200, 0 false positives, 0 LLM calls, gate latency 0.51–4.93 ms**.

### 6. M2 — Replay Verifier & Demotion (`b83b140`)
- **Built:** `PlaywrightVerifier` (uses `fetch` for HTTP rules, real Chromium for console-based rules), safety check on the **actual replayed response**, `runTriageOnce`, CLI demo (`demo.ts`).
- **Demo results:**
  - `R1 broken (missing ACAO)` → `MATCHED`, `replayed: true`, `safetyPassed: true`, **`ABSTAIN` (demoted)**, `modelInvoked: false`
  - `R1 unsafe fix ('*' + creds)` → `MATCHED`, `replayed: true`, **`safetyPassed: false`**, **`ABSTAIN` (blocked)**, `modelInvoked: false`
  - `R1 safe fix (allowlist + Vary)` → `MATCHED`, `replayed: true`, `safetyPassed: true`, **`SETTLED`**, `modelInvoked: false`
  - `R4 fixed (real JS MIME)` → `MATCHED`, `replayed: true`, `safetyPassed: true`, **`SETTLED`**, `modelInvoked: false`
- **Verified:** **48/48 tests passed**.

### 7. M3 — Local Daemon & React/Vite UI (`4a511b4`)
- Synced `docs/SOFTWARE-DESIGN.md` with `R3 → R1` rule order and `Node >= 20.18.0`.
- **Built:**
  - `@right-fix-triage/daemon`: `127.0.0.1` HTTP server, `JsonRunStore` (atomic temp-file + rename persistence), REST endpoints (`/api/health`, `/api/triage`, `/api/runs/:id/reverify`, `/api/runs/:id/override`, `/api/sessions/:id/metrics`, `/api/sessions/:id/runs`), static UI hosting.
  - `@right-fix-triage/ui`: single-page verdict workspace (`SETTLED` / `HYPOTHESIS` / `ABSTAIN`, `Missing observation`, `Deterministic — 0 LLM calls`, receipt card, **Re-verify Now**, override form, eval fixture export, session history).
- **Verified:** **50/50 tests passed**, Vite production build (`49.71 kB` gzipped JS). **Live browser verified** at `http://127.0.0.1:4321` against `https://example.com` (`ABSTAIN`, `4.90 ms`, zero console/layout errors).

### 8. M4 — Evaluation Harness (`9806171`)
- **Built:** `@right-fix-triage/eval` with 48 stratified fixtures (`R1`–`R6`, 10 `NEGATIVE` quiet windows, 6 `UNKNOWN`), validity metadata, real `cors-guard.ts` check on replay fixtures, `pass^5`, staleness slice, risk–coverage curve, falsification check.
- **Baseline results (48 scenarios):** `pass^5: 100.0%`, median latency `0.12 ms`, actionable gate hit rate `50.0%` (`33.3%` overall), quiet-window FP rate **`0.0%`**, older-but-valid slice `100.0%`, falsification check **`PASS`**.
- **Verified:** **52/52 tests passed**.

### 9. M5 — Optional P1 Hypothesis Loop (`c16a943`)
- **Built:** `@right-fix-triage/hypothesis` with weighted `h_t` clusters, strict 4-tool allowlist (`inspect_console`, `inspect_network`, `inspect_redirects`, `assert_header`), explicit opaque `sessionHandle`, version-pinned docs snapshot (no blogs, `superseded` excluded, `<= 1,050` tokens/lookup), `OpenAICompatibleRouter`, and 3 hard gates on `CONFIRM` (evidence closure, pinned doc citation, CORS safety block).
- Wired optionally into daemon & UI (`enableP1: true` runs **only** on `NO_MATCH`, never on rule hits or quiet windows). Fixed root `npm run build` to run in topological order across all 6 workspaces.
- **Verified:** **61/61 tests passed**.

### 10. M5.1 — Extra Deterministic Rules (`R7`–`R9`) & P1 Speed Optimization
- **Why:** Reduce LLM calls and latency safely without sacrificing precision or safety.
- **New deterministic rules (`~0.17 ms` vs seconds on LLM):**
  - **`R7` — Mixed Content block:** HTTPS page loading insecure `http://` resource (refuses `localhost`/`127.0.0.1` dev targets).
  - **`R8` — Cookie `SameSite=None` without `Secure`:** parses **attributes only** (`name`, `sameSite`, `secure`, `httpOnly` — cookie values are discarded and stay `[REDACTED]`); refuses on plain `http://`.
  - **`R9` — Chrome Local Network Access (LNA) permission denial:** detects Chrome 142+ `unknown` / `local-network` / `loopback` address-space denials; refuses on non-HTTPS origin.
  - Updated `PlaywrightVerifier` to replay `R7` & `R9` in browser console and parse `Set-Cookie` attributes via `res.headers.getSetCookie()` for `R8`.
- **P1 speed optimizations:**
  - **`preseedEvidence: true` (default):** runs the 3 free deterministic observations (`inspect_console`, `inspect_network`, `inspect_redirects`) + initial pinned doc lookup **before Turn 1** — cuts 2–3 LLM calls down to **1 turn**.
  - **`maxTokens: 300`** & **`timeoutMs: 8000`** defaults in `OpenAICompatibleRouter` (compact JSON = lower generation latency).
  - **`maxTurns: 3`** default (down from `5`).
  - **`HypothesisCache`:** in-memory SHA-256 signature cache `(docsVersion, method, status, mime, redirectShape, normalizedErrors)` wired into daemon (TTL 10m, max 200 entries; **hard-blocked from ever caching `SETTLED`**).

#### Measured M5.1 Evaluation Report (57 Stratified Scenarios)
- **Scenarios:** `57` (`R1`–`R9`, 10 `NEGATIVE`, 6 `UNKNOWN`) | **`pass^5`:** `100.0%`
- **Gate Hit Rate:** `33.3%` overall | `46.3%` actionable (`R1`–`R9`)
- **Median Gate Latency:** **`0.17 ms`**
- **Quiet-Window FP Rate (`NEGATIVE`, N=10):** **`0.0%`**
- **Older-but-Valid Slice (N=51):** **`100.0%`**
- **Per-class accuracy & evidence closure:** **`100.0%`** across all 11 classes (`R7`/`R8`/`R9` abstention `66.7%` each, matching 2 refusal/demotion cases per 3 scenarios)
- **Falsification Check:** **`PASS`**

#### Measured P1 Speed Benchmark (`npm run bench -w @right-fix-triage/hypothesis`)

| Mode | LLM Calls | Cache Hit | Elapsed | Verdict | Doc Tokens |
|---|---:|---|---:|---|---:|
| Baseline (`preseedEvidence: false`, 400 ms/call) | 2 | `false` | `809.7 ms` | `HYPOTHESIS` | 215 |
| Optimized (`preseedEvidence: true`, `maxTurns: 3`) | **1** | `false` | **`404.9 ms` (`2.0×` faster)** | `HYPOTHESIS` | 335 |
| Optimized (repeat signature cached) | **0** | **`true`** | **`0.09 ms`** | `HYPOTHESIS` | 335 |
| Live local Ollama (`gemma:2b`, Intel i7-8850H CPU, `maxTokens: 300`) | 1 | `false` | `20008.9 ms` (timeout) | **`ABSTAIN`** (safe) | 335 |

**Key takeaway from live benchmark:** On this Intel Core i7-8850H (16 GB RAM, CPU-only), even `gemma:2b` exceeded a 20s timeout on structured JSON generation — and P1 failed safely to `ABSTAIN` with zero hallucinations or crashes. For hackathon deployment, host the **Node + Playwright app container separately** and point P1 at a **fast hosted open-weights API (Groq / OpenRouter)** via `OPENAI_BASE_URL`, `OPENAI_API_KEY`, and `OPENAI_MODEL`, keeping Stage 0 (`R1`–`R9`, `0.17 ms`) as the zero-LLM primary path.

---

### 12. Phase 2 / M7 — Chrome MV3 Extension (`@right-fix-triage/collector-extension`)
- Updated SDLC milestone tables across `docs/PRD-Right-Fix-Triage.md`, `docs/SOFTWARE-DESIGN.md`, and `README.md` to explicitly include `M6` (Open Agentic Web MVP Spec Conformance), `Phase 2 / M7` (Chrome MV3 extension), and `M8` (public HTTPS deploy + YouTube demo submission).
- **Built (`packages/collector-extension`):**
  - `public/manifest.json` (MV3, least-privilege permissions: `debugger`, `activeTab`, `storage`) + crisp generated `16`/`48`/`128` PNG icons
  - `src/cdp-adapter.ts` (pure, Node-testable CDP event buffer → redacted Zod-validated `Facts`: strips secret headers, query tokens, and cookie values while preserving cookie attributes for `R8`, redirect-hop `acaoPresent` for `R1`, and modern/legacy CSP violations for `R6`)
  - `src/background.ts` (service worker attaching `chrome.debugger` 1.3 only to the active tab, always detaching in `finally`, running `evaluateGate()` + `finalizeVerdict()` from `@right-fix-triage/core` directly, supporting `REVERIFY_ACTIVE_TAB` with live `validateCorsHeaders` safety check)
  - `public/popup.html` + `public/popup.css` + `src/popup.ts` (compact 390px popup with optional CORS/OAuth probe fields, verdict badge, `0 LLM calls` latency pill, `Missing observation`, safety violations, receipt, **Re-verify Tab**, **Copy Eval Fixture**, and redacted `Facts` JSON)
  - `test/cdp-adapter.test.ts` (4 tests covering `R1` redirect stripping, `R6` CSP, `R8` cookie redaction + attribute matching, `R9` LNA, and healthy quiet window)
- **Verified:** Built cleanly with Vite (`popup.js` `1.64 kB` gz, `background.js` `24.11 kB` gz) across all **7 workspaces**; **69/69 tests passed**.
- **Real Chrome MV3 verification (Google Chrome for Testing, `--headless=new --load-extension=packages/collector-extension/dist`):**
  - Service worker loaded cleanly (`SW_ERRORS: []`), least-privilege `activeTab` prevented reading URLs on inactive tabs.
  - `/healthy` → `ABSTAIN` (`modelInvoked: false`, `2.0 ms`, zero false positives even with a missing favicon console error).
  - `/csp-fail` → `ABSTAIN (R6)` proposing exact source `https://blocked-cdn.example.invalid` on `script-src-elem` (`0.7 ms`).
  - `/cookie-fail` (`Set-Cookie: sid=SECRET_VALUE_999; SameSite=None; HttpOnly` on HTTP) → `ABSTAIN (R8)` refusing `Secure` over plain HTTP, `cookieAttributes` captured cleanly, `leakedSecret: false` (`0.4 ms`).
  - `/cors-toggle` (broken → fixed) → `ABSTAIN (R1)` (`1.6 ms`) → `REVERIFY_ACTIVE_TAB` → **`SETTLED — R1`** (`receipt.passed: true`, `safetyCheckPassed: true`).
  - Popup UI visually verified via screenshot (`SETTLED — R1`, `0 LLM calls (1.60 ms)`, full receipt, `Copy Eval Fixture`, collapsible redacted `Facts`).
- **Load unpacked locally:** open `chrome://extensions` → Developer mode → **Load unpacked** → select `packages/collector-extension/dist`.

### 13. M7.1 — Final QA Polish (All 4 Gaps Closed)
1. **Two-snapshot staleness diff test (PRD §9.4):** added `packages/eval/test/staleness.test.ts` verifying Snapshot B drops an expired/superseded OAuth OOB doc (`validUntil` expired) that Snapshot A returned, without regressing older-but-still-valid `RFC 6749 §3.1.2.3` (2012).
2. **`overrideRate %` in UI header:** updated `packages/ui/src/App.tsx` pill to show `Overrides: N (X%)`.
3. **Cross-origin peer interoperability:**
   - Added a distinct second-origin daemon peer test in `packages/daemon/test/spec-conformance.test.ts` verifying consent + zero `Authorization` header leakage.
   - **Live external test:** `packages/ui/public/runtime/runtime.js` `loadPeerNetwork()` fetched, consented, validated, and loaded **Cognizant's official 13-agent `marrow_point_harbor_tours` network** directly from `raw.githubusercontent.com` (`ok: true`, `agentCount: 13`, `frontAgent: "harbor_tours_assistant"`).
4. **Real captured fixtures slice:** captured **10 live public sites + 5 real Chromium fault fixtures** via `PlaywrightFactsCollector` into `packages/eval/fixtures/live-captures.json` (privacy scan clean), evaluated by `packages/eval/test/live-captures.test.ts` (`0%` quiet-window FP, `100%` accuracy & evidence closure, `pass^3: 100%`).
- **Verified:** All **7 workspaces** built & typechecked cleanly; **71/71 tests passed**.

## Caveats & Known Limits
- `packages/daemon` uses `JsonRunStore` (atomic JSON, allowed by Tech-Stack) rather than `better-sqlite3`, and `packages/hypothesis` uses `PinnedSnapshotRetriever` (`<=1,050` tokens, allowed by Tech-Stack) rather than live Context7 MCP.
- Hackathon submission checklist (`M8`) remaining before **Jan 11, 2027 (9:30 PM IST)**: public HTTPS deployment (Docker container on Railway/Render/Fly.io or static host), screenshots, English description, and YouTube demo video (< 2 min, real voice).

### 11. M6 — Open Agentic Web MVP Spec Conformance (Stage 1 Pass/Fail)
- **Trigger:** Reviewed the official Cognizant Open Agentic Web Challenge Devpost rules (`cognizant-agenticweb.devpost.com`) and upstream spec (`worldwide_agentic_web_mvp_spec.md` + `examples/harbor_tours_agentified`).
- **Added:**
  - `LICENSE` (MIT License)
  - `packages/ui/public/agent-manifest.json` (`brand`, `networks[{ name, front_man, hocon }]`, `llm_router`, `peer_policy`, `deployment`, `actions`)
  - `packages/ui/public/right_fix_triage.network.json` (fully resolved, data-only Neuro SAN JSON graph: `triage_front` → `gate_specialist`, `safety_auditor`, `hypothesis_investigator`)
  - `packages/ui/public/links.json` (peer-network link map)
  - `packages/ui/public/runtime/runtime.js` (self-contained ES module: validates manifest + network before any model call, rejects bad `front_man`/duplicates/code keys, enforces execution bounds & consent-before-contact, scrubs BYOK keys from traces, never forwards keys to peer sites)
  - `packages/ui/public/site-actions.js` (5 typed local site actions running client-side with zero backend needed for safety audits & rule lookup)
  - Daemon public GET CORS (`Access-Control-Allow-Origin: *` **without** credentials, strictly scoped to the 5 public discovery artifacts per spec §3.4)
  - React UI upgraded to 3 tabs: **Live Triage (R1–R9)**, **Agentic Web Chat** (with Observable Execution Trace & consent-gated Peer Site Loader), and **BYOK Settings** (Mozilla Otari, Groq OSS, OpenRouter OSS, OpenAI, Local Ollama, Custom — `localStorage` only, deletable)
- **3 real bugs caught & fixed during live browser verification:**
  1. `new URL(entry.hocon, "/agent-manifest.json")` threw `Invalid base URL` in browser — fixed by resolving relative `manifestUrl` against `globalThis.location.href`.
  2. Active tab hover CSS specificity (`button:hover:not(:disabled)` overrode `.tab-btn.active`) — fixed with `button.tab-btn.active, button.tab-btn.active:hover:not(:disabled)`.
  3. Validation-failure status pill reused green `zero-llm` style — added red `.pill.error` state.
  4. Mobile/narrow wrap polish (`overflowWrap: "anywhere"` for long citation URLs and `whiteSpace: "normal"` on sample-query chips).
- **Verified:** **65/65 tests passed** (`core`: 28, `collector-playwright`: 21, `daemon` + `spec-conformance`: 5, `eval`: 2, `hypothesis`: 9). Live browser confirmed `Spec valid · 4 agents · front_man: triage_front`, `ABSTAIN (safety_auditor — BLOCKED [WILDCARD_WITH_CREDS])`, `0 LLM calls`, and full 5-step Observable Execution Trace with zero console errors.
