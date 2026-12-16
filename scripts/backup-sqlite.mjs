import { backup, DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, linkSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const [source, directory] = process.argv.slice(2);
if (!source || !directory || !path.isAbsolute(source) || !path.isAbsolute(directory)) {
  console.error("Usage: node scripts/backup-sqlite.mjs <absolute-source.sqlite> <absolute-backup-directory>");
  process.exit(2);
}
if (!existsSync(source)) throw new Error("Source database does not exist.");
process.umask(0o077);
mkdirSync(directory, { recursive: true, mode: 0o700 });
if ((statSync(directory).mode & 0o077) !== 0)
  throw new Error("Backup directory must be private (mode 0700).");

// Practice (spaced repetition) tables arrived after the first releases: null means the
// database predates them; one table without the other is reported, never guessed at.
function practiceSummary(db) {
  const present = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('practice_version','practice_items')").all().map(row => row.name),
  );
  if (present.size === 0) return null;
  if (present.size !== 2) return { incomplete: true };
  const row = db.prepare("SELECT revision FROM practice_version WHERE id=1").get();
  if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0) return { incomplete: true };
  return { revision: row.revision, items: db.prepare("SELECT count(*) AS count FROM practice_items").get().count };
}

const name = `afterimage-${new Date().toISOString().replaceAll(":", "-")}.sqlite`;
const destination = path.join(directory, name);
const temporary = path.join(directory, `.${name}.${randomUUID()}.tmp`);
const database = new DatabaseSync(source, { readOnly: true });
try {
  const starting = database.prepare("SELECT version FROM state WHERE id=1").get();
  if (!starting || !Number.isSafeInteger(starting.version))
    throw new Error("Source database has no valid state version.");
  const startingPractice = practiceSummary(database);
  await backup(database, temporary);
  const copy = new DatabaseSync(temporary, { readOnly: true });
  try {
    const integrity = copy.prepare("PRAGMA integrity_check").get();
    if (integrity.integrity_check !== "ok") throw new Error("Backup integrity check failed.");
    const saved = copy.prepare("SELECT version FROM state WHERE id=1").get();
    if (!saved || !Number.isSafeInteger(saved.version) || saved.version < starting.version)
      throw new Error("Backup state version is invalid.");
    // A practice-aware source must not lose its tables or move its revision backwards in the copy.
    const savedPractice = practiceSummary(copy);
    if (startingPractice?.revision !== undefined && (savedPractice?.revision === undefined || savedPractice.revision < startingPractice.revision))
      throw new Error("Backup practice revision is invalid.");
    chmodSync(temporary, 0o600);
    linkSync(temporary, destination);
    console.log(JSON.stringify({ path: destination, version: saved.version, practice: savedPractice, bytes: statSync(destination).size }));
  } finally {
    copy.close();
  }
} finally {
  database.close();
  // Opening a WAL-mode backup for verification can create empty WAL and SHM
  // sidecars next to the temporary file, even with a read-only connection.
  for (const file of [temporary, `${temporary}-wal`, `${temporary}-shm`])
    if (existsSync(file)) unlinkSync(file);
}
