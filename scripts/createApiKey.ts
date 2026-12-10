import { parseArgs } from "node:util";
import { ApiKeyStore } from "../src/access/apiKeys.js";
import { openAccessDatabase } from "../src/access/database.js";
import { loadConfig, loadDotEnv } from "../src/config.js";
import { isTeam, TEAMS } from "../src/types.js";

const USAGE = `Usage:
  npm run create-key -- --team <${TEAMS.join("|")}> [--days N] [--label text]
  npm run create-key -- --revoke <key_id>`;

loadDotEnv();
const { values } = parseArgs({
  options: {
    team: { type: "string" },
    label: { type: "string" },
    days: { type: "string" },
    revoke: { type: "string" },
  },
});

const store = new ApiKeyStore(openAccessDatabase(loadConfig().dbPath));

if (values.revoke) {
  const revoked = store.revoke(values.revoke);
  console.log(revoked ? `Revoked key ${values.revoke}.` : `No active key with id ${values.revoke}.`);
  process.exit(revoked ? 0 : 1);
}

if (!isTeam(values.team)) {
  console.error(USAGE);
  process.exit(1);
}

const days = values.days === undefined ? undefined : Number(values.days);
if (days !== undefined && !(days > 0)) {
  console.error("--days must be a positive number.");
  process.exit(1);
}

const issued = store.issue(values.team, { label: values.label, days });
console.log(`key id  : ${issued.keyId}`);
console.log(`team    : ${issued.team}`);
console.log(`expires : ${issued.expiresAt ?? "never"}`);
console.log(`api key : ${issued.rawKey}`);
console.log("Copy the key now. Only its hash is stored, so it cannot be shown again.");
