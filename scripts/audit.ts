import { openAccessDatabase } from "../src/access/database.js";
import { AuditLog } from "../src/audit/auditLog.js";
import { loadConfig, loadDotEnv } from "../src/config.js";

// Usage: npm run audit -- [count]
loadDotEnv();
const count = Number(process.argv[2] ?? 20);
const log = new AuditLog(openAccessDatabase(loadConfig().dbPath));

for (const row of log.recent(Number.isInteger(count) && count > 0 ? count : 20).reverse()) {
  console.log(`${row.ts}  ${row.key_id}  ${row.team.padEnd(11)} ${row.tool.padEnd(13)} ${row.outcome.padEnd(24)} ${row.query}`);
}
