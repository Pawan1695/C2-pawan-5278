import { createRuntime, type Runtime } from "../src/bootstrap.js";
import { loadConfig } from "../src/config.js";
import type { ChatMessage, ChatModel } from "../src/llm/client.js";
import type { Principal, Team } from "../src/types.js";

type Reply = string | Error | ((messages: readonly ChatMessage[]) => string | Error);

/** A stand-in language model: returns a scripted reply and records every prompt it was given. */
export class FakeModel implements ChatModel {
  readonly calls: (readonly ChatMessage[])[] = [];

  constructor(private readonly reply: Reply = "Answer [1].") {}

  async complete(messages: readonly ChatMessage[]): Promise<string> {
    this.calls.push(messages);
    const result = typeof this.reply === "function" ? this.reply(messages) : this.reply;
    if (result instanceof Error) throw result;
    return result;
  }

  /** The user message of the most recent call, which holds the passages and the question. */
  lastPrompt(): string {
    return this.calls.at(-1)?.find((message) => message.role === "user")?.content ?? "";
  }
}

export function testRuntime(model: ChatModel = new FakeModel(), env: Record<string, string> = {}): Runtime {
  const config = loadConfig({ GKA_DB_PATH: ":memory:", GKA_DOCS_DIR: "data/documents", ...env });
  return createRuntime(config, { model });
}

export function issueKey(runtime: Runtime, team: Team): string {
  return runtime.keys.issue(team).rawKey;
}

export function principalFor(runtime: Runtime, team: Team): Principal {
  const principal = runtime.keys.verify(issueKey(runtime, team));
  if (!principal) throw new Error("test key did not verify");
  return principal;
}
