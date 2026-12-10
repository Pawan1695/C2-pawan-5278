import { existsSync } from "node:fs";
import { z } from "zod";

export interface Config {
  host: string;
  apiPort: number;
  mcpPort: number;
  dbPath: string;
  docsDir: string;
  /** Best rerank score (0..1) a passage needs before the agent calls the model. */
  minScore: number;
  rateLimitPerMinute: number;
  /** When true, numbers in an answer must appear in the passages it cites. */
  strictNumbers: boolean;
  llm: { baseUrl: string; model: string; apiKey: string };
}

const port = z.coerce.number().int().min(1).max(65535);
const positive = z.coerce.number().positive();

const envSchema = z.object({
  GKA_HOST: z.string().min(1).default("127.0.0.1"),
  GKA_PORT: port.default(8000),
  GKA_MCP_PORT: port.default(8001),
  GKA_DB_PATH: z.string().min(1).default("data/gka.db"),
  GKA_DOCS_DIR: z.string().min(1).default("data/documents"),
  GKA_MIN_SCORE: positive.max(1).default(0.4),
  GKA_RATE_LIMIT_PER_MIN: positive.default(30),
  GKA_STRICT_NUMBERS: z
    .enum(["1", "0", "true", "false"])
    .default("1")
    .transform((value) => value === "1" || value === "true"),
  GKA_LLM_BASE_URL: z.string().default(""),
  GKA_LLM_MODEL: z.string().default(""),
  GKA_LLM_API_KEY: z.string().default(""),
});

/** Treats empty strings (as written by `.env.example` style files) as "not set". */
function withoutBlanks(env: NodeJS.ProcessEnv): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith("GKA_") && value !== undefined && value.trim() !== "") cleaned[name] = value.trim();
  }
  return cleaned;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(withoutBlanks(env));
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const values = parsed.data;
  return {
    host: values.GKA_HOST,
    apiPort: values.GKA_PORT,
    mcpPort: values.GKA_MCP_PORT,
    dbPath: values.GKA_DB_PATH,
    docsDir: values.GKA_DOCS_DIR,
    minScore: values.GKA_MIN_SCORE,
    rateLimitPerMinute: values.GKA_RATE_LIMIT_PER_MIN,
    strictNumbers: values.GKA_STRICT_NUMBERS,
    llm: { baseUrl: values.GKA_LLM_BASE_URL, model: values.GKA_LLM_MODEL, apiKey: values.GKA_LLM_API_KEY },
  };
}

/** Entry points call this once so a local `.env` file works without extra tooling (Node 20.12+). */
export function loadDotEnv(path = ".env"): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
