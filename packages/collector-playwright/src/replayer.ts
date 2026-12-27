import {
  normalizeHeaders,
  validateCorsHeaders,
  type ConsoleError,
  type Facts,
  type Receipt,
  type VerificationPlan,
  type Verifier
} from "@right-fix-triage/core";
import { chromium, type Browser } from "playwright-core";
import { resolveBrowserLaunchHint } from "./browser-resolver.js";
import { parseCspConsoleMessage } from "./csp-parser.js";
import {
  parseCookieAttributes,
  redactHeaders,
  redactUrl,
  truncateSnippet
} from "./redact.js";

export interface PlaywrightVerifierOptions {
  executablePath?: string;
  headless?: boolean;
  defaultTimeoutMs?: number;
  allowlistOrigins?: readonly string[];
  credentialsEnabled?: boolean;
}

export interface ReplayContext {
  allowlistOrigins?: readonly string[];
  credentialsEnabled?: boolean;
  timeoutMs?: number;
}

function checkResponseSafety(
  plan: VerificationPlan,
  response: Facts["response"],
  ctx: ReplayContext
): { safe: boolean; reason?: string } {
  if (plan.rule !== "R1" && plan.rule !== "R3") {
    return { safe: true };
  }

  const acao = response.headers["access-control-allow-origin"];
  if (acao === undefined) {
    return { safe: true };
  }

  const reqOrigin = plan.request.headers["origin"];
  const allowlist =
    ctx.allowlistOrigins ?? (reqOrigin ? [reqOrigin] : undefined);
  const res = validateCorsHeaders(response.headers, {
    requestOrigin: reqOrigin,
    credentialsEnabled: ctx.credentialsEnabled,
    allowlistOrigins: allowlist
  });

  if (!res.safe) {
    return {
      safe: false,
      reason: res.violations.map((v) => `${v.code}: ${v.message}`).join("; ")
    };
  }
  return { safe: true };
}

export class PlaywrightVerifier implements Verifier {
  private browser: Browser | null = null;
  private readonly opts: PlaywrightVerifierOptions;

  constructor(opts: PlaywrightVerifierOptions = {}) {
    this.opts = opts;
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) {
      return this.browser;
    }
    const hint = resolveBrowserLaunchHint(this.opts.executablePath);
    this.browser = await chromium.launch({
      headless: this.opts.headless ?? true,
      ...hint
    });
    return this.browser;
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
    }
  }

  async replay(
    plan: VerificationPlan,
    overrideCtx: ReplayContext = {}
  ): Promise<Receipt> {
    const timeoutMs =
      overrideCtx.timeoutMs ?? this.opts.defaultTimeoutMs ?? 12000;
    const allowlistOrigins =
      overrideCtx.allowlistOrigins ?? this.opts.allowlistOrigins;
    const credentialsEnabled =
      overrideCtx.credentialsEnabled ?? this.opts.credentialsEnabled;
    const reqSummary = `${plan.request.method.toUpperCase()} ${redactUrl(plan.request.url)}${
      plan.request.headers["origin"]
        ? ` (Origin: ${plan.request.headers["origin"]})`
        : ""
    }`;
    const replayedAt = new Date().toISOString();

    try {
      let responseFacts: Facts["response"];
      let consoleErrors: ConsoleError[] = [];

      if (
        plan.rule === "R6" ||
        plan.rule === "R7" ||
        plan.rule === "R9"
      ) {
        // CSP, Mixed Content, and Chrome LNA verification require browser console evaluation
        const result = await this.replayWithBrowser(plan, timeoutMs);
        responseFacts = result.response;
        consoleErrors = result.consoleErrors;
      } else {
        responseFacts = await this.replayWithFetch(plan, timeoutMs);
      }

      const safety = checkResponseSafety(plan, responseFacts, {
        allowlistOrigins,
        credentialsEnabled
      });
      const assertion = plan.evaluate(responseFacts, consoleErrors);

      return {
        replayed: true,
        assertion: plan.assertionDescription,
        passed: assertion.passed && safety.safe,
        replayedAt,
        requestSummary: reqSummary,
        observedValue: assertion.observedValue,
        expectedCondition: assertion.expectedCondition,
        safetyCheckPassed: safety.safe,
        failureReason: !safety.safe
          ? `Safety check failed: ${safety.reason}`
          : !assertion.passed
            ? `Assertion failed: observed ${assertion.observedValue}`
            : undefined
      };
    } catch (err) {
      return {
        replayed: false,
        assertion: plan.assertionDescription,
        passed: false,
        replayedAt,
        requestSummary: reqSummary,
        safetyCheckPassed: true,
        failureReason:
          err instanceof Error ? err.message : "Replay request failed"
      };
    }
  }

  private async replayWithFetch(
    plan: VerificationPlan,
    timeoutMs: number
  ): Promise<Facts["response"]> {
    const res = await fetch(plan.request.url, {
      method: plan.request.method.toUpperCase(),
      headers: normalizeHeaders(plan.request.headers),
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs)
    });

    const rawHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      rawHeaders[key.toLowerCase()] = value;
    });
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    const cookieAttributes =
      setCookies.length > 0 ? parseCookieAttributes(setCookies) : undefined;
    const mime = (rawHeaders["content-type"] ?? "").trim().toLowerCase();

    let bodySnippet: string | undefined;
    if (res.status !== 204 && res.status !== 304) {
      try {
        const text = await res.text();
        bodySnippet = truncateSnippet(text, 2048);
      } catch {
        bodySnippet = undefined;
      }
    }

    return {
      status: res.status,
      mime,
      headers: redactHeaders(rawHeaders),
      bodySnippet,
      cookieAttributes
    };
  }

  private async replayWithBrowser(
    plan: VerificationPlan,
    timeoutMs: number
  ): Promise<{ response: Facts["response"]; consoleErrors: ConsoleError[] }> {
    const browser = await this.ensureBrowser();
    const context = await browser.newContext({ ignoreHTTPSErrors: false });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    const consoleErrors: ConsoleError[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        const text = msg.text();
        const cspViolation = parseCspConsoleMessage(text);
        if (msg.type() === "error" || cspViolation) {
          consoleErrors.push({ text, cspViolation });
        }
      }
    });

    try {
      const res = await page.goto(plan.request.url, {
        waitUntil: "networkidle",
        timeout: timeoutMs
      });
      if (!res) {
        throw new Error(`No response during CSP replay for ${plan.request.url}`);
      }
      const headers = redactHeaders(await res.allHeaders());
      return {
        response: {
          status: res.status(),
          mime: (headers["content-type"] ?? "").toLowerCase(),
          headers
        },
        consoleErrors
      };
    } finally {
      await context.close();
    }
  }
}
