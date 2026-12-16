import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AssistantDatabase } from "../src/lib/assistant-storage";

// Release scripts only: fixture databases and a copied source tree, no network, hosts or services.
const root = process.cwd();
const installers = ["scripts/install-assistant-wake-macserver.sh", "scripts/install-assistant-storage-macserver.sh"];

function bashList(name: string) {
  const out = execFileSync("bash", ["-c", `source scripts/assistant-release-files.sh; printf '%s\\n' "\${${name}[@]}"`], { cwd: root, encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

/** Static relative-import closure, kept deliberately independent of the Python verifier it checks. */
function closure(entries: string[]) {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(path.join(root, file), "utf8");
    // Dynamic imports are only allowed as type positions; a runtime import() could escape this analysis.
    for (const match of source.matchAll(/\bimport\s*\(\s*([^)]*)\)/g))
      assert.match(match[1], /^["']\.[^"']*["']$/, `${file} has a non-literal import()`);
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']*)["']/g)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
      const resolved = ["", ".ts", ".tsx", ".mjs", "/index.ts"].map(suffix => base + suffix).find(candidate => existsSync(path.join(root, candidate)) && statSync(path.join(root, candidate)).isFile());
      assert.ok(resolved, `${file} imports ${match[1]}, which does not resolve`);
      visit(resolved);
    }
    assert.doesNotMatch(source, /\brequire\(|process\.cwd\(\)|readFileSync\(|createRequire/, `${file} reads host files at runtime; add it to the manifest rules`);
  };
  entries.forEach(visit);
  return [...seen];
}

test("installer allowlists are exactly the transitive imports of the bridge and worker", () => {
  const bridge = new Set(bashList("BRIDGE_FILES")), worker = new Set(bashList("WORKER_FILES"));
  assert.equal(bridge.size, bashList("BRIDGE_FILES").length, "bridge list has duplicates");
  assert.equal(worker.size, bashList("WORKER_FILES").length, "worker list has duplicates");
  assert.deepEqual([...bridge].sort(), [...closure(bashList("BRIDGE_ENTRIES")), "scripts/backup-sqlite.mjs"].sort());
  assert.deepEqual([...worker].sort(), closure(bashList("WORKER_ENTRIES")).sort());
  // The failures this guards: the worker once shipped without these, and the bridge without learning.
  for (const file of ["worker/assistant-codex.ts", "src/lib/learning-ai.ts", "worker/assistant.ts", "worker/assistant-runtime.ts", "worker/assistant-wake.ts"])
    assert.ok(worker.has(file), `worker release omits ${file}`);
  for (const file of ["src/lib/learning-storage.ts", "src/lib/learning.ts", "src/lib/learning-ai.ts", "src/lib/store.ts", "scripts/check-assistant-release.ts", "scripts/backup-sqlite.mjs"])
    assert.ok(bridge.has(file), `bridge release omits ${file}`);
  for (const file of [...bridge, ...worker]) assert.match(file, /^(scripts|src\/lib|worker)\/[A-Za-z0-9][A-Za-z0-9._-]*\.(ts|tsx|mjs)$/);
});

const read = (file: string) => readFileSync(path.join(root, file), "utf8");

test("installers parse, share the allowlist and pass the backup to every restore check", () => {
  for (const installer of installers) {
    execFileSync("bash", ["-n", installer], { cwd: root });
    const text = read(installer);
    assert.match(text, /source "\$HERE\/assistant-release-files\.sh"/);
    assert.match(text, /verify-release-manifest\.py/);
    // Every restore/verify invocation names a backup distinct from the restored copy.
    const calls = [...text.matchAll(/(?:check-assistant-release\.ts|\bcheck) (verify|restore) ("[^"]+")(?: ("[^"]+"))?/g)];
    assert.ok(calls.length >= 2, `${installer} should run restore checks`);
    for (const [call, , restored, backup] of calls) { assert.ok(backup, `${call} lacks a backup argument`); assert.notEqual(restored, backup); }
  }
  const wake = read(installers[0]);
  assert.match(wake, /for file in "\$\{WORKER_FILES\[@\]\}"; do \/usr\/bin\/install[^\n]*"\$NEW\/\$file"/);
  assert.match(wake, /check verify "\$RESTORE" "\$BACKUP"/);
  assert.match(wake, /check restore "\$RESTORE" "\$BEFORE"/);
  assert.match(wake, /check verify "\$RESTORE" "\$AFTER"/);
  assert.match(read(installers[1]), /verify "\$RESTORE" "\$BACKUP"/);
});

test("wake installer rehearses with the staged checker and upgrades an existing wake rollout in place", () => {
  const wake = read(installers[0]);
  // The only direct run of the checker/backup tool from $CODE is inside the two wrappers; before the
  // bridge is installed they execute from the private copy of the staged release.
  assert.equal(wake.match(/\brun --import tsx scripts\/check-assistant-release\.ts/g)!.length, 2, "check() wrapper only");
  assert.match(wake, /check\(\) \{ if \[\[ -n "\$REHEARSAL" \]\]; then \(cd "\$REHEARSAL" && run --import tsx scripts\/check-assistant-release\.ts/);
  assert.match(wake, /backup_tool\(\) \{ if \[\[ -n "\$REHEARSAL" \]\]; then \(cd "\$REHEARSAL" && run scripts\/backup-sqlite\.mjs/);
  assert.doesNotMatch(wake, /^\s*run scripts\/backup-sqlite\.mjs/m);
  const at = (needle: string | RegExp) => { const index = typeof needle === "string" ? wake.indexOf(needle) : wake.search(needle); assert.ok(index >= 0, `missing ${needle}`); return index; };
  const rehearse = at("\nstage_rehearsal\n"), idle = at("\nidle\nHAS_WAKE"), before = at("BEFORE=$(backup)"), restore = at('check restore "$RESTORE" "$BEFORE"');
  const cleanup = at("\ncleanup_rehearsal\ninstalled=0"), install = at('for file in "${FILES[@]}"; do /usr/bin/install -o root');
  assert.ok(rehearse < idle && idle < before && before < restore && restore < cleanup && cleanup < install, "rehearsal must run entirely on staged tools before the install");
  assert.match(wake, /\/bin\/ln -s "\$CODE\/node_modules" "\$REHEARSAL\/node_modules"/);

  assert.ok(wake.includes('/usr/bin/sudo -u _afterimage /bin/ln -s "$CODE/node_modules" "$REHEARSAL/node_modules"'));
  assert.ok(wake.includes('/usr/bin/sudo -u "$WORKER_USER" /bin/ln -s "$CURRENT/node_modules" "$NEW/node_modules"'));

  assert.ok(wake.includes('/usr/bin/sudo -u _afterimage /bin/mkdir -p "$REHEARSAL/$(dirname "$file")"'));

  // Existing wake: --install refuses, --upgrade requires and copies it, and the credential is never regenerated.
  assert.match(wake, /use --upgrade to deploy a newer release while preserving it/);
  assert.match(wake, /No existing wake configuration; use --install/);
  assert.match(wake, /install -o "\$WORKER_USER" -g staff -m 600 "\$CURRENT\/\.env\.assistant-wake" "\$NEW\/\.env\.assistant-wake"/);
  assert.equal(wake.match(/secrets\.token_hex/g)!.length, 1);
  assert.match(wake, /\.env\.assistant-wake"\nelse\npython3 - "\$PRIVATE\/assistant-wake\.env"[^\n]*<<'PY'\nimport os,pwd,secrets,sys/, "token generation is the fresh-install branch only");
  assert.match(wake, /if \[\[ "\$MODE" != --upgrade \]\]; then \/usr\/bin\/plutil -insert ProgramArguments\.2/);
  assert.match(wake, /if sys\.argv\[3\]!='--upgrade':p\['ProgramArguments'\]/);
  assert.match(wake, /RELEASE="\$PRIVATE\/assistant-wake-\$KIND-\$STAMP"/);
  assert.match(wake, /KIND=upgrade/);
  assert.match(wake, /glob\('assistant-wake-release-\*'\)/, "--recover-rollback considers only first-rollout snapshots");
});

// The functions are sourced from the installer itself so the test exercises the shipped logic.
function wakeValidation(files: { private: Record<string, string>; worker: Record<string, string>; bridgeArgs?: string[]; workerArgs?: string[]; mode?: number }) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-wake-validate-"));
  try {
    const priv = path.join(tmp, "private"), current = path.join(tmp, "current");
    mkdirSync(priv); mkdirSync(current);
    const mode = files.mode ?? 0o600;
    for (const [name, text] of Object.entries(files.private)) writeFileSync(path.join(priv, name), text, { mode });
    for (const [name, text] of Object.entries(files.worker)) writeFileSync(path.join(current, name), text, { mode });
    const plist = (file: string, args: string[]) => execFileSync("python3", ["-c", "import plistlib,sys,json;plistlib.dump({'ProgramArguments':json.loads(sys.argv[2])},open(sys.argv[1],'wb'))", file, JSON.stringify(args)]);
    plist(path.join(tmp, "bridge.plist"), files.bridgeArgs ?? ["/usr/local/bin/node", `--env-file=${priv}/assistant-wake.env`]);
    plist(path.join(tmp, "worker.plist"), files.workerArgs ?? ["/usr/local/bin/node", "--env-file=.env", "--env-file=.env.assistant-wake", "worker/assistant.ts"]);
    const script = `${read(installers[0]).match(/^validate_existing_wake\(\) \{\n[\s\S]*?\n\}\n/m)![0]}\nvalidate_existing_wake`;
    return spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: process.env.PATH, PRIVATE: priv, CURRENT: current, BRIDGE_PLIST: path.join(tmp, "bridge.plist"), WORKER_PLIST: path.join(tmp, "worker.plist") } });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("--upgrade validates and preserves the existing paired wake credential and loaded configuration", () => {
  const token = "ab".repeat(32), env = `AFTERIMAGE_ASSISTANT_WAKE_TOKEN=${token}\n`;
  const valid = wakeValidation({ private: { "assistant-wake.env": env }, worker: { ".env.assistant-wake": env } });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /will be preserved/);
  assert.doesNotMatch(valid.stdout + valid.stderr, new RegExp(token), "the credential is never printed");
  // Extra, non-secret settings in the existing files are tolerated and left alone.
  assert.equal(wakeValidation({ private: { "assistant-wake.env": env + "AFTERIMAGE_ASSISTANT_WAKE_PORT=3104\n" }, worker: { ".env.assistant-wake": env } }).status, 0);
  assert.match(wakeValidation({ private: { "assistant-wake.env": env }, worker: { ".env.assistant-wake": `AFTERIMAGE_ASSISTANT_WAKE_TOKEN=${"cd".repeat(32)}\n` } }).stderr, /credentials differ/);
  assert.match(wakeValidation({ private: { "assistant-wake.env": env }, worker: {} }).stderr, /No such file|Error/);
  assert.match(wakeValidation({ private: { "assistant-wake.env": "OTHER=1\n" }, worker: { ".env.assistant-wake": env } }).stderr, /Invalid existing wake credential file/);
  assert.match(wakeValidation({ private: { "assistant-wake.env": env }, worker: { ".env.assistant-wake": env }, mode: 0o644 }).stderr, /Invalid existing wake credential file/);
  assert.match(wakeValidation({ private: { "assistant-wake.env": env }, worker: { ".env.assistant-wake": env }, bridgeArgs: ["/usr/local/bin/node"] }).stderr, /Bridge does not load/);
  assert.match(wakeValidation({ private: { "assistant-wake.env": env }, worker: { ".env.assistant-wake": env }, workerArgs: ["/usr/local/bin/node", "worker/assistant.ts"] }).stderr, /Worker does not load/);
});

test("the staged release runs from a private copy with a symlinked dependency directory", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-rehearsal-"));
  try {
    // Same layout stage_rehearsal builds: only BRIDGE_FILES, node_modules linked from the live bridge.
    const bridge = path.join(tmp, "bridge");
    for (const name of bashList("BRIDGE_FILES")) { mkdirSync(path.join(bridge, path.dirname(name)), { recursive: true }); copyFileSync(path.join(root, name), path.join(bridge, name)); }
    symlinkSync(path.join(root, "node_modules"), path.join(bridge, "node_modules"));
    const live = backupOf(fixture(tmp, "live.sqlite", { practice: false }), path.join(tmp, "backups")).path;
    const restored = copyOf(live, path.join(tmp, "restored.sqlite"));
    const rehearsal = spawnSync(process.execPath, ["--import", "tsx", "scripts/check-assistant-release.ts", "restore", restored, live], { cwd: bridge, encoding: "utf8" });
    assert.equal(rehearsal.status, 0, rehearsal.stderr);
    assert.deepEqual(JSON.parse(rehearsal.stdout).practice, { revision: 0, items: 0 });
    // The staged backup tool is what takes the pre-release backup, and it records practice.
    const modern = fixture(tmp, "modern.sqlite");
    const taken = spawnSync(process.execPath, ["scripts/backup-sqlite.mjs", modern, path.join(tmp, "staged-backups")], { cwd: bridge, encoding: "utf8" });
    assert.equal(taken.status, 0, taken.stderr);
    assert.deepEqual(JSON.parse(taken.stdout).practice, { revision: 3, items: 2 });

    // Worker tree: every module the assistant worker imports resolves from WORKER_FILES alone (no side-effect entry).
    const worker = path.join(tmp, "worker");
    for (const name of bashList("WORKER_FILES")) { mkdirSync(path.join(worker, path.dirname(name)), { recursive: true }); copyFileSync(path.join(root, name), path.join(worker, name)); }
    symlinkSync(path.join(root, "node_modules"), path.join(worker, "node_modules"));
    const loaded = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
      'await import("./worker/assistant-codex.ts");await import("./worker/assistant-runtime.ts");await import("./worker/assistant-wake.ts");console.log("loaded")'], { cwd: worker, encoding: "utf8" });
    assert.equal(loaded.status, 0, loaded.stderr);
    assert.match(loaded.stdout, /loaded/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

function stage(directory: string, omit?: string) {
  mkdirSync(directory, { recursive: true });
  const names = [...new Set([...bashList("BRIDGE_FILES"), ...bashList("WORKER_FILES")])];
  for (const name of [...names, "package-lock.json"]) {
    mkdirSync(path.join(directory, path.dirname(name)), { recursive: true });
    copyFileSync(path.join(root, name), path.join(directory, name));
  }
  const manifest = [...names, "package-lock.json"].filter(name => name !== omit)
    .map(name => `${createHash("sha256").update(readFileSync(path.join(directory, name))).digest("hex")}  ${name}`);
  writeFileSync(path.join(directory, "release.sha256"), manifest.join("\n") + "\n");
}

function verifyStage(directory: string, options: { drop?: string; subset?: boolean } = {}) {
  const files = [...bashList("BRIDGE_FILES"), ...bashList("WORKER_FILES")].filter(name => name !== options.drop);
  const args = [path.join(root, "scripts/verify-release-manifest.py"), directory];
  for (const entry of [...bashList("BRIDGE_ENTRIES"), ...bashList("WORKER_ENTRIES")]) args.push("--entry", entry);
  for (const file of files) args.push("--file", file);
  args.push("--extra", "package-lock.json");
  if (options.subset) args.push("--subset");
  return spawnSync("python3", args, { encoding: "utf8" });
}

test("staged manifest verifier proves digests and a complete import closure", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-release-stage-"));
  try {
    const good = path.join(tmp, "good");
    stage(good);
    const ok = verifyStage(good);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /import closure OK/);

    // An installer list that forgot learning-ai (the original worker bug) is caught from real imports.
    const stale = verifyStage(good, { drop: "src/lib/learning-ai.ts" });
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /outside the manifest: .* imports src\/lib\/learning-ai\.ts|Invalid source manifest/);

    // A manifest that omits a needed file is incomplete.
    const missing = path.join(tmp, "missing");
    stage(missing, "worker/assistant-codex.ts");
    assert.match(verifyStage(missing).stderr, /Incomplete source manifest/);

    // A tampered file, a symlink and a path outside the allowlist are all refused.
    const tampered = path.join(tmp, "tampered");
    stage(tampered);
    writeFileSync(path.join(tampered, "worker/assistant-codex.ts"), "export {};\n");
    assert.match(verifyStage(tampered).stderr, /Source digest mismatch: worker\/assistant-codex\.ts/);

    const linked = path.join(tmp, "linked");
    stage(linked);
    rmSync(path.join(linked, "src/lib/learning-ai.ts"));
    symlinkSync(path.join(good, "src/lib/learning-ai.ts"), path.join(linked, "src/lib/learning-ai.ts"));
    assert.match(verifyStage(linked).stderr, /Unsafe staged source: src\/lib\/learning-ai\.ts/);

    const hostile = path.join(tmp, "hostile");
    stage(hostile);
    writeFileSync(path.join(hostile, "release.sha256"), readFileSync(path.join(hostile, "release.sha256"), "utf8") + `${"0".repeat(64)}  ../../etc/passwd\n`);
    assert.match(verifyStage(hostile).stderr, /Invalid source manifest/);
    assert.equal(verifyStage(hostile, { subset: true }).status, 0, "subset mode never reads extra manifest lines");

    // An imported module that is not staged at all cannot resolve.
    const gone = path.join(tmp, "gone");
    stage(gone);
    rmSync(path.join(gone, "src/lib/learning-ai.ts"));
    assert.notEqual(verifyStage(gone).status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---- Backup / restore validation against fixture databases ------------------------------------------------

function fixture(directory: string, name: string, options: { practice?: boolean } = {}) {
  const file = path.join(directory, name);
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("CREATE TABLE state (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL)");
  db.exec("CREATE TABLE documents (filename TEXT PRIMARY KEY, content BLOB NOT NULL)");
  db.prepare("INSERT INTO state VALUES (1,7,?)").run(JSON.stringify({ papers: [], assistantRequests: [] }));
  db.exec("INSERT INTO documents VALUES ('a.md', x'00')");
  if (options.practice !== false) {
    new AssistantDatabase(db); // creates the assistant and practice tables exactly as the bridge does
    db.exec(`INSERT INTO practice_items(kind,id,data) VALUES ('card','c1','{"dueAt":1}'),('concept','k1','{"name":"Attention"}');
      UPDATE practice_version SET revision=3 WHERE id=1;`);
  }
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return file;
}

/** Copies a closed, standalone backup file; no live connection or WAL is involved. */
function copyOf(source: string, target: string) {
  assert.ok(!existsSync(`${source}-wal`) && !existsSync(`${source}-shm`), "fixture source must be checkpointed and closed");
  copyFileSync(source, target);
  return target;
}

function check(mode: string, ...files: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/check-assistant-release.ts", mode, ...files], { cwd: root, encoding: "utf8" });
  return { ...result, output: `${result.stdout}${result.stderr}` };
}

function backupOf(source: string, directory: string) {
  const out = spawnSync(process.execPath, ["scripts/backup-sqlite.mjs", source, directory], { cwd: root, encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout) as { path: string; version: number; practice: { revision: number; items: number } | null };
}

test("backup records the practice revision and refuses a practice-aware source that loses it", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-release-backup-"));
  try {
    const modern = backupOf(fixture(tmp, "modern.sqlite"), path.join(tmp, "backups"));
    assert.deepEqual(modern.practice, { revision: 3, items: 2 });
    assert.equal(modern.version, 7);
    assert.equal(statSync(modern.path).mode & 0o077, 0);
    const legacy = backupOf(fixture(tmp, "legacy.sqlite", { practice: false }), path.join(tmp, "backups"));
    assert.equal(legacy.practice, null);
    assert.deepEqual(readdirSync(path.join(tmp, "backups")).filter(name => /-(wal|shm)$|\.tmp$/.test(name)), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("post-cutover verify requires both practice tables and compares revision, count and items to the backup", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-release-verify-"));
  try {
    const original = backupOf(fixture(tmp, "live.sqlite"), path.join(tmp, "backups")).path;
    const restore = (name: string, change?: (db: DatabaseSync) => void) => {
      const file = copyOf(original, path.join(tmp, name));
      if (change) { const db = new DatabaseSync(file); try { change(db); } finally { db.close(); } }
      return file;
    };

    const clean = restore("clean.sqlite");
    const passed = check("verify", clean, original);
    assert.equal(passed.status, 0, passed.output);
    const summary = JSON.parse(passed.stdout);
    assert.deepEqual(summary.practice, { revision: 3, items: 2 });
    assert.equal(summary.counts.practice_items, 2);
    assert.deepEqual(readdirSync(path.join(tmp, "backups")).filter(name => !name.endsWith(".sqlite")), [], "no sidecars next to the retained backup");

    const noItems = restore("no-items.sqlite", db => db.exec("DROP TABLE practice_items"));
    assert.match(check("verify", noItems, original).output, /Practice tables are incomplete/);
    const noPractice = restore("no-practice.sqlite", db => db.exec("DROP TABLE practice_items; DROP TABLE practice_version"));
    assert.match(check("verify", noPractice, original).output, /Practice tables are required/);

    const revision = restore("revision.sqlite", db => db.exec("UPDATE practice_version SET revision=4"));
    assert.match(check("verify", revision, original).output, /Practice revision differs from its backup/);
    const count = restore("count.sqlite", db => db.exec("DELETE FROM practice_items WHERE kind='card'"));
    assert.match(check("verify", count, original).output, /Practice item count differs from its backup/);
    const content = restore("content.sqlite", db => db.exec(`UPDATE practice_items SET data='{"dueAt":2}' WHERE kind='card'`));
    assert.match(check("verify", content, original).output, /Practice items differs from its backup/);
    const documents = restore("documents.sqlite", db => db.exec("DELETE FROM documents"));
    assert.match(check("verify", documents, original).output, /documents count differs from its backup/);
    const extraRow = restore("extra-version.sqlite", db => db.exec("DROP TABLE practice_version; CREATE TABLE practice_version (id INTEGER, revision INTEGER); INSERT INTO practice_version VALUES (1,3),(2,3)"));
    assert.match(check("verify", extraRow, original).output, /Practice revision is invalid/);
    const version = restore("state.sqlite", db => db.exec("UPDATE state SET version=8"));
    assert.match(check("verify", version, original).output, /State version differs from its backup/);

    // A pre-cutover backup can never satisfy the post-cutover check, even if its restore looks complete.
    const old = backupOf(fixture(tmp, "old.sqlite", { practice: false }), path.join(tmp, "old-backups")).path;
    const oldRestore = copyOf(old, path.join(tmp, "old-restore.sqlite"));
    assert.match(check("verify", oldRestore, old).output, /Practice tables are required/);
    assert.match(check("verify", clean, old).output, /not a post-cutover backup/);

    // Invalid invocations fail before touching a database.
    assert.notEqual(check("verify", clean).status, 0);
    assert.notEqual(check("verify", clean, clean).status, 0);
    assert.notEqual(check("verify", "relative.sqlite", original).status, 0);
    assert.notEqual(check("idle", clean, original).status, 0);
    assert.equal(check("idle", clean).status, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("pre-cutover restore rehearsal migrates the copy, preserves its backup and still tolerates a legacy database", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "afterimage-release-restore-"));
  try {
    // Legacy: no assistant or practice tables at all. The rehearsal creates them empty.
    const legacy = backupOf(fixture(tmp, "legacy.sqlite", { practice: false }), path.join(tmp, "backups")).path;
    const migrated = copyOf(legacy, path.join(tmp, "migrated.sqlite"));
    const done = check("restore", migrated, legacy);
    assert.equal(done.status, 0, done.output);
    assert.deepEqual(JSON.parse(done.stdout).practice, { revision: 0, items: 0 });
    assert.equal(check("verify", migrated, legacy).status === 0, false, "a migrated copy is not equal to a legacy backup");

    // A legacy backup whose restore gained practice content is not a faithful restore.
    const forged = copyOf(legacy, path.join(tmp, "forged.sqlite"));
    const db = new DatabaseSync(forged);
    try { new AssistantDatabase(db); db.exec("UPDATE practice_version SET revision=2; INSERT INTO practice_items VALUES ('card','x','{}')"); } finally { db.close(); }
    assert.match(check("restore", forged, legacy).output, /Practice revision differs from its backup/);

    // Post-cutover backup: restore keeps every practice row and revision.
    const modern = backupOf(fixture(tmp, "modern.sqlite"), path.join(tmp, "modern-backups")).path;
    const copy = copyOf(modern, path.join(tmp, "modern-copy.sqlite"));
    const same = check("restore", copy, modern);
    assert.equal(same.status, 0, same.output);
    assert.deepEqual(JSON.parse(same.stdout).practice, { revision: 3, items: 2 });
    const lost = copyOf(modern, path.join(tmp, "lost.sqlite"));
    const lostDb = new DatabaseSync(lost);
    try { lostDb.exec("DELETE FROM practice_items WHERE kind='concept'"); } finally { lostDb.close(); }
    assert.match(check("restore", lost, modern).output, /Practice item count differs from its backup/);
    assert.deepEqual(readdirSync(path.join(tmp, "modern-backups")).filter(name => !name.endsWith(".sqlite")), [], "no sidecars next to the retained backup");
    assert.ok(existsSync(modern));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
