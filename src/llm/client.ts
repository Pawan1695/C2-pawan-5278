export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface ChatModel {
  complete(messages: readonly ChatMessage[]): Promise<string>;
}

/** The only error a model failure turns into. It carries no provider detail on purpose. */
export class LlmUnavailableError extends Error {
  constructor() {
    super("The assistant is unavailable.");
  }
}

export interface LlmSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export function completionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

/** Pulls `choices[0].message.content` out of a response body, or null if it is not usable text. */
export function extractContent(payload: unknown): string | null {
  const choices = (payload as { choices?: unknown } | null)?.choices;
  if (!Array.isArray(choices)) return null;
  const content = (choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content;
  return typeof content === "string" && content.trim() !== "" ? content : null;
}

/** Minimal OpenAI-compatible `POST {baseUrl}/chat/completions` client built on `fetch`. */
export class OpenAiCompatibleModel implements ChatModel {
  constructor(
    private readonly settings: LlmSettings,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  private get configured(): boolean {
    const { baseUrl, model, apiKey } = this.settings;
    return baseUrl !== "" && model !== "" && apiKey !== "";
  }

  async complete(messages: readonly ChatMessage[]): Promise<string> {
    if (!this.configured) throw new LlmUnavailableError();
    const { baseUrl, model, apiKey } = this.settings;

    let response: Response;
    try {
      response = await fetch(completionsUrl(baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, messages, temperature: 0 }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new LlmUnavailableError();
    }
    if (!response.ok) throw new LlmUnavailableError();

    // Reading the body can still fail or time out, so it is guarded like the request itself.
    const content = await response.json().then(extractContent, () => null).catch(() => null);
    if (content === null) throw new LlmUnavailableError();
    return content;
  }
}
