import { evaluateGate, finalizeVerdict } from "@right-fix-triage/core";
import { PlaywrightFactsCollector } from "./collector.js";

const DEFAULT_SITES = [
  "https://example.com",
  "https://developer.mozilla.org/en-US/",
  "https://www.ietf.org",
  "https://httpbin.org/get",
  "https://httpbin.org/status/200",
  "https://www.iana.org/domains/reserved",
  "https://www.w3.org",
  "https://github.com/robots.txt",
  "https://api.github.com/zen",
  "https://www.rfc-editor.org"
];

interface SmokeRow {
  url: string;
  status: number | string;
  outcome: string;
  verdictKind: string;
  candidateOrRule: string;
  modelInvoked: boolean;
  gateLatencyMs: number;
  note: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const targets = args.length > 0 ? args : DEFAULT_SITES;
  const collector = new PlaywrightFactsCollector({ defaultTimeoutMs: 12000 });
  const rows: SmokeRow[] = [];

  try {
    for (const url of targets) {
      try {
        const facts = await collector.collect({ url, timeoutMs: 12000 });
        const evaluation = evaluateGate(facts);
        const verdict = finalizeVerdict(evaluation);
        rows.push({
          url,
          status: facts.response.status,
          outcome: evaluation.outcome,
          verdictKind: verdict.kind,
          candidateOrRule:
            evaluation.outcome === "MATCHED"
              ? evaluation.rule
              : verdict.kind === "ABSTAIN" && verdict.candidateRule
                ? verdict.candidateRule
                : "-",
          modelInvoked: verdict.modelInvoked,
          gateLatencyMs: Number(evaluation.gateLatencyMs.toFixed(2)),
          note:
            verdict.kind === "ABSTAIN"
              ? verdict.reason.slice(0, 64)
              : evaluation.outcome
        });
      } catch (err) {
        rows.push({
          url,
          status: "ERR",
          outcome: "ABSTAIN",
          verdictKind: "ABSTAIN",
          candidateOrRule: "-",
          modelInvoked: false,
          gateLatencyMs: 0,
          note: err instanceof Error ? err.message.slice(0, 64) : "unknown error"
        });
      }
    }
  } finally {
    await collector.close();
  }

  console.table(rows);

  const anyModelCall = rows.some((r) => r.modelInvoked);
  if (anyModelCall) {
    console.error("FAIL: modelInvoked was true during Stage 0 gate smoke run.");
    process.exitCode = 1;
  } else {
    console.log(
      `OK: ${rows.length}/${targets.length} sites processed with 0 LLM calls.`
    );
  }
}

void main();
