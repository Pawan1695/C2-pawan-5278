import { readableTags } from "./access/teams.js";
import { cleanQuestion, type QaAgent } from "./agent/agent.js";
import type { AuditLog } from "./audit/auditLog.js";
import type { SearchIndex, SourceSummary } from "./retrieval/searchIndex.js";
import type { AskResult, Chunk, Principal } from "./types.js";

/** Restricted and missing sections both end up here, so a caller cannot tell them apart. */
export class NotFoundError extends Error {
  constructor() {
    super("Not found");
  }
}

export interface SectionView {
  doc_id: string;
  title: string;
  version: string;
  section_id: string;
  section: string;
  text: string;
}

export interface SearchHit extends SectionView {
  score: number;
}

const SEARCH_RESULTS = 5;

function toView(chunk: Chunk): SectionView {
  return {
    doc_id: chunk.docId,
    title: chunk.title,
    version: chunk.version,
    section_id: chunk.sectionId,
    section: chunk.section,
    text: chunk.text,
  };
}

const roundScore = (score: number): number => Math.round(score * 1000) / 1000;

/**
 * The single entry point behind both the HTTP API and the MCP server. It turns the caller's team
 * into readable tags, calls retrieval or the agent, and writes the audit entry.
 */
export class KnowledgeService {
  constructor(
    private readonly index: SearchIndex,
    private readonly agent: QaAgent,
    private readonly audit: AuditLog,
  ) {}

  async ask(principal: Principal, question: string): Promise<AskResult> {
    const cleaned = cleanQuestion(question);
    let outcome = "error"; // stays "error" if the agent throws
    try {
      const run = await this.agent.ask(cleaned, readableTags(principal.team));
      outcome = run.reason ? `refused:${run.reason}` : "answered";
      return run.result;
    } finally {
      this.audit.record(principal, "ask", cleaned, outcome);
    }
  }

  search(principal: Principal, query: string): SearchHit[] {
    const cleaned = cleanQuestion(query);
    const passages = this.index.search(cleaned, readableTags(principal.team), SEARCH_RESULTS);
    this.audit.record(principal, "search", cleaned, passages.length > 0 ? "ok" : "empty");
    return passages.map((passage) => ({ ...toView(passage), score: roundScore(passage.score) }));
  }

  getSection(principal: Principal, docId: string, sectionId: string): SectionView {
    const chunk = this.index.getSection(docId, sectionId, readableTags(principal.team));
    this.audit.record(principal, "get_section", `${docId}/${sectionId}`, chunk ? "ok" : "not_found");
    if (!chunk) throw new NotFoundError();
    return toView(chunk);
  }

  listSources(principal: Principal): SourceSummary[] {
    this.audit.record(principal, "list_sources", "", "ok");
    return this.index.listSources(readableTags(principal.team));
  }
}
