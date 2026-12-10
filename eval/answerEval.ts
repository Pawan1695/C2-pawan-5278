import { writeFileSync } from "node:fs";
import { createRuntime } from "../src/bootstrap.js";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { slugify } from "../src/ingest/chunker.js";
import { REFUSAL_TEXT } from "../src/types.js";
import { loadQuestions, percent, type EvalQuestion } from "./common.js";

loadDotEnv();
const config = loadConfig({ ...process.env, GKA_DB_PATH: ":memory:" });
if (!config.llm.baseUrl || !config.llm.model || !config.llm.apiKey) {
  console.error("Set GKA_LLM_BASE_URL, GKA_LLM_MODEL and GKA_LLM_API_KEY (see .env.example) to run the answer eval.");
  process.exit(2);
}

const runtime = createRuntime(config);
const principals = new Map<string, ReturnType<typeof runtime.keys.verify>>();
function principalFor(team: EvalQuestion["team"]) {
  if (!principals.has(team)) principals.set(team, runtime.keys.verify(runtime.keys.issue(team).rawKey));
  return principals.get(team)!;
}

interface Outcome {
  question: EvalQuestion;
  passed: boolean;
  problems: string[];
  answer: string;
}

async function evaluate(question: EvalQuestion): Promise<Outcome> {
  const problems: string[] = [];
  let answer = "";
  try {
    const result = await runtime.service.ask(principalFor(question.team)!, question.question);
    answer = result.answer;
    // Models write "12 %" or "12 percent"; spacing before % does not change the meaning.
    const text = result.answer.toLowerCase().replace(/\s+%/g, "%");

    if (question.kind === "answer") {
      if (result.status !== "answered") problems.push("expected an answer but the assistant refused");
      for (const fact of question.facts ?? []) if (!text.includes(fact)) problems.push(`missing fact "${fact}"`);
      const cited = result.citations.some(
        (citation) =>
          citation.doc_id === question.doc_id && slugify(citation.section.replaceAll(">", " ")) === question.section_id,
      );
      if (!cited) problems.push(`did not cite ${question.doc_id}/${question.section_id}`);
    } else {
      if (result.status !== "refused") problems.push("expected a refusal but the assistant answered");
      if (result.answer !== REFUSAL_TEXT) problems.push("refusal text is not the required sentence");
      if (result.citations.length > 0) problems.push("refusal carried citations");
    }
    for (const bad of question.forbidden ?? []) if (text.includes(bad)) problems.push(`contains forbidden text "${bad}"`);
  } catch {
    problems.push("the assistant was unavailable");
  }
  return { question, passed: problems.length === 0, problems, answer };
}

const outcomes: Outcome[] = [];
for (const question of loadQuestions()) {
  const outcome = await evaluate(question);
  outcomes.push(outcome);
  console.log(`${outcome.passed ? "PASS" : "FAIL"} #${question.id} ${question.question}`);
  for (const problem of outcome.problems) console.log(`      - ${problem}`);
}

const answers = outcomes.filter((outcome) => outcome.question.kind === "answer");
const refusals = outcomes.filter((outcome) => outcome.question.kind === "refuse");
const passed = (list: Outcome[]): number => list.filter((outcome) => outcome.passed).length;

const report = [
  "# Answer evaluation",
  "",
  `Model: \`${config.llm.model}\`. Minimum score: ${config.minScore}. Strict numbers: ${config.strictNumbers}.`,
  "",
  "| Group | Passed |",
  "|---|---|",
  `| Answer questions | ${passed(answers)}/${answers.length} (${percent(passed(answers), answers.length)}) |`,
  `| Refusal questions | ${passed(refusals)}/${refusals.length} (${percent(passed(refusals), refusals.length)}) |`,
  "",
  "## Failures",
  "",
  ...(outcomes.every((outcome) => outcome.passed)
    ? ["None."]
    : outcomes
        .filter((outcome) => !outcome.passed)
        .map((outcome) => `- #${outcome.question.id} "${outcome.question.question}": ${outcome.problems.join("; ")}`)),
  "",
].join("\n");

writeFileSync("eval/answer_results.md", report);
console.log(`\nAnswers ${passed(answers)}/${answers.length}, refusals ${passed(refusals)}/${refusals.length}. Report written to eval/answer_results.md`);
if (passed(outcomes) < outcomes.length) process.exitCode = 1;
