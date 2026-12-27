import type { Facts, Receipt, RuleId, SafetyViolation, Verdict } from "@right-fix-triage/core";

interface StoredSessionState {
  facts: Facts;
  verdict: Verdict;
  receipt?: Receipt;
  matchedRule?: RuleId;
  evidence: string[];
  citations: string[];
  gateLatencyMs: number;
}

const activeTabEl = document.getElementById("active-tab")!;
const originInput = document.getElementById("origin-input") as HTMLInputElement;
const allowlistInput = document.getElementById("allowlist-input") as HTMLInputElement;
const oauthInput = document.getElementById("oauth-input") as HTMLInputElement;
const inspectBtn = document.getElementById("inspect-btn") as HTMLButtonElement;
const reverifyBtn = document.getElementById("reverify-btn") as HTMLButtonElement;
const copyFixtureBtn = document.getElementById("copy-fixture-btn") as HTMLButtonElement;
const errorBox = document.getElementById("error-box")!;
const verdictCard = document.getElementById("verdict-card")!;
const verdictBadge = document.getElementById("verdict-badge")!;
const llmPill = document.getElementById("llm-pill")!;
const verdictText = document.getElementById("verdict-text")!;
const missingBox = document.getElementById("missing-box")!;
const safetyBox = document.getElementById("safety-box")!;
const receiptBox = document.getElementById("receipt-box")!;
const factsJson = document.getElementById("facts-json")!;

let currentTab: chrome.tabs.Tab | undefined;
let lastState: StoredSessionState | null = null;

function splitComma(val: string): string[] | undefined {
  const arr = val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return arr.length > 0 ? arr : undefined;
}

function showError(msg: string | null): void {
  if (!msg) {
    errorBox.classList.add("hidden");
    errorBox.textContent = "";
    return;
  }
  errorBox.textContent = msg;
  errorBox.classList.remove("hidden");
}

function renderState(state: StoredSessionState | null): void {
  lastState = state;
  if (!state) {
    verdictCard.classList.add("hidden");
    reverifyBtn.disabled = true;
    return;
  }

  verdictCard.classList.remove("hidden");
  const { verdict } = state;
  verdictBadge.className = `badge ${verdict.kind}`;
  verdictBadge.textContent =
    verdict.kind === "SETTLED"
      ? `SETTLED — ${verdict.rule}`
      : verdict.kind === "ABSTAIN" && verdict.candidateRule
        ? `ABSTAIN (${verdict.candidateRule})`
        : verdict.kind;

  llmPill.textContent = verdict.modelInvoked
    ? "Model invoked"
    : `0 LLM calls (${state.gateLatencyMs.toFixed(2)} ms)`;

  if (verdict.kind === "SETTLED") {
    verdictText.textContent = `Verified fix: ${verdict.fix}`;
    missingBox.classList.add("hidden");
    safetyBox.classList.add("hidden");
  } else if (verdict.kind === "HYPOTHESIS") {
    verdictText.textContent = `Hypothesis: ${verdict.cause}`;
    missingBox.classList.add("hidden");
    safetyBox.classList.add("hidden");
  } else {
    verdictText.textContent = verdict.proposedFix
      ? `${verdict.reason} Proposed fix (unverified): ${verdict.proposedFix}`
      : verdict.reason;
    missingBox.textContent = `Missing observation: ${verdict.missingObservation}`;
    missingBox.classList.remove("hidden");

    const violations: SafetyViolation[] = verdict.safetyViolations ?? [];
    if (violations.length > 0) {
      safetyBox.textContent = violations
        .map((v) => `BLOCKED [${v.code}]: ${v.message}`)
        .join("\n");
      safetyBox.classList.remove("hidden");
    } else {
      safetyBox.classList.add("hidden");
    }
  }

  if (state.receipt) {
    receiptBox.textContent =
      `Replayed: ${state.receipt.replayed ? "YES" : "NO"} | ` +
      `Result: ${state.receipt.passed ? "PASS" : "FAIL"} | ` +
      `Safety: ${state.receipt.safetyCheckPassed === false ? "BLOCKED" : "PASS"}\n` +
      `Assertion: ${state.receipt.assertion}` +
      (state.receipt.observedValue ? `\nObserved: ${state.receipt.observedValue}` : "");
    receiptBox.classList.remove("hidden");
  } else {
    receiptBox.classList.add("hidden");
  }

  factsJson.textContent = JSON.stringify(state.facts, null, 2);
  reverifyBtn.disabled = !(
    state.receipt !== undefined ||
    verdict.kind === "SETTLED" ||
    (verdict.kind === "ABSTAIN" && Boolean(verdict.proposedFix))
  );
}

async function init(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  activeTabEl.textContent = `Active tab: ${tab?.url ?? "(unavailable)"}`;

  const res = (await chrome.runtime.sendMessage({ type: "GET_LAST" })) as {
    ok: boolean;
    state: StoredSessionState | null;
  };
  if (res?.ok) renderState(res.state);
}

inspectBtn.addEventListener("click", async () => {
  if (!currentTab?.id || !currentTab.url) return;
  showError(null);
  inspectBtn.disabled = true;
  inspectBtn.textContent = "Inspecting...";
  try {
    const res = (await chrome.runtime.sendMessage({
      type: "CAPTURE_AND_TRIAGE",
      tabId: currentTab.id,
      url: currentTab.url,
      probe: {
        origin: originInput.value.trim() || undefined,
        allowlistOrigins: splitComma(allowlistInput.value),
        oauthRegisteredUris: splitComma(oauthInput.value)
      }
    })) as { ok: boolean; state?: StoredSessionState; error?: string };

    if (!res.ok) showError(res.error ?? "Failed to inspect tab.");
    else renderState(res.state ?? null);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Extension error");
  } finally {
    inspectBtn.disabled = false;
    inspectBtn.textContent = "Inspect Active Tab";
  }
});

reverifyBtn.addEventListener("click", async () => {
  if (!currentTab?.id || !currentTab.url) return;
  showError(null);
  reverifyBtn.disabled = true;
  reverifyBtn.textContent = "Replaying...";
  try {
    const res = (await chrome.runtime.sendMessage({
      type: "REVERIFY_ACTIVE_TAB",
      tabId: currentTab.id,
      url: currentTab.url
    })) as { ok: boolean; state?: StoredSessionState; error?: string };

    if (!res.ok) showError(res.error ?? "Re-verify failed.");
    else renderState(res.state ?? null);
  } catch (err) {
    showError(err instanceof Error ? err.message : "Extension error");
  } finally {
    reverifyBtn.disabled = false;
    reverifyBtn.textContent = "Re-verify Tab";
  }
});

copyFixtureBtn.addEventListener("click", async () => {
  if (!lastState) return;
  const fixture = {
    id: `${(lastState.matchedRule ?? "unknown").toLowerCase()}-mv3`,
    description: `Captured from Chrome MV3 extension on ${lastState.facts.url}`,
    errorClass: lastState.matchedRule ?? "UNKNOWN",
    isNegativeWindow: false,
    facts: lastState.facts,
    expectedVerdictKind: lastState.verdict.kind,
    expectedRule: lastState.matchedRule,
    validity: {
      version: "0.1.0",
      validFrom: new Date().toISOString().slice(0, 10),
      stillValidWhenOld: true
    }
  };
  await navigator.clipboard.writeText(JSON.stringify(fixture, null, 2));
  copyFixtureBtn.textContent = "Copied!";
  setTimeout(() => {
    copyFixtureBtn.textContent = "Copy Eval Fixture";
  }, 1500);
});

void init();
