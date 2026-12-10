import { createRuntime } from "../src/bootstrap.js";
import { loadConfig, loadDotEnv } from "../src/config.js";

// Usage: GKA_API_KEY=gka_... npm run ask -- "How many sick days do I get?"
loadDotEnv();
const question = process.argv.slice(2).join(" ").trim();
if (!question) {
  console.error('Usage: GKA_API_KEY=gka_... npm run ask -- "your question"');
  process.exit(1);
}

const runtime = createRuntime(loadConfig());
const principal = runtime.keys.verify(process.env.GKA_API_KEY);
if (!principal) {
  console.error("GKA_API_KEY is missing, unknown, revoked or expired.");
  process.exit(1);
}

try {
  const result = await runtime.service.ask(principal, question);
  console.log(result.answer);
  result.citations.forEach((citation, index) => {
    console.log(`  [${index + 1}] ${citation.title} v${citation.version} - ${citation.section} (${citation.doc_id})`);
  });
} catch {
  console.error("The assistant is unavailable.");
  process.exit(1);
}
