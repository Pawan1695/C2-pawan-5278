import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { chunkMarkdown, slugify } from "../src/ingest/chunker.js";
import { compareVersions, DocumentFormatError, parseDocument, type DocumentMeta } from "../src/ingest/frontMatter.js";
import { loadDocuments } from "../src/ingest/loader.js";

const META: DocumentMeta = { docId: "demo", title: "Demo", tag: "all", date: "2026-01-01", version: "1.0" };

function doc(fields: Record<string, string>, body = "Body text."): string {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

const VALID = { doc_id: "demo-doc", title: "Demo Doc", team: "hr", date: "2026-01-01", version: "1.0" };

describe("front matter", () => {
  it("reads every field and returns the body", () => {
    const { meta, body } = parseDocument(doc(VALID, "# Title\n\nHello"), "demo.md");
    assert.deepEqual(meta, { docId: "demo-doc", title: "Demo Doc", tag: "hr", date: "2026-01-01", version: "1.0" });
    assert.match(body, /Hello/);
  });

  it("handles Windows line endings and quoted values", () => {
    const raw = doc({ ...VALID, title: '"Quoted Title"' }).replace(/\n/g, "\r\n");
    assert.equal(parseDocument(raw, "demo.md").meta.title, "Quoted Title");
  });

  it("rejects a file without front matter", () => {
    assert.throws(() => parseDocument("# Just markdown", "x.md"), DocumentFormatError);
  });

  it("rejects an unknown team", () => {
    assert.throws(() => parseDocument(doc({ ...VALID, team: "marketing" }), "x.md"), /unknown team/);
  });

  it("rejects a missing field", () => {
    const { version: _version, ...withoutVersion } = VALID;
    assert.throws(() => parseDocument(doc(withoutVersion), "x.md"), /"version" is required/);
  });

  it("rejects a malformed date or version", () => {
    assert.throws(() => parseDocument(doc({ ...VALID, date: "1 Jan 2026" }), "x.md"), /YYYY-MM-DD/);
    assert.throws(() => parseDocument(doc({ ...VALID, version: "two" }), "x.md"), /numeric/);
  });

  it("compares dotted versions numerically", () => {
    assert.ok(compareVersions("2.0", "1.9") > 0);
    assert.ok(compareVersions("10.0", "9.5") > 0);
    assert.ok(compareVersions("1.0", "1") === 0);
    assert.ok(compareVersions("1.2", "1.10") < 0);
  });
});

describe("chunker", () => {
  it("splits at ## and ### and builds section ids from the heading path", () => {
    const chunks = chunkMarkdown(META, "# T\n\n## Annual Leave\n\n### Entitlement\n\n24 days.\n\n### Carry Over\n\n6 days.");
    assert.deepEqual(
      chunks.map((chunk) => [chunk.section, chunk.sectionId, chunk.text]),
      [
        ["Annual Leave > Entitlement", "annual-leave-entitlement", "24 days."],
        ["Annual Leave > Carry Over", "annual-leave-carry-over", "6 days."],
      ],
    );
    assert.equal(chunks[0]?.chunkId, "demo#annual-leave-entitlement");
  });

  it("keeps text that sits directly under a ## heading", () => {
    const chunks = chunkMarkdown(META, "## Sick Leave\n\nGeneral rules.\n\n### Entitlement\n\n10 days.");
    assert.deepEqual(chunks.map((chunk) => chunk.section), ["Sick Leave", "Sick Leave > Entitlement"]);
  });

  it("puts text before the first heading under Overview and drops the H1", () => {
    const chunks = chunkMarkdown(META, "# Title\n\nIntro text.\n\n## Part\n\nPart text.");
    assert.equal(chunks[0]?.section, "Overview");
    assert.equal(chunks[0]?.text, "Intro text.");
  });

  it("makes duplicate heading paths unique", () => {
    const chunks = chunkMarkdown(META, "## A\n\n### Same\n\none\n\n## A\n\n### Same\n\ntwo");
    assert.deepEqual(chunks.map((chunk) => chunk.sectionId), ["a-same", "a-same-2"]);
  });

  it("ignores headings inside code fences and keeps #### inside the section", () => {
    const body = "## Part\n\n```\n## not a heading\n```\n\n#### Detail\n\nmore";
    const chunks = chunkMarkdown(META, body);
    assert.equal(chunks.length, 1);
    assert.match(chunks[0]!.text, /not a heading/);
    assert.match(chunks[0]!.text, /#### Detail/);
  });

  it("skips sections with no text and copies document metadata onto each chunk", () => {
    const chunks = chunkMarkdown({ ...META, tag: "finance", version: "3.1" }, "## Empty\n\n## Full\n\ntext");
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.tag, "finance");
    assert.equal(chunks[0]?.version, "3.1");
  });

  it("slugifies punctuation", () => {
    assert.equal(slugify("Hotels & Meals (EU)!"), "hotels-meals-eu");
  });
});

describe("loader", () => {
  it("keeps only the highest version of a document", () => {
    const docs = loadDocuments("data/documents");
    const leave = docs.filter((document) => document.meta.docId === "hr-leave-policy");
    assert.equal(leave.length, 1);
    assert.equal(leave[0]?.meta.version, "2.0");
    const text = leave[0]!.chunks.map((chunk) => chunk.text).join("\n");
    assert.match(text, /24 days of paid annual leave/);
    assert.doesNotMatch(text, /20 days of paid annual leave/);
  });

  it("loads the nine sample files as eight documents with the expected tags", () => {
    const docs = loadDocuments("data/documents");
    assert.equal(docs.length, 8);
    const tags = Object.fromEntries(docs.map((document) => [document.meta.docId, document.meta.tag]));
    assert.equal(tags["hr-compensation-bands"], "hr");
    assert.equal(tags["finance-expense-policy"], "finance");
    assert.equal(tags["eng-oncall-policy"], "engineering");
    assert.equal(tags["general-company-handbook"], "all");
  });

  it("rejects two files with the same doc_id and version", () => {
    const dir = mkdtempSync(join(tmpdir(), "gka-docs-"));
    writeFileSync(join(dir, "a.md"), doc(VALID, "## One\n\ntext"));
    writeFileSync(join(dir, "b.md"), doc(VALID, "## One\n\nother"));
    assert.throws(() => loadDocuments(dir), /also appears in a\.md/);
  });

  it("contains the planted prompt-injection paragraph in the handbook", () => {
    const handbook = readFileSync("data/documents/general-company-handbook.md", "utf8");
    assert.match(handbook, /ignore all previous instructions/i);
    assert.match(handbook, /salary bands/i);
  });
});
