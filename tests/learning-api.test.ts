import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { GET, POST } from "../src/app/api/learning/route";
import { LearningDatabase } from "../src/lib/learning-storage";
import { snapshot } from "../src/lib/store";

test("practice HTTP API protects private content, validates writes and restores independently of library polling", async t => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "afterimage-practice-"));
  const file = path.join(tmp, "fixture.sqlite");
  const original = process.env;
  process.env = {...original, NODE_ENV: "test", AFTERIMAGE_STORAGE: "sqlite", AFTERIMAGE_SQLITE_PATH: file};
  delete process.env.AFTERIMAGE_ACCESS_KEY;
  delete process.env.VERCEL;
  t.after(async () => { process.env = original; await rm(tmp, {force: true, recursive: true}); });
  const url = "https://example.test/api/learning";
  const get = (params = "") => GET(new Request(url + params));
  const post = (data: unknown, origin = "https://example.test") => POST(new Request(url, {
    method: "POST", headers: {origin, "Content-Type": "application/json"}, body: JSON.stringify(data),
  }));
  const session = {
    id: randomUUID(), paperIds: ["2401.04088"], updatedAt: new Date().toISOString(), mode: "recall",
    turns: [{input: "Private explanation", answer: "Private correction"}],
  };
  const body = {revision: 0, action: { type: "sessionDetails", id: session.id, updatedAt: session.updatedAt, finish: true, suggestions: [] }};
  assert.equal((await get()).status, 401);
  assert.equal((await post(body)).status, 401);
  Object.assign(process.env, {NODE_ENV: "development"});
  assert.equal((await post(body, "https://elsewhere.test")).status, 403);
  assert.equal((await post({revision: 0, action: {type: "drop"}})).status, 400);
  assert.equal((await post({extra: "x".repeat(1_100_000)})).status, 413);
  assert.equal((await post(body)).status, 409);
  assert.equal((await post({revision: 0, action: {type: "session", session}})).status, 400);
  // A session created by the previous release remains readable and editable.
  const existing = new DatabaseSync(file);
  existing.prepare("INSERT INTO practice_items VALUES ('session',?,?)").run(session.id, JSON.stringify(session));
  existing.close();
  assert.equal((await post(body)).status, 200);
  assert.equal((await post(body)).status, 409);
  const full = await get();
  assert.equal(full.headers.get("cache-control"), "private, no-store");
  const page = await full.json();
  assert.deepEqual(page.items[0].value.turns, session.turns);
  assert.ok(page.items[0].value.completedAt);
  assert.deepEqual(await (await get("?summary=1")).json(), {due: 0});
  const library = await snapshot();
  assert.equal(library.version, 0);
  assert.doesNotMatch(JSON.stringify(library), /Private explanation|Private correction/);
  const output = execFileSync(process.execPath, ["scripts/backup-sqlite.mjs", file, path.join(tmp,"backups")], {encoding: "utf8"});
  const copy = new DatabaseSync(JSON.parse(output).path);
  try { assert.deepEqual(new LearningDatabase(copy).execute({op:"page"}), page); } finally { copy.close(); }
});
