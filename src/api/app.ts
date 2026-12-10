import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../access/authenticate.js";
import { RateLimiter } from "../access/rateLimiter.js";
import type { Runtime } from "../bootstrap.js";
import { LlmUnavailableError } from "../llm/client.js";
import { NotFoundError } from "../service.js";
import type { Principal } from "../types.js";

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}

const askBody = z.object({ question: z.string().min(1).max(2000) });
const searchBody = z.object({ query: z.string().min(1).max(2000) });

export function buildApp(runtime: Runtime): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 });
  const limiter = new RateLimiter(runtime.config.rateLimitPerMinute);
  const { service, keys } = runtime;

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof NotFoundError) return reply.code(404).send({ detail: "Not found" });
    if (error instanceof LlmUnavailableError) return reply.code(502).send({ detail: "The assistant is unavailable." });
    if (error instanceof z.ZodError) return reply.code(422).send({ detail: "Invalid request" });
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(status).send({ detail: "Invalid request" });
    }
    return reply.code(500).send({ detail: "Internal error" });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ detail: "Not found" }));

  app.get("/health", async () => ({ status: "ok" }));

  // Everything registered here sits behind the key check. `onRequest` runs before the body is
  // parsed, so a caller with a bad key never gets us to read what they sent.
  void app.register(async (secured) => {
    secured.addHook("onRequest", async (request, reply) => {
      const decision = authenticate(keys, limiter, request.headers["x-api-key"]);
      if (!decision.ok) return reply.code(decision.status).send({ detail: decision.detail });
      request.principal = decision.principal;
    });

    secured.post("/ask", async (request) => {
      const { question } = askBody.parse(request.body);
      return service.ask(request.principal!, question);
    });

    secured.post("/search", async (request) => {
      const { query } = searchBody.parse(request.body);
      return { results: service.search(request.principal!, query) };
    });

    secured.get("/sources", async (request) => ({ sources: service.listSources(request.principal!) }));

    secured.get<{ Params: { docId: string; sectionId: string } }>(
      "/documents/:docId/sections/:sectionId",
      async (request) => service.getSection(request.principal!, request.params.docId, request.params.sectionId),
    );
  });

  return app;
}
