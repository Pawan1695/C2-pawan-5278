export const TEAMS = ["hr", "finance", "engineering", "general"] as const;
export type Team = (typeof TEAMS)[number];

export const DOC_TAGS = ["hr", "finance", "engineering", "all"] as const;
export type DocTag = (typeof DOC_TAGS)[number];

export function isTeam(value: unknown): value is Team {
  return typeof value === "string" && (TEAMS as readonly string[]).includes(value);
}

export function isDocTag(value: unknown): value is DocTag {
  return typeof value === "string" && (DOC_TAGS as readonly string[]).includes(value);
}

/** The caller. Built only from a verified API key, never from request or tool input. */
export interface Principal {
  keyId: string;
  team: Team;
}

/** One searchable section of a document. */
export interface Chunk {
  chunkId: string;
  docId: string;
  title: string;
  version: string;
  tag: DocTag;
  /** Heading path for humans, e.g. "Annual Leave > Entitlement". */
  section: string;
  /** Stable slug of the heading path, e.g. "annual-leave-entitlement". */
  sectionId: string;
  text: string;
}

/** A chunk plus its final relevance score (0..1) from the rerank step. */
export interface Passage extends Chunk {
  score: number;
}

export interface Citation {
  doc_id: string;
  title: string;
  version: string;
  section: string;
}

export interface AskResult {
  status: "answered" | "refused";
  answer: string;
  citations: Citation[];
}

export const REFUSAL_TEXT = "I don't know. The documents available to you do not answer this question.";
