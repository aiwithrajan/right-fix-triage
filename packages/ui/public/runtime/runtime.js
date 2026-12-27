/**
 * Right Fix Triage — Open Agentic Web Browser Runtime (MVP Profile 0.3)
 * Self-contained ES module that loads and validates agent-manifest.json +
 * resolved Neuro SAN .network.json definitions, executes front + internal
 * agents and typed local site actions directly in the browser, supports
 * visitor-supplied BYOK inference (never leaked to peer sites), and enforces
 * consent-before-contact + execution bounds.
 */

export const DEFAULT_LIMITS = {
  maxDepth: 3,
  maxAgentCalls: 6,
  maxToolCalls: 8,
  timeoutMs: 12000
};

const FORBIDDEN_CODE_KEYS = new Set(["code", "eval", "script", "handler", "python_code"]);

function sanitizeTraceText(text, secret) {
  let out = String(text ?? "");
  if (secret && secret.length >= 6) {
    out = out.split(secret).join("[REDACTED_KEY]");
  }
  return out;
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function derivePeerBaseAndName(peerNetworkUrl) {
  const parsed = new URL(peerNetworkUrl);
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    throw new Error("Peer network URL must end with the published network name.");
  }
  const networkName = decodeURIComponent(segments[segments.length - 1]);
  const basePath = segments.slice(0, -1).join("/");
  const siteBase = `${parsed.origin}/${basePath ? `${basePath}/` : ""}`;
  return {
    origin: parsed.origin,
    siteBase,
    manifestUrl: new URL("agent-manifest.json", siteBase).toString(),
    networkName
  };
}

export function validateManifestAndNetwork(
  manifest,
  network,
  requestedNetworkName,
  registeredActionNames = []
) {
  const errors = [];

  if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.networks)) {
    return { valid: false, errors: ["Manifest must contain a networks array."] };
  }

  const entry = manifest.networks.find((n) => n && n.name === requestedNetworkName);
  if (!entry) {
    return {
      valid: false,
      errors: [`No exact match for network '${requestedNetworkName}' in agent-manifest.json.`]
    };
  }
  if (!entry.front_man || typeof entry.front_man !== "string") {
    errors.push("Manifest network entry must specify a string front_man.");
  }
  if (!entry.hocon || typeof entry.hocon !== "string") {
    errors.push("Manifest network entry must specify a hocon/network JSON path or URL.");
  }

  if (!network || typeof network !== "object" || !Array.isArray(network.tools) || network.tools.length === 0) {
    return {
      valid: false,
      errors: [...errors, "Network definition must contain a non-empty tools array."]
    };
  }

  const agentNames = new Set();
  for (const agent of network.tools) {
    if (!agent || typeof agent.name !== "string" || !agent.name.trim()) {
      errors.push("Every agent definition must have a non-empty name.");
      continue;
    }
    if (agentNames.has(agent.name)) {
      errors.push(`Duplicate agent name '${agent.name}' in network definition.`);
    }
    agentNames.add(agent.name);

    for (const key of Object.keys(agent)) {
      if (FORBIDDEN_CODE_KEYS.has(key.toLowerCase())) {
        errors.push(`Disallowed executable field '${key}' on agent '${agent.name}'.`);
      }
    }
  }

  if (entry.front_man && !agentNames.has(entry.front_man)) {
    errors.push(`front_man '${entry.front_man}' does not exist in network.tools.`);
  }

  const actionSet = new Set([
    ...registeredActionNames,
    ...(Array.isArray(manifest.actions?.agentTools) ? manifest.actions.agentTools : [])
  ]);

  for (const agent of network.tools) {
    if (!Array.isArray(agent?.tools)) continue;
    for (const ref of agent.tools) {
      if (typeof ref === "string") {
        if (isHttpUrl(ref)) continue;
        if (!agentNames.has(ref) && !actionSet.has(ref)) {
          errors.push(`Agent '${agent.name}' references unknown tool/agent '${ref}'.`);
        }
      } else if (ref && typeof ref === "object" && typeof ref.url === "string") {
        if (!isHttpUrl(ref.url)) {
          errors.push(`Agent '${agent.name}' declares invalid MCP URL '${ref.url}'.`);
        }
      } else {
        errors.push(`Agent '${agent.name}' contains a malformed tool entry.`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    manifestEntry: entry,
    frontAgent: entry.front_man,
    agentCount: agentNames.size
  };
}

export async function loadAndValidateNetwork(
  manifestUrl,
  requestedNetworkName,
  options = {}
) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const resolvedManifestUrl =
    globalThis.location?.href
      ? new URL(manifestUrl, globalThis.location.href).toString()
      : manifestUrl;
  const manifestRes = await fetchImpl(resolvedManifestUrl, {
    method: "GET",
    credentials: "omit"
  });
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch manifest (${manifestRes.status}): ${resolvedManifestUrl}`);
  }
  const manifest = await manifestRes.json();
  const entry = Array.isArray(manifest?.networks)
    ? manifest.networks.find((n) => n && n.name === requestedNetworkName)
    : undefined;
  if (!entry || typeof entry.hocon !== "string") {
    throw new Error(`Network '${requestedNetworkName}' not found in manifest.`);
  }

  const networkUrl = new URL(entry.hocon, resolvedManifestUrl).toString();
  const networkRes = await fetchImpl(networkUrl, {
    method: "GET",
    credentials: "omit"
  });
  if (!networkRes.ok) {
    throw new Error(`Failed to fetch network definition (${networkRes.status}): ${networkUrl}`);
  }
  const network = await networkRes.json();

  const validation = validateManifestAndNetwork(
    manifest,
    network,
    requestedNetworkName,
    options.registeredActionNames ?? []
  );
  if (!validation.valid) {
    throw new Error(`Invalid agent network: ${validation.errors.join(" ")}`);
  }

  return { manifest, network, networkUrl, validation };
}

export async function loadPeerNetwork({
  peerNetworkUrl,
  fetchImpl = globalThis.fetch.bind(globalThis),
  onConsent
}) {
  const target = derivePeerBaseAndName(peerNetworkUrl);
  const approved = typeof onConsent === "function"
    ? await onConsent(
        target.origin,
        `Fetch public agent-manifest.json and load network '${target.networkName}' locally in your browser (your BYOK key is NOT sent to this site).`
      )
    : false;

  if (!approved) {
    return {
      ok: false,
      denied: true,
      origin: target.origin,
      reason: `User declined contact with peer origin '${target.origin}'.`
    };
  }

  // Strictly omit credentials and NEVER attach any Authorization/BYOK header to peer fetches
  const loaded = await loadAndValidateNetwork(target.manifestUrl, target.networkName, {
    fetchImpl
  });

  return {
    ok: true,
    denied: false,
    origin: target.origin,
    networkName: target.networkName,
    frontAgent: loaded.validation.frontAgent,
    agentCount: loaded.validation.agentCount,
    networkUrl: loaded.networkUrl,
    description: loaded.manifest?.networks?.find((n) => n.name === target.networkName)?.description ?? ""
  };
}

function selectDeterministicPlan(query) {
  const q = String(query ?? "");
  const lower = q.toLowerCase();

  // Check CSP safety query
  if (lower.includes("csp") || lower.includes("unsafe-inline") || lower.includes("unsafe-eval") || lower.includes("script-src")) {
    const dirMatch = /(default-src|script-src(?:-elem|-attr)?|style-src|connect-src|img-src|object-src|base-uri)/i.exec(q);
    const srcMatch = /('unsafe-inline'|'unsafe-eval'|unsafe-inline|unsafe-eval|\*|data:|blob:|https?:\/\/[^\s'"]+)/i.exec(q);
    return {
      delegateAgent: "safety_auditor",
      actionName: "check_csp_safety_local",
      args: {
        directive: dirMatch ? dirMatch[1].toLowerCase() : "script-src",
        source: srcMatch ? srcMatch[1] : "'unsafe-inline'"
      }
    };
  }

  // Check CORS safety audit query
  if (lower.includes("access-control-allow-origin") || (lower.includes("cors") && (lower.includes("*") || lower.includes("credential") || lower.includes("allowlist")))) {
    const acaoMatch = /access-control-allow-origin\s*[:=]\s*['"]?([^\s,'"]+)/i.exec(q);
    const hasWildcard = acaoMatch ? acaoMatch[1] === "*" : q.includes("*");
    const creds = /access-control-allow-credentials\s*[:=]\s*['"]?true/i.test(q) || lower.includes("credential");
    const allowlistMatch = /allowlist\s*[:=]?\s*(https?:\/\/[^\s,'"]+)/i.exec(q);
    const hasVary = lower.includes("vary: origin") || lower.includes("vary=origin");
    return {
      delegateAgent: "safety_auditor",
      actionName: "check_cors_safety_local",
      args: {
        acao: acaoMatch ? acaoMatch[1] : hasWildcard ? "*" : "",
        acac: creds ? "true" : "false",
        vary: hasVary ? "Origin" : "",
        allowlistOrigins: allowlistMatch ? [allowlistMatch[1]] : []
      }
    };
  }

  // Check explicit URL missing-ACAO evaluation
  const urls = q.match(/https?:\/\/[^\s,'"]+/gi) ?? [];
  if (urls.length >= 2 && (lower.includes("acao") || lower.includes("missing") || lower.includes("calling"))) {
    return {
      delegateAgent: "gate_specialist",
      actionName: "evaluate_rules_local",
      args: {
        origin: urls[0],
        url: urls[1],
        allowlistOrigins: []
      }
    };
  }

  // Default: list deterministic R1-R9 rules
  if (lower.includes("rule") || lower.includes("list") || lower.includes("r1") || lower.includes("r9") || lower.includes("what can")) {
    return {
      delegateAgent: "gate_specialist",
      actionName: "list_supported_rules",
      args: {}
    };
  }

  return {
    delegateAgent: "hypothesis_investigator",
    actionName: "list_supported_rules",
    args: {}
  };
}

function formatDeterministicAnswer(plan, result) {
  if (plan.actionName === "check_cors_safety_local") {
    if (result.safe) {
      return `PASS (safety_auditor): Proposed CORS headers passed hard safety checks.\nCitation: ${result.citation}`;
    }
    const items = result.violations.map((v) => `- BLOCKED [${v.code}]: ${v.message}`).join("\n");
    return `ABSTAIN (safety_auditor — unsafe fix rejected in code):\n${items}\nCitation: ${result.citation}`;
  }

  if (plan.actionName === "check_csp_safety_local") {
    if (result.safe) {
      return `PASS (safety_auditor): CSP source passed policy safety check.\nCitation: ${result.citation}`;
    }
    const items = result.violations.map((v) => `- BLOCKED [${v.code}]: ${v.message}`).join("\n");
    return `ABSTAIN (safety_auditor — unsafe CSP weakening rejected in code):\n${items}\nCitation: ${result.citation}`;
  }

  if (plan.actionName === "evaluate_rules_local") {
    if (result.verdict === "ABSTAIN") {
      return `ABSTAIN (gate_specialist — ${result.candidateRule ?? "gate"}): ${result.reason}\nMissing observation: ${result.missingObservation}`;
    }
    return `Proposed fix (unverified until replay receipt passes): ${result.proposedFix}\nMissing observation: ${result.missingObservation}`;
  }

  if (plan.actionName === "list_supported_rules" && Array.isArray(result.rules)) {
    const rows = result.rules.map((r) => `- ${r.id}: ${r.name} (refuses when: ${r.refuseWhen})`).join("\n");
    return `Deterministic Stage 0 Rules (0 LLM calls):\n${rows}`;
  }

  return JSON.stringify(result, null, 2);
}

export async function runAgentNetwork({
  manifestUrl = "/agent-manifest.json",
  networkName = "right_fix_triage",
  query,
  byokProfile,
  siteActions = [],
  limits = DEFAULT_LIMITS,
  fetchImpl = globalThis.fetch.bind(globalThis)
}) {
  const secret = byokProfile?.apiKey?.trim() ?? "";
  const trace = [];
  const contactedOrigins = [];
  let agentCalls = 0;
  let toolCalls = 0;

  const loaded = await loadAndValidateNetwork(manifestUrl, networkName, {
    fetchImpl,
    registeredActionNames: siteActions.map((a) => a.name)
  });

  trace.push({
    step: "manifest_validated",
    detail: `Validated '${networkName}' (${loaded.validation.agentCount} agents, front_man='${loaded.validation.frontAgent}')`
  });

  // 1. Front agent routes request (bounded execution)
  agentCalls += 1;
  trace.push({
    step: "agent_invoked",
    agent: loaded.validation.frontAgent,
    detail: `Routing request: ${sanitizeTraceText(query.slice(0, 120), secret)}`
  });

  const plan = selectDeterministicPlan(query);
  if (agentCalls >= limits.maxAgentCalls) {
    throw new Error("Execution limit exceeded: maxAgentCalls.");
  }

  agentCalls += 1;
  trace.push({
    step: "agent_invoked",
    agent: plan.delegateAgent,
    detail: `Delegated from '${loaded.validation.frontAgent}' -> '${plan.delegateAgent}'`
  });

  // 2. Execute grounded local site action first (deterministic evidence)
  const action = siteActions.find((a) => a.name === plan.actionName);
  let actionResult = null;
  if (action && toolCalls < limits.maxToolCalls) {
    toolCalls += 1;
    actionResult = await action.handler(plan.args);
    trace.push({
      step: "action_called",
      action: action.name,
      effect: action.effect,
      detail: sanitizeTraceText(JSON.stringify(actionResult).slice(0, 240), secret)
    });
  }

  const deterministicAnswer = formatDeterministicAnswer(plan, actionResult ?? {});

  // Hard safety guarantee: if safety_auditor blocked an unsafe fix, never let an LLM override it
  const safetyBlocked =
    (plan.actionName === "check_cors_safety_local" || plan.actionName === "check_csp_safety_local") &&
    actionResult &&
    actionResult.safe === false;

  if (safetyBlocked) {
    trace.push({
      step: "safety_blocked",
      detail: "Hard structural safety violation caught; skipping LLM so unsafe output cannot override."
    });
    return {
      ok: true,
      answer: deterministicAnswer,
      modelInvoked: false,
      actionResult,
      trace,
      contactedOrigins
    };
  }

  // 3. Zero-key path (works statically in browser with 0 LLM calls)
  const hasByok =
    byokProfile &&
    typeof byokProfile.baseUrl === "string" &&
    byokProfile.baseUrl.trim().length > 0 &&
    typeof byokProfile.model === "string" &&
    byokProfile.model.trim().length > 0 &&
    secret.length > 0;

  if (!hasByok) {
    return {
      ok: true,
      answer: deterministicAnswer,
      modelInvoked: false,
      actionResult,
      trace,
      contactedOrigins
    };
  }

  // 4. Visitor BYOK path — sends key ONLY to visitor-selected LLM router
  const routerBase = byokProfile.baseUrl.trim().replace(/\/+$/, "");
  const routerOrigin = new URL(routerBase).origin;
  contactedOrigins.push(routerOrigin);

  const agentDef = loaded.network.tools.find((t) => t.name === plan.delegateAgent);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);

  try {
    const res = await fetchImpl(`${routerBase}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`
      },
      body: JSON.stringify({
        model: byokProfile.model.trim(),
        temperature: 0,
        max_tokens: 300,
        messages: [
          {
            role: "system",
            content: `${agentDef?.instructions ?? "Be concise and grounded."} Use ONLY the verified tool_result below. If evidence is missing, abstain honestly.`
          },
          {
            role: "user",
            content: JSON.stringify({ query, tool_name: plan.actionName, tool_result: actionResult })
          }
        ]
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      trace.push({
        step: "llm_error",
        origin: routerOrigin,
        detail: `Router HTTP ${res.status} — falling back to deterministic answer.`
      });
      return {
        ok: true,
        answer: `${deterministicAnswer}\n\n(Note: BYOK router ${routerOrigin} returned HTTP ${res.status}; showing deterministic result instead.)`,
        modelInvoked: true,
        actionResult,
        trace,
        contactedOrigins
      };
    }

    const payload = await res.json();
    const content = payload?.choices?.[0]?.message?.content;
    trace.push({
      step: "llm_called",
      origin: routerOrigin,
      model: byokProfile.model.trim(),
      detail: "Completed visitor-BYOK browser inference (key sent only to selected router)."
    });

    return {
      ok: true,
      answer: sanitizeTraceText(content || deterministicAnswer, secret),
      modelInvoked: true,
      actionResult,
      trace,
      contactedOrigins
    };
  } catch (err) {
    trace.push({
      step: "llm_error",
      origin: routerOrigin,
      detail: sanitizeTraceText(err instanceof Error ? err.message : "BYOK request failed", secret)
    });
    return {
      ok: true,
      answer: `${deterministicAnswer}\n\n(Note: BYOK router unreachable from browser — check CORS or API key; showing deterministic result instead.)`,
      modelInvoked: true,
      actionResult,
      trace,
      contactedOrigins
    };
  } finally {
    clearTimeout(timer);
  }
}
