import { isDocTag, type DocTag } from "../types.js";

export interface DocumentMeta {
  docId: string;
  title: string;
  /** The `team` field of the front matter: who may read the document. */
  tag: DocTag;
  date: string;
  version: string;
}

export class DocumentFormatError extends Error {}

const FRONT_MATTER = /^---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^\d+(?:\.\d+)*$/;
const DOC_ID = /^[a-z0-9][a-z0-9-]*$/;

function unquote(value: string): string {
  const match = /^(["'])(.*)\1$/.exec(value);
  return match ? (match[2] ?? "") : value;
}

/** Parses the flat `key: value` front matter block and returns it with the Markdown body. */
export function parseDocument(raw: string, source: string): { meta: DocumentMeta; body: string } {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = FRONT_MATTER.exec(text);
  if (!match) throw new DocumentFormatError(`${source}: front matter block is missing`);

  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split("\n")) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon < 1) throw new DocumentFormatError(`${source}: cannot read front matter line "${line}"`);
    fields.set(line.slice(0, colon).trim(), unquote(line.slice(colon + 1).trim()));
  }

  const field = (key: string): string => {
    const value = fields.get(key);
    if (!value) throw new DocumentFormatError(`${source}: front matter field "${key}" is required`);
    return value;
  };

  const team = field("team");
  if (!isDocTag(team)) throw new DocumentFormatError(`${source}: unknown team "${team}"`);
  const docId = field("doc_id");
  if (!DOC_ID.test(docId)) throw new DocumentFormatError(`${source}: doc_id "${docId}" is not a valid slug`);
  const date = field("date");
  if (!DATE.test(date)) throw new DocumentFormatError(`${source}: date "${date}" must look like YYYY-MM-DD`);
  const version = field("version");
  if (!VERSION.test(version)) throw new DocumentFormatError(`${source}: version "${version}" must be numeric like 2.0`);

  return { meta: { docId, title: field("title"), tag: team, date, version }, body: match[2] ?? "" };
}

/** Orders dotted numeric versions: "10.0" > "2.1" > "2". Returns <0, 0 or >0. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
