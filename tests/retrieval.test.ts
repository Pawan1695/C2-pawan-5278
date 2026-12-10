import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readableTags } from "../src/access/teams.js";
import { loadDocuments } from "../src/ingest/loader.js";
import { cosine, HashingEmbedder } from "../src/retrieval/embedder.js";
import { fuseRankings } from "../src/retrieval/fusion.js";
import { SearchIndex } from "../src/retrieval/searchIndex.js";
import { queryTerms, stem, tokenize } from "../src/retrieval/text.js";
import { TEAMS } from "../src/types.js";
import { loadQuestions } from "../eval/common.js";

const documents = loadDocuments("data/documents");
const chunks = documents.flatMap((document) => document.chunks);
const index = new SearchIndex(chunks);

describe("text helpers", () => {
  it("tokenizes words and removes thousands separators", () => {
    assert.deepEqual(tokenize("Pay is 7,500 dollars, net-45."), ["pay", "is", "7500", "dollars", "net", "45"]);
  });

  it("stems related word forms to the same stem", () => {
    assert.equal(stem("reimburse"), stem("reimbursed"));
    assert.equal(stem("reimbursement"), stem("reimburse"));
    assert.equal(stem("approvals"), stem("approval"));
    assert.equal(stem("policies"), stem("policy"));
  });

  it("drops stop words from query terms and builds bigrams in order", () => {
    const terms = queryTerms("How many days of annual leave do I get?");
    assert.deepEqual(terms.words, ["days", "annual", "leave"]);
    assert.deepEqual(terms.bigrams, [`${stem("days")} ${stem("annual")}`, `${stem("annual")} ${stem("leave")}`]);
  });
});

describe("embedder and fusion", () => {
  const embedder = new HashingEmbedder();

  it("returns unit-length vectors and zero vectors for empty text", () => {
    const vector = embedder.embed("annual leave entitlement");
    assert.ok(Math.abs(cosine(vector, vector) - 1) < 1e-5);
    assert.equal(cosine(embedder.embed(""), vector), 0);
  });

  it("puts word forms closer together than unrelated words", () => {
    const base = embedder.embed("reimbursement of expenses");
    assert.ok(cosine(base, embedder.embed("reimbursed expense")) > cosine(base, embedder.embed("parental caregiver")));
  });

  it("fuses rankings by rank position and weight", () => {
    const fused = fuseRankings([
      { ids: ["a", "b", "c"], weight: 1 },
      { ids: ["b", "a"], weight: 1 },
    ]);
    assert.deepEqual(fused.map((item) => item.id), ["a", "b", "c"]);
    const weighted = fuseRankings([
      { ids: ["a", "b"], weight: 1 },
      { ids: ["b", "a"], weight: 3 },
    ]);
    assert.equal(weighted[0]?.id, "b");
  });
});

describe("search and access", () => {
  it("finds the right section for a plain question", () => {
    const [top] = index.search("How many sick days do I get each year?", readableTags("hr"), 5);
    assert.equal(top?.docId, "hr-leave-policy");
    assert.equal(top?.sectionId, "sick-leave-entitlement");
  });

  it("returns at most the requested number of passages, scored between 0 and 1", () => {
    const results = index.search("leave", readableTags("hr"), 5);
    assert.ok(results.length > 0 && results.length <= 5);
    for (const passage of results) assert.ok(passage.score >= 0 && passage.score <= 1);
  });

  it("never returns the superseded version of a document", () => {
    const results = index.search("how many days of annual leave", readableTags("hr"), 5);
    assert.ok(results.every((passage) => passage.version !== "1.0" || passage.docId !== "hr-leave-policy"));
    assert.ok(results.every((passage) => !/20 days of paid annual leave/.test(passage.text)));
  });

  it("hides HR documents from every other team, whatever the wording", () => {
    for (const team of ["finance", "engineering", "general"] as const) {
      for (const query of ["salary band level 4", "annual bonus target", "parental leave weeks", "compensation bands"]) {
        const results = index.search(query, readableTags(team), 5);
        assert.ok(results.every((passage) => passage.tag !== "hr"), `${team} saw an hr section for "${query}"`);
      }
    }
  });

  it("returns nothing when the team has no readable tags", () => {
    assert.deepEqual(index.search("annual leave", [], 5), []);
  });

  it("never returns a chunk outside the caller's tags for any eval question and any team", () => {
    const tagOf = new Map(chunks.map((chunk) => [chunk.chunkId, chunk.tag]));
    for (const { question } of loadQuestions()) {
      for (const team of TEAMS) {
        const allowed = readableTags(team);
        for (const passage of index.search(question, allowed, 5)) {
          assert.ok(allowed.includes(tagOf.get(passage.chunkId)!), `${team} got ${passage.chunkId}`);
        }
      }
    }
  });

  it("scores an unrelated question far below the default threshold", () => {
    const best = index.search("Who won the cricket world cup?", readableTags("general"), 5)[0];
    assert.ok((best?.score ?? 0) < 0.4);
  });

  it("treats restricted and missing sections the same in getSection", () => {
    const restricted = index.getSection("hr-compensation-bands", "variable-pay-annual-bonus", readableTags("general"));
    const missing = index.getSection("no-such-doc", "no-such-section", readableTags("general"));
    assert.equal(restricted, undefined);
    assert.equal(missing, undefined);
    assert.ok(index.getSection("hr-compensation-bands", "variable-pay-annual-bonus", readableTags("hr")));
  });

  it("lists only readable sources, once per document", () => {
    const general = index.listSources(readableTags("general")).map((source) => source.doc_id);
    assert.deepEqual(general, ["general-company-handbook", "general-it-security-basics"]);
    const hr = index.listSources(readableTags("hr"));
    assert.equal(hr.filter((source) => source.doc_id === "hr-leave-policy").length, 1);
    assert.equal(hr.find((source) => source.doc_id === "hr-leave-policy")?.version, "2.0");
  });

  it("keeps IDF statistics separate per tag set", () => {
    const hrFirst = index.search("bonus", readableTags("hr"), 1)[0]?.score ?? 0;
    index.search("bonus", readableTags("general"), 1);
    const hrAgain = index.search("bonus", readableTags("hr"), 1)[0]?.score ?? 0;
    assert.equal(hrFirst, hrAgain);
  });
});
