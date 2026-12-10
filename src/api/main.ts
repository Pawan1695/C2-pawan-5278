import { createRuntime } from "../bootstrap.js";
import { loadConfig, loadDotEnv } from "../config.js";
import { buildApp } from "./app.js";

loadDotEnv();
const config = loadConfig();
const runtime = createRuntime(config);
const app = buildApp(runtime);

async function shutdown(): Promise<void> {
  await app.close();
  runtime.close();
  process.exit(0);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

await app.listen({ port: config.apiPort, host: config.host });
console.log(`HTTP API ready at http://${config.host}:${config.apiPort} with ${runtime.index.size} sections indexed`);
