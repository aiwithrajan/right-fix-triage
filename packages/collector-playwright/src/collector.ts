import {
  FactsSchema,
  type CaptureOptions,
  type ConsoleError,
  type Facts,
  type FactsCollector,
  type PreflightFacts,
  type RedirectHop
} from "@right-fix-triage/core";
import { chromium, type Browser, type Request, type Response } from "playwright-core";
import { resolveBrowserLaunchHint } from "./browser-resolver.js";
import { parseCspConsoleMessage } from "./csp-parser.js";
import {
  parseCookieAttributes,
  redactHeaders,
  redactUrl,
  truncateSnippet
} from "./redact.js";

export interface PlaywrightCollectorOptions {
  executablePath?: string;
  headless?: boolean;
  defaultTimeoutMs?: number;
  maxBodySnippetBytes?: number;
}

export interface ExtendedCaptureOptions extends CaptureOptions {
  /** Optional cross-origin header to attach when probing an API URL directly. */
  origin?: string;
  /** Optional preflight probe parameters (for R3 checks). */
  preflightProbe?: {
    requestMethod: string;
    requestHeaders?: string[];
  };
}

function isTextLikeMime(mime: string): boolean {
  const lower = mime.toLowerCase();
  return (
    lower === "" ||
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("javascript") ||
    lower.includes("ecmascript") ||
    lower.includes("x-www-form-urlencoded")
  );
}

function extractSentRedirectUri(urls: string[]): string | undefined {
  for (const raw of urls) {
    try {
      const parsed = new URL(raw);
      const value = parsed.searchParams.get("redirect_uri");
      if (value) return value;
    } catch {
      // Ignore malformed URLs
    }
  }
  return undefined;
}

async function buildRedirectChain(
  finalRequest: Request
): Promise<RedirectHop[]> {
  const chain: Request[] = [];
  let cursor = finalRequest.redirectedFrom();
  while (cursor) {
    chain.unshift(cursor);
    cursor = cursor.redirectedFrom();
  }

  const hops: RedirectHop[] = [];
  for (const req of chain) {
    const res = await req.response();
    if (!res) continue;
    const headers = await res.allHeaders();
    const location = headers["location"] ?? finalRequest.url();
    const targetUrl = (() => {
      try {
        return new URL(location, req.url()).toString();
      } catch {
        return location;
      }
    })();

    hops.push({
      from: redactUrl(req.url()),
      to: redactUrl(targetUrl),
      status: res.status(),
      acaoPresent: headers["access-control-allow-origin"] !== undefined
    });
  }
  return hops;
}

export class PlaywrightFactsCollector implements FactsCollector {
  readonly mode = "playwright" as const;
  private browser: Browser | null = null;
  private readonly opts: PlaywrightCollectorOptions;

  constructor(opts: PlaywrightCollectorOptions = {}) {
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

  async collect(options: ExtendedCaptureOptions): Promise<Facts> {
    const timeoutMs = options.timeoutMs ?? this.opts.defaultTimeoutMs ?? 15000;
    const maxSnippet = this.opts.maxBodySnippetBytes ?? 2048;
    const browser = await this.ensureBrowser();

    const context = await browser.newContext({
      ignoreHTTPSErrors: false,
      extraHTTPHeaders: options.origin ? { origin: options.origin } : undefined
    });

    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    const consoleErrors: ConsoleError[] = [];
    const rawSeenUrls: string[] = [options.url];

    page.on("request", (req) => {
      rawSeenUrls.push(req.url());
    });

    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        const text = msg.text();
        const cspViolation = parseCspConsoleMessage(text);
        if (msg.type() === "error" || cspViolation) {
          const loc = msg.location();
          consoleErrors.push({
            text,
            source: loc.url ? `${redactUrl(loc.url)}:${loc.lineNumber}` : undefined,
            cspViolation
          });
        }
      }
    });

    page.on("pageerror", (err) => {
      consoleErrors.push({
        text: err.message
      });
    });

    try {
      const mainResponse: Response | null = await page.goto(options.url, {
        waitUntil: "networkidle",
        timeout: timeoutMs
      }).catch(async (navErr: unknown) => {
        // Fallback to domcontentloaded for streaming/long-polling live sites
        if (
          navErr instanceof Error &&
          navErr.message.toLowerCase().includes("timeout")
        ) {
          return page.goto(options.url, {
            waitUntil: "domcontentloaded",
            timeout: timeoutMs
          });
        }
        throw navErr;
      });

      if (!mainResponse) {
        throw new Error(`Navigation returned no response for ${options.url}`);
      }

      const finalRequest = mainResponse.request();
      const rawReqHeaders = await finalRequest.allHeaders();
      const rawResHeaders = await mainResponse.allHeaders();
      const resHeadersArray = await mainResponse.headersArray().catch(() => []);
      const setCookieHeaders = resHeadersArray
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => h.value);
      const cookieAttributes =
        setCookieHeaders.length > 0
          ? parseCookieAttributes(setCookieHeaders)
          : undefined;
      const mime = (rawResHeaders["content-type"] ?? "").trim().toLowerCase();
      const redirects = await buildRedirectChain(finalRequest);

      let bodySnippet: string | undefined;
      if (
        mainResponse.status() !== 204 &&
        mainResponse.status() !== 304 &&
        isTextLikeMime(mime)
      ) {
        try {
          const text = await mainResponse.text();
          bodySnippet = truncateSnippet(text, maxSnippet);
        } catch {
          bodySnippet = undefined;
        }
      }

      // Optional non-mutating OPTIONS preflight probe for R3
      let preflight: PreflightFacts | undefined;
      if (options.triggerAction === "preflight" || options.preflightProbe) {
        const probeMethod = (
          options.preflightProbe?.requestMethod ?? "POST"
        ).toUpperCase();
        const probeHeaders = (
          options.preflightProbe?.requestHeaders ?? []
        ).map((h) => h.trim().toLowerCase());
        const optHeaders: Record<string, string> = {
          "access-control-request-method": probeMethod
        };
        if (options.origin) {
          optHeaders["origin"] = options.origin;
        }
        if (probeHeaders.length > 0) {
          optHeaders["access-control-request-headers"] = probeHeaders.join(", ");
        }

        const optRes = await context.request.fetch(mainResponse.url(), {
          method: "OPTIONS",
          headers: optHeaders,
          timeout: timeoutMs,
          failOnStatusCode: false
        });
        const optResHeaders = optRes.headers();
        preflight = {
          status: optRes.status(),
          requestMethod: probeMethod,
          requestHeaders: probeHeaders,
          headers: redactHeaders(optResHeaders),
          servedFromCache:
            (optResHeaders["x-cache"] ?? "").toLowerCase().includes("hit") ||
            Number(optResHeaders["age"] ?? "0") > 0
        };
      }

      const detectedRedirectUri =
        options.oauthContext?.sentRedirectUri ??
        extractSentRedirectUri(rawSeenUrls);

      const oauthContext =
        options.oauthContext || detectedRedirectUri
          ? {
              sentRedirectUri: detectedRedirectUri,
              registeredRedirectUris:
                options.oauthContext?.registeredRedirectUris
            }
          : undefined;

      const facts: Facts = {
        url: redactUrl(mainResponse.url()),
        request: {
          method: finalRequest.method().toUpperCase(),
          headers: redactHeaders(rawReqHeaders),
          pageOrigin: options.origin
        },
        response: {
          status: mainResponse.status(),
          mime,
          headers: redactHeaders(rawResHeaders),
          bodySnippet,
          cookieAttributes
        },
        redirects,
        consoleErrors,
        preflight,
        oauthContext,
        allowlistOrigins: options.allowlistOrigins
      };

      return FactsSchema.parse(facts);
    } finally {
      await context.close();
    }
  }
}
