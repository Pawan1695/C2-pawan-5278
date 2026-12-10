import type { Chunk } from "../types.js";
import type { DocumentMeta } from "./frontMatter.js";

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^\s*(```|~~~)/;
/** Headings at these levels start a new section. Deeper headings stay inside the section text. */
const SECTION_LEVELS = new Set([2, 3]);

interface Block {
  path: string[];
  lines: string[];
}

/**
 * Splits a Markdown body into sections at `##` and `###` headings. The heading path becomes the
 * citation label ("Annual Leave > Entitlement") and its slug becomes the stable section id.
 * Text before the first heading is kept under "Overview". Headings in code fences are ignored.
 */
export function chunkMarkdown(meta: DocumentMeta, body: string): Chunk[] {
  const blocks: Block[] = [{ path: ["Overview"], lines: [] }];
  const trail: string[] = [];
  let insideFence = false;

  for (const line of body.split("\n")) {
    if (FENCE.test(line)) insideFence = !insideFence;
    const heading = insideFence ? null : HEADING.exec(line);
    const level = heading?.[1]?.length ?? 0;
    const label = heading?.[2]?.trim() ?? "";

    if (heading && level === 1) continue; // the title comes from the front matter
    if (heading && SECTION_LEVELS.has(level)) {
      trail.length = level - 2;
      trail[level - 2] = label;
      blocks.push({ path: trail.filter((part) => part !== ""), lines: [] });
      continue;
    }
    blocks[blocks.length - 1]!.lines.push(line);
  }

  const taken = new Set<string>();
  const chunks: Chunk[] = [];
  for (const block of blocks) {
    const text = block.lines.join("\n").trim();
    if (text === "") continue;

    const stem = slugify(block.path.join(" ")) || "overview";
    let sectionId = stem;
    for (let copy = 2; taken.has(sectionId); copy += 1) sectionId = `${stem}-${copy}`;
    taken.add(sectionId);

    chunks.push({
      chunkId: `${meta.docId}#${sectionId}`,
      docId: meta.docId,
      title: meta.title,
      version: meta.version,
      tag: meta.tag,
      section: block.path.join(" > "),
      sectionId,
      text,
    });
  }
  return chunks;
}
