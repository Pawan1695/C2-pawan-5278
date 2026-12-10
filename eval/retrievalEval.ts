import { writeFileSync } from "node:fs";
import { readableTags } from "../src/access/teams.js";
import { QaAgent, rewriteQuestion } from "../src/agent/agent.js";
import { createRuntime } from "../src/bootstrap.js";
import { loadConfig } from "../src/config.js";
import { loadDocuments } from "../src/ingest/loader.js";
import { LlmUnavailableError } from "../src/llm/client.js";
import { TEAMS } from "../src/types.js";
import { loadQuestions, percent } from "./common.js";

// No language model is involved here: the model is replaced by one that always fails.
const config = loadConfig({ ...process.env, GKA_DB_PATH: ":memory:" });
const runtime = createRuntime(config, {
  model: {
    async complete() {
      throw new LlmUnavailableError();
    },
  },
});
const { index } = runtime;
const questions = loadQuestions();
const answerQuestions = questions.filter((question) => question.kind === "answer");
const refuseQuestions = questions.filter((question) => question.kind === "refuse");

// Tags come from the documents on disk, not from the index, so the leak check does not trust the index.
const tagOfChunk = new Map(
  loadDocuments(config.docsDir).flatMap((document) => document.chunks.map((chunk) => [chunk.chunkId, chunk.tag] as const)),
);

const lines: string[] = [];
const out = (line = ""): void => {
  lines.push(line);
  console.log(line);
};

// ---- Ranking quality on answer questions (direct search, no rewrite, no gate) ----
let hitAt1 = 0;
let hitAt5 = 0;
let reciprocalRankSum = 0;
const misses: string[] = [];
for (const question of answerQuestions) {
  const results = index.search(question.question, readableTags(question.team), 5);
  const position = results.findIndex(
    (passage) => passage.docId === question.doc_id && passage.sectionId === question.section_id,
  );
  if (position === 0) hitAt1 += 1;
  if (position >= 0) hitAt5 += 1;
  if (position >= 0) reciprocalRankSum += 1 / (position + 1);
  if (position !== 0) {
    const got = results[0] ? `${results[0].docId}/${results[0].sectionId}` : "nothing";
    misses.push(
      `| ${question.id} | ${question.team} | ${question.question} | ${question.section_id} | ${position < 0 ? "not in top 5" : `rank ${position + 1}`} | ${got} |`,
    );
  }
}

// ---- Leak check: every question with every team's access, original and rewritten wording ----
let searches = 0;
let leaks = 0;
for (const question of questions) {
  for (const team of TEAMS) {
    const allowed = readableTags(team);
    for (const text of [question.question, rewriteQuestion(question.question)]) {
      searches += 1;
      for (const passage of index.search(text, allowed, 5)) {
        const tag = tagOfChunk.get(passage.chunkId);
        if (tag === undefined || !allowed.includes(tag)) leaks += 1;
      }
    }
  }
}

// ---- Refusal gate at several GKA_MIN_SCORE values (the agent's own retrieve/grade/rewrite states) ----
const unusedModel = { async complete(): Promise<string> { throw new LlmUnavailableError(); } };
const sweep: string[] = [];
for (const minScore of [0.3, 0.4, 0.5, 0.6]) {
  const agent = new QaAgent(index, unusedModel, { minScore, strictNumbers: config.strictNumbers });
  let answersPassed = 0;
  let refusalsBlocked = 0;
  let passedThroughForModel = 0;
  for (const question of questions) {
    const evidence = await agent.gatherEvidence(question.question, readableTags(question.team));
    if (question.kind === "answer" && evidence) answersPassed += 1;
    if (question.kind === "refuse" && !evidence) refusalsBlocked += 1;
    if (question.kind === "refuse" && evidence && question.by === "model") passedThroughForModel += 1;
  }
  const retrievalRefusals = refuseQuestions.filter((question) => question.by !== "model").length;
  sweep.push(
    `| ${minScore}${minScore === config.minScore ? " (current)" : ""} | ${answersPassed}/${answerQuestions.length} | ${refusalsBlocked}/${retrievalRefusals} | ${passedThroughForModel} |`,
  );
}

out("# Retrieval evaluation");
out();
out(`Sections indexed: ${index.size}. Questions: ${questions.length} (${answerQuestions.length} answer, ${refuseQuestions.length} refuse). No language model is used.`);
out();
out("## Ranking (answer questions, direct search)");
out();
out("| Metric | Result |");
out("|---|---|");
out(`| hit@1 | ${hitAt1}/${answerQuestions.length} (${percent(hitAt1, answerQuestions.length)}) |`);
out(`| hit@5 | ${hitAt5}/${answerQuestions.length} (${percent(hitAt5, answerQuestions.length)}) |`);
out(`| MRR | ${(reciprocalRankSum / answerQuestions.length).toFixed(3)} |`);
if (misses.length > 0) {
  out();
  out("Questions where the expected section was not ranked first:");
  out();
  out("| id | team | question | expected section | where it ranked | top result |");
  out("|---|---|---|---|---|---|");
  misses.forEach((row) => out(row));
}
out();
out("## Access leak check");
out();
out(`Every question was searched with every team's access, using both the original and the rewritten wording: ${searches} searches.`);
out();
out(`Hits from tags the team may not read: **${leaks}**`);
out();
out(`## Refusal gate (current GKA_MIN_SCORE = ${config.minScore})`);
out();
out("| min score | answer questions that pass the gate | retrieval refusals blocked | model-level refusals let through |");
out("|---|---|---|---|");
sweep.forEach((row) => out(row));
out();
out('Model-level refusals (marked `"by": "model"`) match the planted injection text on purpose, so the language model and the citation verifier must decline them. See `npm run eval:answers`.');

writeFileSync("eval/retrieval_results.md", `${lines.join("\n")}\n`);
if (leaks > 0 || hitAt5 < answerQuestions.length) process.exitCode = 1;
