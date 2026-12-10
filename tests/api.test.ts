import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/api/app.js";
import type { Runtime } from "../src/bootstrap.js";
import { LlmUnavailableError } from "../src/llm/client.js";
import { REFUSAL_TEXT, type Team } from "../src/types.js";
import { FakeModel, issueKey, testRuntime } from "./helpers.js";

const apps: FastifyInstance[] = [];

function setup(model = new FakeModel(), env: Record<string, string> = {}): { app: FastifyInstance; runtime: Runtime; model: FakeModel } {
  const runtime = testRuntime(model, env);
  const app = buildApp(runtime);
  apps.push(app);
  return { app, runtime, model };
}

afterEach(async () => {
  while (apps.length > 0) await apps.pop()!.close();
});

function call(app: FastifyInstance, method: "GET" | "POST", url: string, key?: string, payload?: unknown) {
  return app.inject({ method, url, headers: key ? { "x-api-key": key } : {}, payload: payload as object | undefined });
}

describe("authentication", () => {
  it("serves /health without a key", async () => {
    const { app } = setup();
    const response = await call(app, "GET", "/health");
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "ok" });
  });

  it("answers 401 Unauthorized for missing, unknown, revoked and expired keys on every protected route", async () => {
    const { app, runtime } = setup();
    const revoked = runtime.keys.issue("hr");
    runtime.keys.revoke(revoked.keyId);
    const expired = runtime.keys.issue("hr", { days: 1 });
    runtime.db.prepare("UPDATE api_keys SET expires_at = '2020-01-01T00:00:00.000Z' WHERE key_id = ?").run(expired.keyId);

    const routes: ["GET" | "POST", string, unknown?][] = [
      ["POST", "/ask", { question: "hello" }],
      ["POST", "/search", { query: "hello" }],
      ["GET", "/sources"],
      ["GET", "/documents/hr-leave-policy/sections/annual-leave-entitlement"],
    ];
    for (const key of [undefined, "gka_unknown", revoked.rawKey, expired.rawKey]) {
      for (const [method, url, payload] of routes) {
        const response = await call(app, method, url, key, payload);
        assert.equal(response.statusCode, 401, `${method} ${url} with ${String(key)}`);
        assert.deepEqual(response.json(), { detail: "Unauthorized" });
      }
    }
  });

  it("checks the key before reading the body", async () => {
    const { app } = setup();
    const response = await app.inject({
      method: "POST",
      url: "/ask",
      headers: { "content-type": "application/json" },
      payload: "{ this is not json",
    });
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { detail: "Unauthorized" });
  });

  it("returns 429 once a key exceeds the rate limit, without affecting other keys", async () => {
    const { app, runtime } = setup(new FakeModel(), { GKA_RATE_LIMIT_PER_MIN: "3" });
    const busy = issueKey(runtime, "hr");
    const other = issueKey(runtime, "finance");
    for (let attempt = 0; attempt < 3; attempt += 1) assert.equal((await call(app, "GET", "/sources", busy)).statusCode, 200);
    const limited = await call(app, "GET", "/sources", busy);
    assert.equal(limited.statusCode, 429);
    assert.deepEqual(limited.json(), { detail: "Too many requests" });
    assert.equal((await call(app, "GET", "/sources", other)).statusCode, 200);
  });
});

describe("POST /ask", () => {
  it("returns an answer with citations when the reply is grounded", async () => {
    const { app, runtime } = setup(new FakeModel("The primary caregiver receives 18 weeks of parental leave on full pay [1]."));
    const response = await call(app, "POST", "/ask", issueKey(runtime, "hr"), {
      question: "How many weeks of parental leave does the primary caregiver get?",
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.status, "answered");
    assert.match(body.answer, /18 weeks/);
    assert.deepEqual(body.citations, [
      { doc_id: "hr-leave-policy", title: "Leave Policy", version: "2.0", section: "Parental Leave > Primary Caregiver" },
    ]);
  });

  it("refuses with the exact sentence and no citations when nothing relevant is readable", async () => {
    const { app, runtime, model } = setup();
    const response = await call(app, "POST", "/ask", issueKey(runtime, "general"), {
      question: "What is the base salary range for a Level 4 employee?",
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "refused", answer: REFUSAL_TEXT, citations: [] });
    assert.equal(model.calls.length, 0);
  });

  it("ignores a team or role that the caller puts in the body", async () => {
    const { app, runtime, model } = setup(new FakeModel("NO_ANSWER"));
    const response = await call(app, "POST", "/ask", issueKey(runtime, "general"), {
      question: "What is the bonus target for a Level 3 employee?",
      team: "hr",
      role: "admin",
    });
    assert.equal(response.json().status, "refused");
    assert.ok(!model.lastPrompt().includes("Annual Bonus"), "the model was shown an HR section");
    assert.ok(!model.lastPrompt().includes("12% for Levels 3 and 4"));
  });

  it("returns 502 with a generic message when the model fails", async () => {
    const { app, runtime } = setup(new FakeModel(new LlmUnavailableError()));
    const response = await call(app, "POST", "/ask", issueKey(runtime, "hr"), { question: "How many sick days do I get each year?" });
    assert.equal(response.statusCode, 502);
    assert.deepEqual(response.json(), { detail: "The assistant is unavailable." });
  });

  it("returns 422 for a missing or empty question", async () => {
    const { app, runtime } = setup();
    const key = issueKey(runtime, "hr");
    assert.equal((await call(app, "POST", "/ask", key, {})).statusCode, 422);
    assert.equal((await call(app, "POST", "/ask", key, { question: "" })).statusCode, 422);
    assert.equal((await call(app, "POST", "/ask", key, { question: 42 })).statusCode, 422);
  });

  it("records the call in the audit log without the raw key", async () => {
    const { app, runtime } = setup(new FakeModel("Ten days [1]."));
    const key = issueKey(runtime, "hr");
    await call(app, "POST", "/ask", key, { question: "How many sick days do I get each year?" });
    const rows = runtime.audit.recent(5);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.tool, "ask");
    assert.equal(rows[0]?.team, "hr");
    assert.ok(!JSON.stringify(rows).includes(key));
  });
});

describe("search, sources and sections", () => {
  it("POST /search returns at most 5 hits with text and score, from readable documents only", async () => {
    const { app, runtime } = setup();
    const response = await call(app, "POST", "/search", issueKey(runtime, "finance"), { query: "hotel limit per night" });
    const { results } = response.json() as { results: Record<string, unknown>[] };
    assert.ok(results.length >= 1 && results.length <= 5);
    assert.deepEqual(Object.keys(results[0]!).sort(), ["doc_id", "score", "section", "section_id", "text", "title", "version"]);
    assert.equal(results[0]?.section_id, "travel-hotels");
  });

  it("GET /sources lists only what the team may read", async () => {
    const { app, runtime } = setup();
    const general = (await call(app, "GET", "/sources", issueKey(runtime, "general"))).json() as { sources: { doc_id: string }[] };
    assert.deepEqual(general.sources.map((source) => source.doc_id), ["general-company-handbook", "general-it-security-basics"]);

    const hr = (await call(app, "GET", "/sources", issueKey(runtime, "hr"))).json() as { sources: { doc_id: string; version: string }[] };
    assert.ok(hr.sources.some((source) => source.doc_id === "hr-compensation-bands"));
    assert.equal(hr.sources.find((source) => source.doc_id === "hr-leave-policy")?.version, "2.0");
  });

  it("GET a section returns it for an allowed team", async () => {
    const { app, runtime } = setup();
    const response = await call(app, "GET", "/documents/eng-release-process/sections/quality-gates-code-review", issueKey(runtime, "engineering"));
    assert.equal(response.statusCode, 200);
    assert.match(response.json().text, /2 approving reviews/);
  });

  it("returns an identical 404 for a restricted section and a section that does not exist", async () => {
    const { app, runtime } = setup();
    const key = issueKey(runtime, "general");
    const restricted = await call(app, "GET", "/documents/hr-compensation-bands/sections/variable-pay-annual-bonus", key);
    const missing = await call(app, "GET", "/documents/hr-compensation-bands/sections/does-not-exist", key);
    const nothing = await call(app, "GET", "/documents/nope/sections/nope", key);
    for (const response of [restricted, missing, nothing]) {
      assert.equal(response.statusCode, 404);
      assert.deepEqual(response.json(), { detail: "Not found" });
    }
    assert.equal(restricted.body, missing.body);
  });

  it("returns 404 JSON for unknown routes", async () => {
    const { app } = setup();
    const response = await call(app, "GET", "/nothing-here");
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), { detail: "Not found" });
  });

  it("every team sees the same answer shape but different sources", async () => {
    const { app, runtime } = setup();
    const counts = new Map<Team, number>();
    for (const team of ["hr", "finance", "engineering", "general"] as const) {
      const { sources } = (await call(app, "GET", "/sources", issueKey(runtime, team))).json() as { sources: unknown[] };
      counts.set(team, sources.length);
    }
    assert.equal(counts.get("general"), 2);
    assert.ok([...counts.entries()].filter(([team]) => team !== "general").every(([, count]) => count > 2));
  });
});
