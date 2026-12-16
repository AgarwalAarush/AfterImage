import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("package only committed assistant and bridge sources with independently checkable digests", t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "practice-staging-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "source"), stage = path.join(root, "staged");
  const list = execFileSync("bash", ["-c",
    'source scripts/assistant-release-files.sh; printf "%s\\n" "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}"'],
    {encoding:"utf8"}).trim().split("\n");
  const script = "scripts/stage-assistant-release.sh";
  for (const file of new Set([...list, script, "scripts/assistant-release-files.sh", "scripts/verify-release-manifest.py",
    "scripts/install-assistant-storage-macserver.sh", "scripts/install-assistant-wake-macserver.sh", "package-lock.json"])) {
    const target = path.join(cwd, file);
    mkdirSync(path.dirname(target), {recursive:true});
    copyFileSync(file, target);
  }
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
    "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {cwd,encoding:"utf8"}).trim();
  git("init","-q");
  writeFileSync(path.join(cwd, ".gitignore"), ".env*\n");
  writeFileSync(path.join(cwd, ".env"), "fixture only");
  writeFileSync(path.join(cwd, "unrelated.md"), "never package this");
  git("add",".");
  git("commit","-qm","fixture");
  execFileSync("bash",[script,stage],{cwd});
  assert.equal(readFileSync(path.join(stage,"release.commit"),"utf8").trim(),git("rev-parse","HEAD"));
  assert.ok(!existsSync(path.join(stage,".env")) && !existsSync(path.join(stage,"unrelated.md")));
  for (const manifest of ["release-control.sha256","release.sha256"])
    execFileSync("shasum",["-a","256","-c",manifest],{cwd:stage});
  assert.notEqual(spawnSync("bash",[script,stage],{cwd}).status,0);
  writeFileSync(path.join(cwd, "worker/assistant.ts"), "uncommitted");
  assert.notEqual(spawnSync("bash",[script,stage+"-dirty"],{cwd}).status,0);
  assert.ok(!existsSync(stage+"-dirty"));
});
