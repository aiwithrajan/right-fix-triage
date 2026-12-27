# PRD — Right Fix Triage

**A rule-gated triage that settles mechanically verifiable website faults, proves each fix by replaying the request, and refuses the rest with a named reason.**

| | |
|---|---|
| **Status** | Draft v0.1 |
| **Date** | 2026-12-27 |
| **Source of truth** | `Retrieving-the-Right-Fix.md` (deep research report) |
| **Owner** | TBD |

---

## 1. Problem

A developer's website fails with a configuration fault — a CORS header missing, a redirect URI that differs by a trailing slash, a 404 served the SPA shell, a 502 after deploy. They ask an AI assistant. It retrieves a real documentation page, quotes it faithfully, and still gives an answer that is wrong for *their* instance — or worse, right in a way that breaks something else.

Two measured facts make this a product gap rather than a capability gap:

- **Demand is concentrated where tools are absent.** 61% of developers use AI for debugging, only **20%** for deploying, operating or troubleshooting production systems. 66% say AI answers are "almost right, but not quite"; 46% distrust AI accuracy against 33% who trust it.
- **The failure is specific and reproducible.** Agents "fix" CORS by emitting `Access-Control-Allow-Origin: *` or reflecting any `Origin` — the console turns green and the security model is gone. OWASP calls unchecked origin reflection the most common CORS vulnerability.

Existing tools either stop at diagnosis (Sentry, Datadog) or patch code without owning the live environment (Copilot, Cursor). Neither offers a **bounded, verifiable verdict** on a live site.

## 2. Why now

- Retrieval over stable, versioned documentation is good enough: **71.1–72.2%** weighted answer coverage; **20/20** on ordinary documentation questions across every retrieval server tested; **~1,050 tokens** per lookup against 4,650–5,020 for web search at equal accuracy.
- Browser evidence is available as a first-party instrument: Chrome DevTools for agents exposes console, network, redirect chain and header assertions — the deterministic signals this product needs.
- End-to-end diagnosis from ambiguous symptoms is **not** solved (21.6% on CUJBench, oracle ceiling 52.5%; 25.3% Medium / 10.0% Hard on ORCA-bench). Any product that promises the general case will fail its own demo.

**The opening is the narrow class where the fix is one line and correctness is confirmed by replaying the request.**

## 3. Goals and non-goals

**Goals**

1. Settle the mechanically verifiable fault classes without a model call, and prove each settlement by replaying the request.
2. Where a model is needed, name a cause it can support with evidence it actually collected — and abstain when it cannot.
3. Make abstention a first-class, visible output, not a failure state.
4. Refuse unsafe fixes structurally: `*` with credentials, and unchecked origin reflection, are rejected in code.

**Non-goals**

- General "fix my website" diagnosis from ambiguous symptoms.
- Retrieving blog posts as a source of truth (no benchmark exists; the only proxy shows the widest variance).
- Reproducing environment-dependent failures in a changing environment (no benchmark covers it; all 2026 benchmarks freeze the environment).
- Background/durable monitoring, billing, or a hosted agent runtime.
- Any claim of accuracy based on vendor self-reported numbers.

## 4. Target user

**Primary:** a developer whose site is live and failing in production, who can paste a URL and has browser access to the failing page.

**Job to be done:** *"Tell me which single thing is wrong with my live site, fix it if the fix is safe and checkable, and tell me what you could not check."*

**Not the user:** someone asking for a tutorial, a code review, or a redesign.

## 5. Scope

### P0 — the gate and the verdict (MVP)

A single page where the user supplies a URL (or a failing request), and receives a verdict:

1. **Observed facts** — the raw signals collected (status, MIME, headers present/absent, redirect chain, console errors).
2. **Verdict** — one of: `SETTLED` (a gate rule matched, fix named, verification result attached), `HYPOTHESIS` (model-assisted, with the evidence it rests on), `ABSTAIN` (with the specific observation that was unavailable).
3. **Verification receipt** — the request re-issued, the assertion checked, pass/fail.

### P1 — the hypothesis loop

For faults the gate cannot settle: a weighted hypothesis set over candidate causes, a constrained tool surface (console / network / redirect chain / header assertion only), compulsory evidence collection, and a verification gate. Emits `HYPOTHESIS` with named evidence, or `ABSTAIN`.

### P2 — index and evaluation harness

Version-pinned documentation lookup; per-error-class evaluation reporting accuracy, abstention and evidence closure, with a negative-window slice and a pass^k reliability number.

**Out of scope for v1:** automatic code patching, PR creation, multi-site composition, blog retrieval, anything requiring credentials the user has not supplied.

## 6. The rule gate — the core of the product

Each rule is `observation → fact → fix → verification → refusal condition`. A rule fires only when the observation is unambiguous; otherwise it passes the case downstream.

| # | Class | Observation | Fix | Verification | Refuse when |
|---|---|---|---|---|---|
| R1 | CORS header missing | Cross-origin request answered without `Access-Control-Allow-Origin` | Add `Access-Control-Allow-Origin` with the exact requesting origin plus `Vary: Origin`; allowlist-checked; credentials off unless the origin is allowlisted | Replay request; assert header equals origin; assert no `*` with credentials | Origin is `null`, or the response is a redirect hop that strips headers |
| R2 | Redirect URI mismatch | `redirect_uri` sent by browser ≠ any registered URI byte-for-byte (scheme, case, trailing slash) | Register the exact string, or correct the client to send it | Replay authorization request; assert provider accepts | Provider's registered list is not visible to the tool → `ABSTAIN` |
| R3 | Preflight failure | `OPTIONS` response lacks the method or header the actual request uses | Add the method/header to the preflight response | Replay preflight; assert `Access-Control-Allow-Methods` / `-Headers` include them | Preflight is cached or intercepted by a proxy the tool cannot observe |
| R4 | 404 served the SPA shell | HTML returned for an asset/API path that should be JSON or a file | Correct the route, rewrite, or base path | Replay; assert status and content type | The path is generated at runtime and not enumerable |
| R5 | Missing env var after deploy | 502/500 with a stack naming a missing configuration key | Set the variable, redeploy | Replay; assert status returns to 2xx | The stack is not source-mapped, or the key is not named |
| R6 | CSP directive block | Console refusal naming a directive and a blocked resource | Add the specific source to that directive | Replay; assert no violation in console | The directive is `unsafe-inline`-dependent and the fix would weaken policy |

**Non-negotiable rules in code, not in the model's output:**
`Access-Control-Allow-Origin: *` combined with `Access-Control-Allow-Credentials: true` is rejected outright. Unchecked reflection of the `Origin` header is rejected outright. A fix that cannot be verified is never reported as `SETTLED`.

## 7. Functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| FR-1 | Accept a URL and collect facts without mutating the site | Facts include status, MIME, presence of ACAO, redirect chain, console errors |
| FR-2 | Evaluate gate rules deterministically before any model call | Gate decision is reproducible across runs; no model invocation recorded when a rule fires |
| FR-3 | Emit `SETTLED` only with a verification receipt | Receipt contains the replayed request, the assertion, and pass/fail |
| FR-4 | Emit `ABSTAIN` with the missing observation named | Every abstention names a specific unavailable signal |
| FR-5 | Reject unsafe fixes structurally | `*`+credentials and unchecked reflection never appear in any output |
| FR-6 | Report the gate hit rate for the session | Share of incidents settled before any model call is visible to the user |
| FR-7 | Record per-class outcome for evaluation | Each run logged as class, verdict, verification result |

## 8. Success metrics

**Per error class, on the evaluation harness:**

- **Accuracy** — correct verdict ÷ total.
- **Abstention rate** — reported separately from error, never merged.
- **Evidence-closure rate** — share of verdicts that name the discriminating evidence.
- **pass^k** — reliability across k repeated runs (a 90% per-attempt agent is ~43% at pass^8).

**In production:**

- **Rule-gate hit rate** — share of incidents settled before a model is invoked. *This is the headline number.*
- **Human override rate** — how often a user rejects a `SETTLED` verdict.
- **Gate latency** — time to verdict for gate-settled cases.

**Falsification condition (state it publicly):** if gate hit rate is low and per-class accuracy sits near the best-achieved rates in the literature (21.6% overall; 25.3% Medium, 10.0% Hard), the gate is not subtracting enough and the product is doing expensive guessing.

## 9. Evaluation plan

1. **Stratify by error class** — OAuth, CORS, CSP/header, deployment/runtime; report per-class accuracy.
2. **Include a negative-window slice** — sites where nothing is wrong. False positives on "nothing is wrong" reach 55% in the published literature; this slice is mandatory.
3. **Attach validity metadata to every gold answer** — version and date at which it is true, including cases where the older answer is still correct.
4. **Freeze the environment but vary the snapshot** — freezing buys reproducibility; varying versions turns staleness into a measured axis.
5. **Report risk–coverage curves**, not a single threshold.

## 10. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Gate misfires, emitting a wrong *fact* with more confidence than a model would | Gate rules tested against the negative-window slice; every `SETTLED` carries a verification receipt; a failed verification demotes the verdict to `ABSTAIN` |
| Fix breaks security while turning the console green | Hard blocks in code (FR-5); no model output can override |
| Abstention rate too high to be useful | Report abstention against the coverage it leaves; track coverage per class as a product metric, not just accuracy |
| Users read a `SETTLED` verdict as a guarantee | Verdict vocabulary is fixed and visible; receipt attached; no "fixed" language without a passing replay |
| Environment-dependent faults cannot be reproduced | Out of scope by design; the tool names the observation it could not obtain rather than guessing |
| Vendor numbers creep in as targets | All vendor figures labelled self-reported at point of use; no planning number derived from them |

## 11. Open questions

1. **Where does the tool observe from?** A browser extension sees the real console and network; a hosted service sees only what the site exposes. This decides whether R1–R6 are observable at all.
2. **Does the user apply the fix, or does the tool?** Applying means write access to a deployment; not applying means the verification receipt has to be produced by the user's own replay.
3. **What is the smallest defensible evaluation set?** Six rules × N scenarios + a negative-window slice. The number is the main cost driver of the project.
4. **Is the gate catalogue closed?** Every rule added raises coverage and raises the misfire risk; the product needs a stated rule for when a new rule earns its place.

## 12. Milestones

| Milestone | Deliverable | Done when |
|---|---|---|
| M0 | Rule catalogue + observation schema | Pure TS rules (`R1`–`R9` after M5.1) specified with fact, fix, verification, refusal condition; Vitest snapshots green |
| M1 | Facts collector + gate evaluator | Runs on 10 live sites; no model call when a rule fires |
| M2 | Verification receipt | Replay + assertion + pass/fail shown; failed replay demotes `SETTLED` → `ABSTAIN` |
| M3 | Verdict UI (`SETTLED` / `HYPOTHESIS` / `ABSTAIN`) | Abstention names the missing observation; local daemon + React UI live-verified |
| M4 | Evaluation harness | Per-class accuracy, abstention, evidence closure, negative-window slice, `pass^k`, falsification check |
| M5 | Hypothesis loop (P1) + speed tuning | Model-assisted verdicts cite collected evidence + pinned docs or abstain; pre-seed + `maxTokens` + cache |
| M6 | Open Agentic Web MVP Spec Conformance | MIT `LICENSE`, `/agent-manifest.json`, `.network.json`, `links.json`, browser `runtime.js`, local site actions, BYOK panel, consent-gated peer loader |
| Phase 2 (M7) | Chrome MV3 Extension (`chrome.debugger` / CDP) | Unpacked extension loads in Chrome, reuses `@right-fix-triage/core` directly, inspects active tab & re-verifies |
| M8 (Hackathon Submission) | Public HTTPS deploy + media | Live URL (Docker / static), screenshots, English description, <2 min YouTube demo video |

---

*Grounded in `Retrieving-the-Right-Fix.md`. Numbers cited are from that report; where a figure is vendor self-reported, it is labelled as such there and is not used as a target here.*
