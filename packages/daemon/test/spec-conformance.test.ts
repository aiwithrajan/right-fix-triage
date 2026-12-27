import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDaemon, type DaemonHandle } from "../src/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uiPublicDir = path.resolve(__dirname, "../../ui/public");

describe("Open Agentic Web MVP Spec Conformance (Stage 1 Pass/Fail)", () => {
  let daemon: DaemonHandle;
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rft-spec-"));
    daemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      storePath: path.join(tmpDir, "runs.json"),
      staticDir: uiPublicDir
    });
  });

  afterAll(async () => {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves all public MVP artifacts with safe CORS '*' and NO credentials", async () => {
    const paths = [
      "/agent-manifest.json",
      "/right_fix_triage.network.json",
      "/links.json",
      "/runtime/runtime.js",
      "/site-actions.js"
    ];

    for (const p of paths) {
      const res = await fetch(`${daemon.url}${p}`);
      expect(res.status, p).toBe(200);
      expect(res.headers.get("access-control-allow-origin"), p).toBe("*");
      expect(res.headers.get("access-control-allow-credentials"), p).toBeNull();
    }
  });

  it("validates published 4-agent network and rejects malformed specs before any model call", async () => {
    const runtimeUrl = new URL(
      "../../ui/public/runtime/runtime.js",
      import.meta.url
    ).toString();
    const actionsUrl = new URL(
      "../../ui/public/site-actions.js",
      import.meta.url
    ).toString();
    const rt = (await import(runtimeUrl)) as {
      loadAndValidateNetwork: (u: string, n: string, o?: unknown) => Promise<{
        validation: { valid: boolean; frontAgent: string; agentCount: number };
      }>;
      validateManifestAndNetwork: (m: unknown, n: unknown, name: string) => {
        valid: boolean;
        errors: string[];
      };
      runAgentNetwork: (opts: unknown) => Promise<{
        ok: boolean;
        answer: string;
        modelInvoked: boolean;
        trace: Array<{ step: string }>;
        contactedOrigins: string[];
      }>;
      loadPeerNetwork: (opts: {
        peerNetworkUrl: string;
        fetchImpl: typeof fetch;
        onConsent: (origin: string, purpose: string) => Promise<boolean>;
      }) => Promise<{ ok: boolean; denied?: boolean; origin: string }>;
    };
    const sa = (await import(actionsUrl)) as {
      SITE_ACTIONS: Array<{ name: string; effect: string; handler: (a: unknown) => Promise<unknown> }>;
    };

    const loaded = await rt.loadAndValidateNetwork(
      `${daemon.url}/agent-manifest.json`,
      "right_fix_triage",
      { registeredActionNames: sa.SITE_ACTIONS.map((a) => a.name) }
    );
    expect(loaded.validation.valid).toBe(true);
    expect(loaded.validation.frontAgent).toBe("triage_front");
    expect(loaded.validation.agentCount).toBe(4);

    // Reject missing front_man
    const badFront = rt.validateManifestAndNetwork(
      { networks: [{ name: "x", front_man: "missing", hocon: "./x.json" }] },
      { tools: [{ name: "only_one" }] },
      "x"
    );
    expect(badFront.valid).toBe(false);

    // Reject duplicate agent names and inline executable code key
    const badDup = rt.validateManifestAndNetwork(
      { networks: [{ name: "x", front_man: "a", hocon: "./x.json" }] },
      { tools: [{ name: "a", code: "alert(1)" }, { name: "a" }] },
      "x"
    );
    expect(badDup.valid).toBe(false);
    expect(badDup.errors.length).toBeGreaterThanOrEqual(2);

    // Hard safety block runs in browser WITHOUT calling BYOK LLM
    let byokCalled = false;
    const unsafeRun = await rt.runAgentNetwork({
      manifestUrl: `${daemon.url}/agent-manifest.json`,
      networkName: "right_fix_triage",
      query: "Audit Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true",
      byokProfile: {
        baseUrl: "https://llm.example.invalid/v1",
        model: "test-model",
        apiKey: "super-secret-byok-key"
      },
      siteActions: sa.SITE_ACTIONS,
      fetchImpl: async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).includes("llm.example.invalid")) {
          byokCalled = true;
        }
        return fetch(url, init);
      }
    });
    expect(unsafeRun.ok).toBe(true);
    expect(unsafeRun.modelInvoked).toBe(false);
    expect(byokCalled).toBe(false);
    expect(unsafeRun.answer).toContain("WILDCARD_WITH_CREDS");
    expect(JSON.stringify(unsafeRun.trace)).not.toContain("super-secret-byok-key");

    // Peer consent denied blocks fetch completely
    let peerFetched = false;
    const denied = await rt.loadPeerNetwork({
      peerNetworkUrl: "https://peer.example.invalid/agents/demo",
      fetchImpl: async () => {
        peerFetched = true;
        return new Response("{}");
      },
      onConsent: async () => false
    });
    expect(denied.ok).toBe(false);
    expect(denied.denied).toBe(true);
    expect(peerFetched).toBe(false);

    // Peer consent approved fetches across a DISTINCT second origin WITHOUT Authorization header
    const peerDaemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      storePath: path.join(tmpDir, "peer-runs.json"),
      staticDir: uiPublicDir
    });
    try {
      let sawAuthHeader: string | null = null;
      let sawOrigin = "";
      const crossOriginRes = await rt.loadPeerNetwork({
        peerNetworkUrl: `${peerDaemon.url}/right_fix_triage`,
        fetchImpl: async (url, init) => {
          const hdrs = new Headers(init?.headers);
          sawAuthHeader = hdrs.get("authorization");
          sawOrigin = new URL(String(url)).origin;
          return fetch(url, init);
        },
        onConsent: async (origin) => origin === new URL(peerDaemon.url).origin
      });
      expect(crossOriginRes.ok).toBe(true);
      expect(sawOrigin).not.toBe(new URL(daemon.url).origin);
      expect(sawAuthHeader).toBeNull();
    } finally {
      await peerDaemon.close();
    }
  });
});
