import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it } from "node:test";
import { LlmUnavailableError, OpenAiCompatibleModel } from "../src/llm/client.js";

interface Seen {
  method?: string;
  url?: string;
  authorization?: string;
  body?: Record<string, unknown>;
}

const servers: Server[] = [];
afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** A tiny local stand-in for an OpenAI-compatible provider. */
async function stub(respond: (response: ServerResponse) => void, seen: Seen = {}): Promise<{ baseUrl: string; seen: Seen }> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.method = request.method;
      seen.url = request.url;
      seen.authorization = request.headers.authorization;
      seen.body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      respond(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

const reply = (content: unknown) => (response: ServerResponse) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ choices: [{ message: { content } }] }));
};

const messages = [
  { role: "system", content: "rules" },
  { role: "user", content: "question" },
] as const;

describe("OpenAI-compatible client", () => {
  it("posts to /chat/completions with the bearer key, the model, the messages and temperature 0", async () => {
    const { baseUrl, seen } = await stub(reply("hello [1]"));
    const model = new OpenAiCompatibleModel({ baseUrl, model: "test-model", apiKey: "test-key" });
    assert.equal(await model.complete(messages), "hello [1]");
    assert.equal(seen.method, "POST");
    assert.equal(seen.url, "/v1/chat/completions");
    assert.equal(seen.authorization, "Bearer test-key");
    assert.equal(seen.body?.model, "test-model");
    assert.equal(seen.body?.temperature, 0);
    assert.deepEqual(seen.body?.messages, messages);
  });

  it("tolerates a trailing slash on the base URL", async () => {
    const { baseUrl, seen } = await stub(reply("ok"));
    await new OpenAiCompatibleModel({ baseUrl: `${baseUrl}///`, model: "m", apiKey: "k" }).complete(messages);
    assert.equal(seen.url, "/v1/chat/completions");
  });

  it("turns a provider error into a generic LlmUnavailableError", async () => {
    const { baseUrl } = await stub((response) => {
      response.writeHead(500, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: "secret provider detail sk-123" } }));
    });
    const failure = await new OpenAiCompatibleModel({ baseUrl, model: "m", apiKey: "k" }).complete(messages).catch((error: unknown) => error);
    assert.ok(failure instanceof LlmUnavailableError);
    assert.equal((failure as Error).message, "The assistant is unavailable.");
    assert.ok(!(failure as Error).message.includes("sk-123"));
  });

  it("fails on invalid JSON, a missing choice or empty content", async () => {
    const bad = [
      (response: ServerResponse) => response.end("not json"),
      (response: ServerResponse) => response.end(JSON.stringify({ choices: [] })),
      reply("   "),
      reply(42),
    ];
    for (const respond of bad) {
      const { baseUrl } = await stub(respond);
      await assert.rejects(new OpenAiCompatibleModel({ baseUrl, model: "m", apiKey: "k" }).complete(messages), LlmUnavailableError);
    }
  });

  it("fails when the provider is too slow", async () => {
    const { baseUrl } = await stub(() => undefined);
    await assert.rejects(new OpenAiCompatibleModel({ baseUrl, model: "m", apiKey: "k" }, 100).complete(messages), LlmUnavailableError);
  });

  it("fails without a network call when it is not configured", async () => {
    const { baseUrl, seen } = await stub(reply("never"));
    await assert.rejects(new OpenAiCompatibleModel({ baseUrl, model: "", apiKey: "k" }).complete(messages), LlmUnavailableError);
    await assert.rejects(new OpenAiCompatibleModel({ baseUrl: "", model: "m", apiKey: "k" }).complete(messages), LlmUnavailableError);
    assert.equal(seen.method, undefined);
  });

  it("fails when the provider is unreachable", async () => {
    await assert.rejects(
      new OpenAiCompatibleModel({ baseUrl: "http://127.0.0.1:1/v1", model: "m", apiKey: "k" }).complete(messages),
      LlmUnavailableError,
    );
  });
});
