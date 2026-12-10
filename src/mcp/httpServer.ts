import Fastify, { type FastifyInstance } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { authenticate } from "../access/authenticate.js";
import { RateLimiter } from "../access/rateLimiter.js";
import type { Runtime } from "../bootstrap.js";
import { createMcpServer } from "./server.js";

/**
 * Stateless streamable HTTP endpoint at `/mcp`. Each POST gets its own MCP server bound to the
 * principal of that request. The key comes from the `X-API-Key` header only; the process
 * environment is never consulted, so one deployment can serve many teams safely.
 */
export function buildMcpHttpApp(runtime: Runtime): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const limiter = new RateLimiter(runtime.config.rateLimitPerMinute);

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ detail: "Not found" }));
  app.setErrorHandler((_error, _request, reply) => reply.code(400).send({ detail: "Invalid request" }));

  app.addHook("onRequest", async (request, reply) => {
    if (request.url.split("?")[0] !== "/mcp") return; // unknown paths fall through to the 404 handler
    const decision = authenticate(runtime.keys, limiter, request.headers["x-api-key"]);
    if (!decision.ok) return reply.code(decision.status).send({ detail: decision.detail });
    request.principal = decision.principal;
  });

  app.post("/mcp", async (request, reply) => {
    const server = createMcpServer(runtime.service, request.principal!);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  // Stateless mode has no server-initiated streams or sessions to manage.
  const notAllowed = async (_request: unknown, reply: { code: (status: number) => { send: (body: unknown) => unknown } }) =>
    reply.code(405).send({ detail: "Method not allowed" });
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  return app;
}
