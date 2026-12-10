import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Chunk } from "../types.js";
import { chunkMarkdown } from "./chunker.js";
import { compareVersions, DocumentFormatError, parseDocument, type DocumentMeta } from "./frontMatter.js";

export interface LoadedDocument {
  meta: DocumentMeta;
  chunks: Chunk[];
}

/**
 * Reads every Markdown file in `dir`. When several files share a doc_id only the highest
 * version survives, so a superseded policy can never be searched or cited.
 */
export function loadDocuments(dir: string): LoadedDocument[] {
  const names = readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".md"))
    .sort();

  const newest = new Map<string, { meta: DocumentMeta; body: string; source: string }>();
  for (const name of names) {
    const { meta, body } = parseDocument(readFileSync(join(dir, name), "utf8"), name);
    const current = newest.get(meta.docId);
    if (current) {
      const order = compareVersions(meta.version, current.meta.version);
      if (order === 0) {
        throw new DocumentFormatError(`${name}: doc_id "${meta.docId}" version ${meta.version} also appears in ${current.source}`);
      }
      if (order < 0) continue;
    }
    newest.set(meta.docId, { meta, body, source: name });
  }

  return [...newest.values()]
    .sort((a, b) => a.meta.docId.localeCompare(b.meta.docId))
    .map(({ meta, body }) => ({ meta, chunks: chunkMarkdown(meta, body) }));
}
