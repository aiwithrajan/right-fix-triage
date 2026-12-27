import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDaemon } from "./server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env["PORT"] ?? "4321");
const storePath =
  process.env["STORE_PATH"] ?? path.resolve(__dirname, "../../../data/runs.json");
const staticDir = path.resolve(__dirname, "../../ui/dist");

async function main(): Promise<void> {
  const daemon = await createDaemon({
    host: "127.0.0.1",
    port,
    storePath,
    staticDir
  });
  console.log(`Right Fix Triage daemon listening at ${daemon.url}`);
  console.log(`Run store: ${storePath}`);

  const shutdown = async () => {
    await daemon.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
