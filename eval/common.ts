import { readFileSync } from "node:fs";
import type { Team } from "../src/types.js";

export interface EvalQuestion {
  id: number;
  team: Team;
  kind: "answer" | "refuse";
  category?: string;
  /**
   * "model" marks refusals that deliberately match the planted injection passage. The retrieval
   * gate lets them through, so the language model (and the verifier) must decline.
   */
  by?: "model";
  question: string;
  doc_id?: string;
  section_id?: string;
  /** Lowercase fragments the answer must contain. */
  facts?: string[];
  /** Lowercase fragments the answer must not contain. */
  forbidden?: string[];
}

export function loadQuestions(path = "eval/questions.json"): EvalQuestion[] {
  return JSON.parse(readFileSync(path, "utf8")) as EvalQuestion[];
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? "n/a" : `${((100 * part) / whole).toFixed(1)}%`;
}
