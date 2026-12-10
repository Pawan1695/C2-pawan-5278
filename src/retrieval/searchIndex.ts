import Database from "better-sqlite3";
import type { Chunk, DocTag, Passage } from "../types.js";
import { cosine, HashingEmbedder, type Embedder } from "./embedder.js";
import { fuseRankings } from "./fusion.js";
import { queryTerms, vocabulary } from "./text.js";

const CANDIDATES = 20;
const KEYWORD_WEIGHT = 1;
const VECTOR_WEIGHT = 0.8;
/** Weight of a question word that appears nowhere in the readable documents (often filler). */
const UNKNOWN_TERM_WEIGHT = 2.2;
/** A term found in more than this share of readable sections is "ultra common". */
const COMMON_SHARE = 0.3;
const COMMON_PENALTY = 0.35;
const PHRASE_SHARE = 0.12;
const HEADING_ORDER_BOOST = 0.2;
const VECTOR_ORDER_BOOST = 0.25;

export interface SourceSummary {
  doc_id: string;
  title: string;
  version: string;
  sections: { section_id: string; section: string }[];
}

interface Entry {
  chunk: Chunk;
  vector: Float32Array;
  stems: Set<string>;
  bigrams: Set<string>;
  headingStems: Set<string>;
}

interface TermStats {
  sections: number;
  frequency: Map<string, number>;
}

/**
 * In-memory hybrid index. Every read takes the tags the caller may see and applies them inside
 * each step: in the SQL for keywords, before scoring for vectors, and again as a last guard.
 */
export class SearchIndex {
  private readonly db: Database.Database;
  private readonly entries = new Map<string, Entry>();
  private readonly statsByTags = new Map<string, TermStats>();

  constructor(
    chunks: readonly Chunk[],
    private readonly embedder: Embedder = new HashingEmbedder(),
  ) {
    this.db = new Database(":memory:");
    this.db.exec(`
      CREATE VIRTUAL TABLE sections USING fts5(
        heading, body, tag UNINDEXED, chunk_id UNINDEXED,
        tokenize = 'porter unicode61'
      )
    `);
    const insert = this.db.prepare("INSERT INTO sections (heading, body, tag, chunk_id) VALUES (?, ?, ?, ?)");

    for (const chunk of chunks) {
      const heading = `${chunk.title} ${chunk.section}`;
      const searchable = `${heading}\n${chunk.text}`;
      const { stems, bigrams } = vocabulary(searchable);
      insert.run(heading, chunk.text, chunk.tag, chunk.chunkId);
      this.entries.set(chunk.chunkId, {
        chunk,
        vector: this.embedder.embed(searchable),
        stems,
        bigrams,
        headingStems: vocabulary(heading).stems,
      });
    }
  }

  get size(): number {
    return this.entries.size;
  }

  search(query: string, allowedTags: readonly DocTag[], limit = 5): Passage[] {
    const terms = queryTerms(query);
    if (terms.stems.length === 0 || allowedTags.length === 0) return [];
    const allowed = new Set<DocTag>(allowedTags);

    const keywordIds = this.keywordRanking(terms.words, allowedTags);
    const vectorIds = this.vectorRanking(query, allowed);
    const fused = fuseRankings([
      { ids: keywordIds, weight: KEYWORD_WEIGHT },
      { ids: vectorIds.ids, weight: VECTOR_WEIGHT },
    ]).slice(0, CANDIDATES);

    const stats = this.statsFor(allowedTags);
    const weightOf = (term: string): number => this.termWeight(term, stats);
    const totalWeight = terms.stems.reduce((sum, term) => sum + weightOf(term), 0);
    if (totalWeight === 0) return [];

    const scored: { entry: Entry; score: number; order: number }[] = [];
    for (const { id } of fused) {
      const entry = this.entries.get(id);
      if (!entry || !allowed.has(entry.chunk.tag)) continue; // last guard

      const matched = terms.stems.filter((term) => entry.stems.has(term));
      const matchedWeight = matched.reduce((sum, term) => sum + weightOf(term), 0);
      const inHeading = terms.stems.filter((term) => entry.headingStems.has(term));
      const headingWeight = inHeading.reduce((sum, term) => sum + weightOf(term), 0);

      const coverage = matchedWeight / totalWeight;
      const phrase =
        terms.bigrams.length === 0
          ? coverage
          : terms.bigrams.filter((pair) => entry.bigrams.has(pair)).length / terms.bigrams.length;
      const score = Math.min(1, (1 - PHRASE_SHARE) * coverage + PHRASE_SHARE * phrase);
      const order =
        score + HEADING_ORDER_BOOST * (headingWeight / totalWeight) + VECTOR_ORDER_BOOST * (vectorIds.scores.get(id) ?? 0);
      scored.push({ entry, score, order });
    }

    scored.sort((a, b) => b.order - a.order || a.entry.chunk.chunkId.localeCompare(b.entry.chunk.chunkId));
    return scored.slice(0, limit).map(({ entry, score }) => ({ ...entry.chunk, score }));
  }

  getSection(docId: string, sectionId: string, allowedTags: readonly DocTag[]): Chunk | undefined {
    const entry = this.entries.get(`${docId}#${sectionId}`);
    if (!entry || !allowedTags.includes(entry.chunk.tag)) return undefined;
    return entry.chunk;
  }

  listSources(allowedTags: readonly DocTag[]): SourceSummary[] {
    const byDoc = new Map<string, SourceSummary>();
    for (const { chunk } of this.entries.values()) {
      if (!allowedTags.includes(chunk.tag)) continue;
      const summary = byDoc.get(chunk.docId) ?? {
        doc_id: chunk.docId,
        title: chunk.title,
        version: chunk.version,
        sections: [],
      };
      summary.sections.push({ section_id: chunk.sectionId, section: chunk.section });
      byDoc.set(chunk.docId, summary);
    }
    return [...byDoc.values()].sort((a, b) => a.doc_id.localeCompare(b.doc_id));
  }

  /** BM25 over the FTS5 table (heading counts four times a body word), filtered in SQL. */
  private keywordRanking(words: readonly string[], allowedTags: readonly DocTag[]): string[] {
    if (words.length === 0) return [];
    const match = words.map((word) => `"${word}"`).join(" OR ");
    const marks = allowedTags.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT chunk_id FROM sections
         WHERE sections MATCH ? AND tag IN (${marks})
         ORDER BY bm25(sections, 4.0, 1.0)
         LIMIT ${CANDIDATES}`,
      )
      .all(match, ...allowedTags) as { chunk_id: string }[];
    return rows.map((row) => row.chunk_id);
  }

  /** Cosine similarity over hashed vectors. Unreadable chunks are skipped before any scoring. */
  private vectorRanking(query: string, allowed: ReadonlySet<DocTag>): { ids: string[]; scores: Map<string, number> } {
    const queryVector = this.embedder.embed(query);
    const scores = new Map<string, number>();
    for (const [chunkId, entry] of this.entries) {
      if (!allowed.has(entry.chunk.tag)) continue;
      const similarity = cosine(queryVector, entry.vector);
      if (similarity > 0) scores.set(chunkId, similarity);
    }
    const ids = [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, CANDIDATES)
      .map(([chunkId]) => chunkId);
    return { ids, scores };
  }

  private termWeight(term: string, stats: TermStats): number {
    const frequency = stats.frequency.get(term) ?? 0;
    if (frequency === 0) return UNKNOWN_TERM_WEIGHT;
    const idf = Math.log(1 + (stats.sections - frequency + 0.5) / (frequency + 0.5));
    return frequency / stats.sections > COMMON_SHARE ? idf * COMMON_PENALTY : idf;
  }

  /** Document frequencies over the sections these tags can read; cached per tag set. */
  private statsFor(allowedTags: readonly DocTag[]): TermStats {
    const key = [...allowedTags].sort().join(",");
    const cached = this.statsByTags.get(key);
    if (cached) return cached;

    const frequency = new Map<string, number>();
    let sections = 0;
    for (const entry of this.entries.values()) {
      if (!allowedTags.includes(entry.chunk.tag)) continue;
      sections += 1;
      for (const term of entry.stems) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    }
    const stats = { sections, frequency };
    this.statsByTags.set(key, stats);
    return stats;
  }
}
