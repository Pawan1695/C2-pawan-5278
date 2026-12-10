import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";

describe("configuration", () => {
  it("uses the documented defaults", () => {
    const config = loadConfig({});
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.apiPort, 8000);
    assert.equal(config.mcpPort, 8001);
    assert.equal(config.minScore, 0.4);
    assert.equal(config.rateLimitPerMinute, 30);
    assert.equal(config.strictNumbers, true);
    assert.equal(config.dbPath, "data/gka.db");
    assert.equal(config.docsDir, "data/documents");
    assert.deepEqual(config.llm, { baseUrl: "", model: "", apiKey: "" });
  });

  it("reads overrides from the environment", () => {
    const config = loadConfig({
      GKA_PORT: "9000",
      GKA_MIN_SCORE: "0.55",
      GKA_RATE_LIMIT_PER_MIN: "5",
      GKA_STRICT_NUMBERS: "0",
      GKA_LLM_BASE_URL: "http://localhost:1234/v1",
      GKA_LLM_MODEL: "m",
      GKA_LLM_API_KEY: "k",
    });
    assert.equal(config.apiPort, 9000);
    assert.equal(config.minScore, 0.55);
    assert.equal(config.rateLimitPerMinute, 5);
    assert.equal(config.strictNumbers, false);
    assert.equal(config.llm.model, "m");
  });

  it("treats blank values as unset", () => {
    const config = loadConfig({ GKA_PORT: "", GKA_MIN_SCORE: "  ", GKA_LLM_MODEL: "" });
    assert.equal(config.apiPort, 8000);
    assert.equal(config.minScore, 0.4);
  });

  it("rejects invalid values with a readable message", () => {
    assert.throws(() => loadConfig({ GKA_PORT: "banana" }), /Invalid configuration: GKA_PORT/);
    assert.throws(() => loadConfig({ GKA_MIN_SCORE: "1.5" }), /GKA_MIN_SCORE/);
    assert.throws(() => loadConfig({ GKA_RATE_LIMIT_PER_MIN: "0" }), /GKA_RATE_LIMIT_PER_MIN/);
  });
});
