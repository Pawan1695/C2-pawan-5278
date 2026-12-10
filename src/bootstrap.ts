import type Database from "better-sqlite3";
import { ApiKeyStore } from "./access/apiKeys.js";
import { openAccessDatabase } from "./access/database.js";
import { QaAgent } from "./agent/agent.js";
import { AuditLog } from "./audit/auditLog.js";
import type { Config } from "./config.js";
import { loadDocuments } from "./ingest/loader.js";
import { OpenAiCompatibleModel, type ChatModel } from "./llm/client.js";
import type { Embedder } from "./retrieval/embedder.js";
import { SearchIndex } from "./retrieval/searchIndex.js";
import { KnowledgeService } from "./service.js";

export interface Runtime {
  config: Config;
  db: Database.Database;
  index: SearchIndex;
  agent: QaAgent;
  keys: ApiKeyStore;
  audit: AuditLog;
  service: KnowledgeService;
  /** Releases the SQLite handle. Safe to call once, on shutdown. */
  close(): void;
}

export interface RuntimeOverrides {
  model?: ChatModel;
  embedder?: Embedder;
}

function buildIndex(config: Config, embedder?: Embedder): SearchIndex {
  const chunks = loadDocuments(config.docsDir).flatMap((document) => document.chunks);
  return new SearchIndex(chunks, embedder);
}

/** Wires the pieces together. Tests pass a fake `model` and `dbPath: ":memory:"`. */
export function createRuntime(config: Config, overrides: RuntimeOverrides = {}): Runtime {
  const db = openAccessDatabase(config.dbPath);
  const index = buildIndex(config, overrides.embedder);
  const agent = new QaAgent(index, overrides.model ?? new OpenAiCompatibleModel(config.llm), {
    minScore: config.minScore,
    strictNumbers: config.strictNumbers,
  });
  const audit = new AuditLog(db);

  return {
    config,
    db,
    index,
    agent,
    keys: new ApiKeyStore(db),
    audit,
    service: new KnowledgeService(index, agent, audit),
    close: () => {
      db.close();
    },
  };
}
