import {
  evaluateGate,
  finalizeVerdict,
  validateCorsHeaders,
  type Facts,
  type Receipt,
  type RuleId,
  type Verdict
} from "@right-fix-triage/core";
import {
  buildFactsFromCdpBuffer,
  normalizeCdpHeaders,
  parseCspViolationText,
  type CdpCaptureBuffer
} from "./cdp-adapter.js";

interface ProbeInput {
  origin?: string;
  allowlistOrigins?: string[];
  oauthRegisteredUris?: string[];
}

interface StoredSessionState {
  facts: Facts;
  verdict: Verdict;
  receipt?: Receipt;
  matchedRule?: RuleId;
  evidence: string[];
  citations: string[];
  gateLatencyMs: number;
  probe: ProbeInput;
}

const SESSION_KEY = "rft_last_triage";
const CAPTURE_WAIT_MS = 4500;

function sendDebuggerCommand<T = unknown>(
  target: chrome.debugger.Debuggee,
  method: string,
  params?: object
): Promise<T> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(result as T);
      }
    });
  });
}

function attachDebugger(target: chrome.debugger.Debuggee): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach(target, "1.3", () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve();
      }
    });
  });
}

function detachDebugger(target: chrome.debugger.Debuggee): Promise<void> {
  return new Promise((resolve) => {
    chrome.debugger.detach(target, () => resolve());
  });
}

async function captureActiveTabFacts(
  tabId: number,
  initialUrl: string,
  probe: ProbeInput
): Promise<Facts> {
  const target: chrome.debugger.Debuggee = { tabId };
  const buffer: CdpCaptureBuffer = {
    initialUrl,
    rawSetCookies: [],
    redirects: [],
    consoleErrors: [],
    originOverride: probe.origin,
    allowlistOrigins: probe.allowlistOrigins,
    oauthRegisteredUris: probe.oauthRegisteredUris
  };

  let mainRequestId: string | undefined;
  let resolveLoad: (() => void) | undefined;
  const loadDone = new Promise<void>((resolve) => {
    resolveLoad = resolve;
  });

  const onEvent = (
    source: chrome.debugger.Debuggee,
    method: string,
    params?: object
  ) => {
    if (source.tabId !== tabId || !params) return;
    const p = params as Record<string, unknown>;

    if (method === "Network.requestWillBeSent") {
      const req = p["request"] as Record<string, unknown> | undefined;
      const type = String(p["type"] ?? "");
      const reqId = String(p["requestId"] ?? "");
      const redirectResp = p["redirectResponse"] as Record<string, unknown> | undefined;

      if (type === "Document") {
        if (!mainRequestId) mainRequestId = reqId;
        if (redirectResp && reqId === mainRequestId) {
          const hopHeaders = normalizeCdpHeaders(
            redirectResp["headers"] as Record<string, unknown> | undefined
          );
          buffer.redirects.push({
            from: String(redirectResp["url"] ?? initialUrl),
            to: String(req?.["url"] ?? initialUrl),
            status: Number(redirectResp["status"] ?? 302),
            acaoPresent: hopHeaders["access-control-allow-origin"] !== undefined
          });
        }
        if (reqId === mainRequestId && req) {
          buffer.mainRequestMethod = String(req["method"] ?? "GET");
          buffer.mainRequestHeaders = normalizeCdpHeaders(
            req["headers"] as Record<string, unknown> | undefined
          );
        }
      }
    } else if (method === "Network.responseReceived") {
      const type = String(p["type"] ?? "");
      const reqId = String(p["requestId"] ?? "");
      const resp = p["response"] as Record<string, unknown> | undefined;
      if (type === "Document" && resp && (!mainRequestId || reqId === mainRequestId)) {
        mainRequestId = reqId;
        buffer.mainResponseUrl = String(resp["url"] ?? initialUrl);
        buffer.mainResponseStatus = Number(resp["status"] ?? 200);
        buffer.mainResponseHeaders = normalizeCdpHeaders(
          resp["headers"] as Record<string, unknown> | undefined
        );
      }
    } else if (method === "Network.responseReceivedExtraInfo") {
      const reqId = String(p["requestId"] ?? "");
      if (mainRequestId && reqId === mainRequestId) {
        const extra = normalizeCdpHeaders(
          p["headers"] as Record<string, unknown> | undefined
        );
        if (extra["set-cookie"]) {
          buffer.rawSetCookies.push(
            ...extra["set-cookie"].split(/\n+/).filter(Boolean)
          );
        }
      }
    } else if (method === "Log.entryAdded") {
      const entry = p["entry"] as Record<string, unknown> | undefined;
      if (entry && String(entry["level"] ?? "").toLowerCase() === "error") {
        const text = String(entry["text"] ?? "");
        buffer.consoleErrors.push({
          text,
          source: entry["url"] ? String(entry["url"]) : undefined,
          cspViolation: parseCspViolationText(text)
        });
      }
    } else if (method === "Runtime.consoleAPICalled") {
      if (String(p["type"] ?? "").toLowerCase() === "error") {
        const args = Array.isArray(p["args"]) ? p["args"] : [];
        const text = args
          .map((a) => {
            const obj = a as Record<string, unknown>;
            return String(obj["value"] ?? obj["description"] ?? "");
          })
          .join(" ")
          .trim();
        if (text) {
          buffer.consoleErrors.push({
            text,
            cspViolation: parseCspViolationText(text)
          });
        }
      }
    } else if (method === "Page.loadEventFired") {
      resolveLoad?.();
    }
  };

  await attachDebugger(target);
  chrome.debugger.onEvent.addListener(onEvent);

  try {
    await sendDebuggerCommand(target, "Page.enable");
    await sendDebuggerCommand(target, "Network.enable");
    await sendDebuggerCommand(target, "Runtime.enable");
    await sendDebuggerCommand(target, "Log.enable");
    await sendDebuggerCommand(target, "Page.reload", { ignoreCache: true });

    await Promise.race([
      loadDone,
      new Promise<void>((r) => setTimeout(r, CAPTURE_WAIT_MS))
    ]);

    if (mainRequestId) {
      const mime = (buffer.mainResponseHeaders?.["content-type"] ?? "").toLowerCase();
      if (mime.includes("text/") || mime.includes("json") || mime === "") {
        try {
          const bodyRes = await sendDebuggerCommand<{
            body?: string;
            base64Encoded?: boolean;
          }>(target, "Network.getResponseBody", { requestId: mainRequestId });
          if (bodyRes.body && !bodyRes.base64Encoded) {
            buffer.mainResponseBodySnippet = bodyRes.body.slice(0, 2048);
          }
        } catch {
          // Body may be unavailable on redirects/cached responses
        }
      }
    }
  } finally {
    chrome.debugger.onEvent.removeListener(onEvent);
    await detachDebugger(target);
  }

  return buildFactsFromCdpBuffer(buffer);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void (async () => {
    try {
      const msg = message as {
        type: "CAPTURE_AND_TRIAGE" | "REVERIFY_ACTIVE_TAB" | "GET_LAST";
        tabId?: number;
        url?: string;
        probe?: ProbeInput;
      };

      if (msg.type === "GET_LAST") {
        const stored = await chrome.storage.session.get(SESSION_KEY);
        sendResponse({ ok: true, state: stored[SESSION_KEY] ?? null });
        return;
      }

      if (!msg.tabId || !msg.url) {
        sendResponse({ ok: false, error: "Active tab ID and URL are required." });
        return;
      }

      if (!msg.url.startsWith("http://") && !msg.url.startsWith("https://")) {
        sendResponse({
          ok: false,
          error: "Only http:// and https:// tabs can be inspected via CDP."
        });
        return;
      }

      if (msg.type === "CAPTURE_AND_TRIAGE") {
        const probe = msg.probe ?? {};
        const facts = await captureActiveTabFacts(msg.tabId, msg.url, probe);
        const evaluation = evaluateGate(facts);
        const verdict = finalizeVerdict(evaluation);
        const state: StoredSessionState = {
          facts,
          verdict,
          matchedRule:
            evaluation.outcome === "MATCHED"
              ? evaluation.rule
              : verdict.kind === "ABSTAIN"
                ? verdict.candidateRule
                : undefined,
          evidence:
            evaluation.outcome === "MATCHED" || evaluation.outcome === "ABSTAIN"
              ? evaluation.evidence
              : [],
          citations:
            evaluation.outcome === "MATCHED" || evaluation.outcome === "ABSTAIN"
              ? evaluation.citations
              : [],
          gateLatencyMs: Number(evaluation.gateLatencyMs.toFixed(2)),
          probe
        };
        await chrome.storage.session.set({ [SESSION_KEY]: state });
        sendResponse({ ok: true, state });
        return;
      }

      if (msg.type === "REVERIFY_ACTIVE_TAB") {
        const stored = await chrome.storage.session.get(SESSION_KEY);
        const prev = stored[SESSION_KEY] as StoredSessionState | undefined;
        if (!prev) {
          sendResponse({ ok: false, error: "Run Inspect Active Tab first." });
          return;
        }

        const evaluation = evaluateGate(prev.facts);
        if (evaluation.outcome !== "MATCHED") {
          const verdict = finalizeVerdict(evaluation);
          const next: StoredSessionState = { ...prev, verdict };
          await chrome.storage.session.set({ [SESSION_KEY]: next });
          sendResponse({ ok: true, state: next });
          return;
        }

        const freshFacts = await captureActiveTabFacts(
          msg.tabId,
          msg.url,
          prev.probe
        );

        let safetySafe = true;
        let safetyReason: string | undefined;
        if (
          (evaluation.rule === "R1" || evaluation.rule === "R3") &&
          freshFacts.response.headers["access-control-allow-origin"] !== undefined
        ) {
          const guard = validateCorsHeaders(freshFacts.response.headers, {
            requestOrigin: evaluation.verificationPlan.request.headers["origin"],
            credentialsEnabled: prev.facts.request.credentialsMode === "include",
            allowlistOrigins: prev.facts.allowlistOrigins
          });
          safetySafe = guard.safe;
          if (!guard.safe) {
            safetyReason = guard.violations.map((v) => v.code).join(", ");
          }
        }

        const check = evaluation.verificationPlan.evaluate(
          freshFacts.response,
          freshFacts.consoleErrors
        );
        const receipt: Receipt = {
          replayed: true,
          assertion: evaluation.verificationPlan.assertionDescription,
          passed: check.passed && safetySafe,
          replayedAt: new Date().toISOString(),
          requestSummary: `${freshFacts.request.method} ${freshFacts.url}`,
          observedValue: check.observedValue,
          expectedCondition: check.expectedCondition,
          safetyCheckPassed: safetySafe,
          failureReason: !safetySafe
            ? `Safety blocked: ${safetyReason}`
            : !check.passed
              ? check.observedValue
              : undefined
        };
        const verdict = finalizeVerdict(evaluation, receipt);
        const next: StoredSessionState = {
          ...prev,
          facts: freshFacts,
          verdict,
          receipt
        };
        await chrome.storage.session.set({ [SESSION_KEY]: next });
        sendResponse({ ok: true, state: next });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Extension CDP error"
      });
    }
  })();

  return true;
});
