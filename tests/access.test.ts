import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiKeyStore, hashKey } from "../src/access/apiKeys.js";
import { authenticate } from "../src/access/authenticate.js";
import { openAccessDatabase } from "../src/access/database.js";
import { RateLimiter } from "../src/access/rateLimiter.js";
import { canRead, readableTags } from "../src/access/teams.js";
import { AuditLog } from "../src/audit/auditLog.js";
import { DOC_TAGS, TEAMS } from "../src/types.js";

function freshStore(clock: () => Date = () => new Date()) {
  const db = openAccessDatabase(":memory:");
  return { db, store: new ApiKeyStore(db, clock) };
}

describe("team access matrix", () => {
  it("matches the specification exactly", () => {
    assert.deepEqual(readableTags("hr"), ["hr", "all"]);
    assert.deepEqual(readableTags("finance"), ["finance", "all"]);
    assert.deepEqual(readableTags("engineering"), ["engineering", "all"]);
    assert.deepEqual(readableTags("general"), ["all"]);
  });

  it("lets every team read tag all and only its own tag besides", () => {
    for (const team of TEAMS) {
      assert.ok(canRead(team, "all"));
      const own = DOC_TAGS.filter((tag) => tag !== "all" && canRead(team, tag));
      assert.deepEqual(own, team === "general" ? [] : [team]);
    }
  });
});

describe("api keys", () => {
  it("issues a gka_ key, stores only its SHA-256 hash and shows the id as a hash prefix", () => {
    const { db, store } = freshStore();
    const issued = store.issue("finance", { label: "ci" });
    assert.match(issued.rawKey, /^gka_[A-Za-z0-9_-]{40,}$/);
    assert.equal(issued.keyId, hashKey(issued.rawKey).slice(0, 10));

    const stored = JSON.stringify(db.prepare("SELECT * FROM api_keys").all());
    assert.ok(!stored.includes(issued.rawKey));
    assert.ok(stored.includes(hashKey(issued.rawKey)));
  });

  it("verifies a good key and returns the team from the database", () => {
    const { store } = freshStore();
    const issued = store.issue("engineering");
    assert.deepEqual(store.verify(issued.rawKey), { keyId: issued.keyId, team: "engineering" });
  });

  it("returns null for missing, malformed and unknown keys", () => {
    const { store } = freshStore();
    store.issue("hr");
    for (const bad of [undefined, null, "", "hello", "gka_", `gka_${"x".repeat(200)}`, "gka_notarealkey"]) {
      assert.equal(store.verify(bad), null);
    }
  });

  it("stops accepting a key once it is revoked, and reports a second revoke as a no-op", () => {
    const { store } = freshStore();
    const issued = store.issue("hr");
    assert.equal(store.revoke(issued.keyId), true);
    assert.equal(store.verify(issued.rawKey), null);
    assert.equal(store.revoke(issued.keyId), false);
    assert.equal(store.revoke("doesnotexist"), false);
  });

  it("expires a key after the requested number of days", () => {
    let now = new Date("2026-06-01T00:00:00Z");
    const { store } = freshStore(() => now);
    const issued = store.issue("general", { days: 2 });
    assert.equal(issued.expiresAt, "2026-06-03T00:00:00.000Z");
    assert.ok(store.verify(issued.rawKey));
    now = new Date("2026-06-02T23:59:59Z");
    assert.ok(store.verify(issued.rawKey));
    now = new Date("2026-06-03T00:00:00Z");
    assert.equal(store.verify(issued.rawKey), null);
  });

  it("rejects an unknown team or a non-positive lifetime when issuing", () => {
    const { store } = freshStore();
    assert.throws(() => store.issue("marketing" as never));
    assert.throws(() => store.issue("hr", { days: 0 }), /positive/);
    assert.throws(() => store.issue("hr", { days: -3 }), /positive/);
  });
});

describe("rate limiter", () => {
  it("allows the limit within a window and blocks the next call", () => {
    const limiter = new RateLimiter(3, 60_000, () => 1_000);
    assert.deepEqual([1, 2, 3, 4].map(() => limiter.tryAcquire("k")), [true, true, true, false]);
  });

  it("slides: old calls fall out of the window one at a time", () => {
    let now = 0;
    const limiter = new RateLimiter(2, 60_000, () => now);
    assert.ok(limiter.tryAcquire("k")); // t=0
    now = 30_000;
    assert.ok(limiter.tryAcquire("k")); // t=30s
    now = 59_000;
    assert.equal(limiter.tryAcquire("k"), false);
    now = 60_001; // the t=0 call has expired, the t=30s call has not
    assert.ok(limiter.tryAcquire("k"));
    assert.equal(limiter.tryAcquire("k"), false);
  });

  it("does not count rejected calls and keeps keys independent", () => {
    let now = 0;
    const limiter = new RateLimiter(1, 1_000, () => now);
    assert.ok(limiter.tryAcquire("a"));
    for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(limiter.tryAcquire("a"), false);
    assert.ok(limiter.tryAcquire("b"));
    now = 1_001;
    assert.ok(limiter.tryAcquire("a"));
  });
});

describe("shared authentication gate", () => {
  it("answers 401 for a bad key and 429 once the limit is hit", () => {
    const { store } = freshStore();
    const limiter = new RateLimiter(1);
    const { rawKey } = store.issue("hr");

    assert.deepEqual(authenticate(store, limiter, undefined), { ok: false, status: 401, detail: "Unauthorized" });
    assert.deepEqual(authenticate(store, limiter, ["a", "b"]), { ok: false, status: 401, detail: "Unauthorized" });
    assert.equal(authenticate(store, limiter, rawKey).ok, true);
    assert.deepEqual(authenticate(store, limiter, rawKey), { ok: false, status: 429, detail: "Too many requests" });
  });

  it("does not spend rate-limit budget on unauthenticated requests", () => {
    const { store } = freshStore();
    const limiter = new RateLimiter(1);
    const { rawKey } = store.issue("hr");
    for (let attempt = 0; attempt < 10; attempt += 1) authenticate(store, limiter, "gka_wrong");
    assert.equal(authenticate(store, limiter, rawKey).ok, true);
  });
});

describe("audit log", () => {
  it("records timestamp, key id, team, tool, query and outcome", () => {
    const { db } = freshStore();
    const audit = new AuditLog(db, () => new Date("2026-05-01T10:00:00Z"));
    audit.record({ keyId: "abc123def0", team: "hr" }, "ask", "How many sick days?", "answered");
    assert.deepEqual(audit.recent(1), [
      { id: 1, ts: "2026-05-01T10:00:00.000Z", key_id: "abc123def0", team: "hr", tool: "ask", query: "How many sick days?", outcome: "answered" },
    ]);
  });

  it("truncates long queries to 500 characters", () => {
    const { db } = freshStore();
    const audit = new AuditLog(db);
    audit.record({ keyId: "k", team: "hr" }, "search", "q".repeat(2000), "ok");
    assert.equal(audit.recent(1)[0]?.query.length, 500);
  });
});
