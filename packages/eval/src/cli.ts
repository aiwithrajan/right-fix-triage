import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatEvalReport } from "./report.js";
import { loadScenarios, runEvaluation } from "./runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, "../fixtures/scenarios.json");
const outPath = path.resolve(__dirname, "../reports/latest.json");

const scenarios = loadScenarios(fixturePath);
const report = runEvaluation(scenarios, 5);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

console.log(formatEvalReport(report));
console.log(`\nSaved JSON report: ${outPath}`);

if (!report.falsification.passed || report.failures.length > 0) {
  process.exitCode = 1;
}
