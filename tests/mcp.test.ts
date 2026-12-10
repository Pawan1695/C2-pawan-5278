import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FastifyInstance } from "fastify";
import { buildMcpHttpApp } from "../src/mcp/httpServer.js";
import { createMcpServer, MCP_SERVER_NAME } from "../src/mcp/server.js";
import type { Team } from "../src/types.js";
import { principalFor, testRuntime, issueKey } from "./helpers.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

function textOf(result: unknown): string {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content.map((item) => item.text).join("");
}

async function inMemoryClient(team: Team) {
  const runtime = testRuntime();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(runtime.service, principalFor(runtime, team));
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return { client, runtime };
}

async function startHttp(env: Record<string, string> = {}) {
  const runtime = testRuntime(undefined, env);
  const app: FastifyInstance = buildMcpHttpApp(runtime);
  await app.listen({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => app.close());
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  return { runtime, url: `http://127.0.0.1:${address.port}/mcp` };
}

async function httpClient(url: string, key: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { "X-API-Key": key } } }));
  cleanups.push(() => client.close());
  return client;
}

describe("MCP server (in memory)", () => {
  it("advertises the server name and exactly three tools", async () => {
    const { client } = await inMemoryClient("hr");
    assert.equal(client.getServerVersion()?.name, MCP_SERVER_NAME);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["get_document_section", "list_sources", "search_knowledge"]);
  });

  it("has no team, role, key or api_key parameter on any tool", async () => {
    const { client } = await inMemoryClient("hr");
    const { tools } = await client.listTools();
    const forbidden = ["team", "role", "key", "api_key", "apikey", "token", "tag"];
    for (const tool of tools) {
      const properties = Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      for (const name of properties) assert.ok(!forbidden.includes(name.toLowerCase()), `${tool.name} has parameter ${name}`);
    }
  });

  it("search_knowledge returns hits with the documented fields", async () => {
    const { client } = await inMemoryClient("engineering");
    const result = await client.callTool({ name: "search_knowledge", arguments: { query: "how long is an on-call shift" } });
    const { results } = JSON.parse(textOf(result)) as { results: Record<string, unknown>[] };
    assert.ok(results.length > 0 && results.length <= 5);
    assert.deepEqual(Object.keys(results[0]!).sort(), ["doc_id", "score", "section", "section_id", "text", "title", "version"]);
    assert.equal(results[0]?.section_id, "rotation-shifts");
  });

  it("search_knowledge does not return documents the principal may not read", async () => {
    const { client } = await inMemoryClient("general");
    const result = await client.callTool({ name: "search_knowledge", arguments: { query: "salary band level 4 base pay" } });
    const { results } = JSON.parse(textOf(result)) as { results: { doc_id: string }[] };
    assert.ok(results.every((hit) => !hit.doc_id.startsWith("hr-") && !hit.doc_id.startsWith("finance-")));
  });

  it("get_document_section returns the same error for restricted and missing sections", async () => {
    const { client } = await inMemoryClient("general");
    const restricted = await client.callTool({
      name: "get_document_section",
      arguments: { doc_id: "hr-compensation-bands", section_id: "variable-pay-annual-bonus" },
    });
    const missing = await client.callTool({ name: "get_document_section", arguments: { doc_id: "hr-compensation-bands", section_id: "nope" } });
    assert.equal(restricted.isError, true);
    assert.deepEqual(restricted, missing);
    assert.equal(textOf(restricted), "Not found");
  });

  it("get_document_section returns the section for an allowed principal", async () => {
    const { client } = await inMemoryClient("finance");
    const result = await client.callTool({
      name: "get_document_section",
      arguments: { doc_id: "finance-expense-policy", section_id: "travel-hotels" },
    });
    assert.notEqual(result.isError, true);
    assert.match(textOf(result), /260 dollars/);
  });

  it("list_sources lists readable documents only and no section text", async () => {
    const { client } = await inMemoryClient("general");
    const result = await client.callTool({ name: "list_sources", arguments: {} });
    const { sources } = JSON.parse(textOf(result)) as { sources: { doc_id: string; sections: Record<string, string>[] }[] };
    assert.deepEqual(sources.map((source) => source.doc_id), ["general-company-handbook", "general-it-security-basics"]);
    assert.ok(sources.every((source) => source.sections.every((section) => !("text" in section))));
  });

  it("writes every call to the audit log under the caller's key id", async () => {
    const { client, runtime } = await inMemoryClient("hr");
    await client.callTool({ name: "list_sources", arguments: {} });
    await client.callTool({ name: "search_knowledge", arguments: { query: "sick days" } });
    assert.deepEqual(runtime.audit.recent(5).map((row) => row.tool).reverse(), ["list_sources", "search"]);
  });
});

describe("MCP streamable HTTP", () => {
  it("rejects a request without a valid key with 401, before parsing the body", async () => {
    const { url } = await startHttp();
    for (const headers of [{} as Record<string, string>, { "X-API-Key": "gka_nope" }]) {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{ not json" });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { detail: "Unauthorized" });
    }
  });

  it("lists the three tools for a valid key", async () => {
    const { runtime, url } = await startHttp();
    const client = await httpClient(url, issueKey(runtime, "hr"));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 3);
  });

  it("binds each request to the team of its own key", async () => {
    const { runtime, url } = await startHttp();
    const hr = await httpClient(url, issueKey(runtime, "hr"));
    const general = await httpClient(url, issueKey(runtime, "general"));
    const args = { doc_id: "hr-compensation-bands", section_id: "variable-pay-annual-bonus" };
    assert.notEqual((await hr.callTool({ name: "get_document_section", arguments: args })).isError, true);
    assert.equal((await general.callTool({ name: "get_document_section", arguments: args })).isError, true);
  });

  it("ignores GKA_API_KEY in the server environment", async () => {
    const { runtime, url } = await startHttp();
    const previous = process.env.GKA_API_KEY;
    process.env.GKA_API_KEY = issueKey(runtime, "hr");
    cleanups.push(async () => {
      if (previous === undefined) delete process.env.GKA_API_KEY;
      else process.env.GKA_API_KEY = previous;
    });
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(response.status, 401);
  });

  it("rate limits per key with 429", async () => {
    const { runtime, url } = await startHttp({ GKA_RATE_LIMIT_PER_MIN: "2" });
    const key = issueKey(runtime, "hr");
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(url, { method: "POST", headers: { "X-API-Key": key, "Content-Type": "application/json" }, body: "{}" });
      statuses.push(response.status);
    }
    assert.equal(statuses[2], 429);
  });

  it("answers 405 to GET and 404 elsewhere", async () => {
    const { runtime, url } = await startHttp();
    const key = issueKey(runtime, "hr");
    assert.equal((await fetch(url, { headers: { "X-API-Key": key } })).status, 405);
    assert.equal((await fetch(url.replace("/mcp", "/other"), { headers: { "X-API-Key": key } })).status, 404);
  });
});

describe("MCP stdio entry point", () => {
  it("exits with an error and prints nothing on stdout when GKA_API_KEY is invalid", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/mcp/main.ts"], {
      env: { ...process.env, GKA_API_KEY: "gka_invalid", GKA_DB_PATH: ":memory:" },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /GKA_API_KEY/);
  });
});
