import type { ChatModel } from "../llm/client.js";
import type { SearchIndex } from "../retrieval/searchIndex.js";
import { queryTerms } from "../retrieval/text.js";
import { REFUSAL_TEXT, type AskResult, type Citation, type DocTag, type Passage } from "../types.js";
import { buildMessages, NO_ANSWER_TOKEN } from "./prompts.js";

export const MAX_QUESTION_LENGTH = 500;
const TOP_K = 5;
const MAX_STEPS = 16;

export type AgentState = "route" | "retrieve" | "grade" | "rewrite" | "generate" | "verify" | "done";

export type RefusalReason =
  | "empty_question"
  | "low_relevance"
  | "model_declined"
  | "no_citation"
  | "invalid_citation"
  | "ungrounded_number";

export interface AgentRun {
  result: AskResult;
  /** Why the agent refused. Undefined for answered runs. */
  reason?: RefusalReason;
  /** The states visited, in order. Useful for tests, evals and debugging. */
  trace: AgentState[];
}

export interface AgentOptions {
  minScore: number;
  strictNumbers: boolean;
}

/** Everyday words mapped to the wording the policies use. Only the single retry uses this. */
const SYNONYMS: Readonly<Record<string, string>> = {
  vacation: "annual leave",
  holiday: "leave",
  holidays: "leave",
  pto: "annual leave",
  wfh: "remote work",
  salary: "compensation band",
  pay: "compensation",
  paid: "compensation",
  raise: "pay review",
  reimburse: "expense reimbursement",
  reimbursed: "expense reimbursement",
  refund: "expense reimbursement",
  spend: "expense",
  buy: "purchase procurement",
  buying: "purchase procurement",
  laptop: "device",
  phone: "device",
  oncall: "on-call",
  pager: "on-call page",
  paged: "on-call page",
  sick: "sick leave",
  ill: "sick leave",
  doctor: "medical certificate",
  supplier: "vendor",
  suppliers: "vendor",
  deploy: "release",
  deployment: "release",
  deployments: "release",
  ship: "release",
  outage: "incident severity",
  hotel: "accommodation",
  flight: "travel",
  flights: "travel",
  fired: "termination",
  quit: "resignation",
};

export function cleanQuestion(question: string): string {
  return question
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUESTION_LENGTH);
}

/** Deterministic rewrite for the one retry: keep the content words and append plain-language synonyms. */
export function rewriteQuestion(question: string): string {
  const { words } = queryTerms(question);
  const added = words.flatMap((word) => (SYNONYMS[word] ? [SYNONYMS[word]] : []));
  return [...words, ...added].join(" ");
}

export function isRelevant(passages: readonly Passage[], minScore: number): boolean {
  return (passages[0]?.score ?? 0) >= minScore;
}

const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\]/g;

/** Numbers as written, with thousands separators removed: "7,500" and "7500" compare equal. */
function numbersIn(text: string): Set<string> {
  const plain = text.replace(/(\d),(?=\d{3}\b)/g, "$1");
  return new Set(plain.match(/\d+(?:\.\d+)?/g) ?? []);
}

function stripCitationsAndListMarkers(reply: string): string {
  return reply.replace(CITATION, " ").replace(/^\s*\d+[.)]\s+/gm, "");
}

export type Verdict = { ok: true; result: AskResult } | { ok: false; reason: RefusalReason };

/**
 * Accepts a reply only if it does not say NO_ANSWER, cites at least one passage, cites only
 * passages that were shown, and (when `strictNumbers` is on) every number it states appears in
 * the passages it cites or in the question itself (restating the user's figures is allowed).
 */
export function verifyReply(
  reply: string,
  passages: readonly Passage[],
  strictNumbers = true,
  question = "",
): Verdict {
  if (reply.includes(NO_ANSWER_TOKEN)) return { ok: false, reason: "model_declined" };

  const cited = [...reply.matchAll(CITATION)].flatMap((match) => (match[1] ?? "").split(",").map((part) => Number(part.trim())));
  if (cited.length === 0) return { ok: false, reason: "no_citation" };
  if (cited.some((number) => !Number.isInteger(number) || number < 1 || number > passages.length)) {
    return { ok: false, reason: "invalid_citation" };
  }

  const indexes = [...new Set(cited)].sort((a, b) => a - b);
  const sources = indexes.map((number) => passages[number - 1]!);

  if (strictNumbers) {
    const allowed = new Set([
      ...sources.flatMap((passage) => [...numbersIn(passage.text)]),
      ...numbersIn(question),
    ]);
    for (const value of numbersIn(stripCitationsAndListMarkers(reply))) {
      if (!allowed.has(value)) return { ok: false, reason: "ungrounded_number" };
    }
  }

  const citations: Citation[] = sources.map((passage) => ({
    doc_id: passage.docId,
    title: passage.title,
    version: passage.version,
    section: passage.section,
  }));
  return { ok: true, result: { status: "answered", answer: reply, citations } };
}

function refusal(): AskResult {
  return { status: "refused", answer: REFUSAL_TEXT, citations: [] };
}

interface Context {
  allowedTags: readonly DocTag[];
  question: string;
  query: string;
  passages: Passage[];
  rewritten: boolean;
  reply: string;
  outcome?: { result: AskResult; reason?: RefusalReason };
}

/**
 * The Q&A pipeline as an explicit state machine:
 *
 *   route -> retrieve -> grade -+-> generate -> verify -> done
 *                               |
 *                               +-> rewrite -> retrieve (once) -> grade -> refuse
 *
 * The allowed tags go straight into retrieval, so the model only ever sees passages the caller may
 * read. Only the `generate` state talks to the model.
 */
export class QaAgent {
  constructor(
    private readonly index: SearchIndex,
    private readonly model: ChatModel,
    private readonly options: AgentOptions,
  ) {}

  async ask(rawQuestion: string, allowedTags: readonly DocTag[]): Promise<AgentRun> {
    const { run } = await this.drive(rawQuestion, allowedTags, undefined);
    return run;
  }

  /**
   * Runs route -> retrieve -> grade (-> rewrite -> retrieve -> grade) and stops before the model.
   * Returns the passages that would be shown, or null if the agent would refuse.
   */
  async gatherEvidence(rawQuestion: string, allowedTags: readonly DocTag[]): Promise<Passage[] | null> {
    const { context } = await this.drive(rawQuestion, allowedTags, "generate");
    return context.outcome ? null : context.passages;
  }

  private async drive(
    rawQuestion: string,
    allowedTags: readonly DocTag[],
    stopAt: AgentState | undefined,
  ): Promise<{ run: AgentRun; context: Context }> {
    const context: Context = { allowedTags, question: rawQuestion, query: "", passages: [], rewritten: false, reply: "" };
    const trace: AgentState[] = [];
    let state: AgentState = "route";

    for (let step = 0; state !== "done" && state !== stopAt; step += 1) {
      if (step >= MAX_STEPS) throw new Error("agent exceeded its step limit");
      trace.push(state);
      state = await this.step(state, context);
    }
    if (state === "done") trace.push("done");

    const outcome = context.outcome ?? { result: refusal(), reason: "low_relevance" as const };
    return { run: { result: outcome.result, reason: outcome.reason, trace }, context };
  }

  private refuse(context: Context, reason: RefusalReason): AgentState {
    context.outcome = { result: refusal(), reason };
    return "done";
  }

  private async step(state: Exclude<AgentState, "done">, context: Context): Promise<AgentState> {
    switch (state) {
      case "route": {
        context.question = cleanQuestion(context.question);
        context.query = context.question;
        return context.question === "" ? this.refuse(context, "empty_question") : "retrieve";
      }
      case "retrieve": {
        context.passages = this.index.search(context.query, context.allowedTags, TOP_K);
        return "grade";
      }
      case "grade": {
        if (isRelevant(context.passages, this.options.minScore)) return "generate";
        return context.rewritten ? this.refuse(context, "low_relevance") : "rewrite";
      }
      case "rewrite": {
        context.rewritten = true;
        context.query = rewriteQuestion(context.question);
        return context.query === "" ? this.refuse(context, "low_relevance") : "retrieve";
      }
      case "generate": {
        context.reply = (await this.model.complete(buildMessages(context.question, context.passages))).trim();
        return "verify";
      }
      case "verify": {
        const verdict = verifyReply(context.reply, context.passages, this.options.strictNumbers, context.question);
        if (verdict.ok) {
          context.outcome = { result: verdict.result };
          return "done";
        }
        return this.refuse(context, verdict.reason);
      }
    }
  }
}
