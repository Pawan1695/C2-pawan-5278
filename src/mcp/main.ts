import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRuntime } from "../bootstrap.js";
import { loadConfig, loadDotEnv } from "../config.js";
import { buildMcpHttpApp } from "./httpServer.js";
import { createMcpServer } from "./server.js";

// On stdio, stdout belongs to the protocol. Everything we print goes to stderr.
function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function transportFromArgs(args: string[]): string {
  const flag = args.indexOf("--transport");
  return flag >= 0 ? (args[flag + 1] ?? "") : "stdio";
}

loadDotEnv();
const transport = transportFromArgs(process.argv.slice(2));

if (transport !== "stdio" && transport !== "http") fail(`Unknown transport "${transport}". Use "stdio" or "http".`);

const config = loadConfig();
const runtime = createRuntime(config);

if (transport === "http") {
  const app = buildMcpHttpApp(runtime);
  await app.listen({ port: config.mcpPort, host: config.host });
  process.stderr.write(`MCP HTTP endpoint on http://${config.host}:${config.mcpPort}/mcp\n`);
  const shutdown = async (): Promise<void> => {
    await app.close();
    runtime.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
} else {
  const principal = runtime.keys.verify(process.env.GKA_API_KEY);
  if (!principal) fail("GKA_API_KEY is missing, unknown, revoked or expired.");
  await createMcpServer(runtime.service, principal).connect(new StdioServerTransport());
}
