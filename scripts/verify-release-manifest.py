#!/usr/bin/env python3
"""Verify a staged AfterImage release against a fixed allowlist, before anything is installed.

usage: verify-release-manifest.py STAGE --entry PATH... --file PATH... [--extra PATH...] [--subset]

* release.sha256 must name exactly the --file and --extra paths (no more, no fewer, no repeats);
  with --subset it may also name other lines, which are never read, but must cover all of them.
* Every named path is a plain public-source path, a regular file (no symlinks) inside STAGE,
  and matches its digest.
* Every relative import reachable from the --entry files resolves to a --file path, so a
  manifest cannot omit a module the installed service will import at start-up.
No manifest line can name a private host file: only the allowlist is ever read.
"""
import argparse
import hashlib
import pathlib
import posixpath
import re
import sys

NAME = re.compile(r"^(?:(?:scripts|src/lib|worker)/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:ts|tsx|mjs)|package-lock\.json)$")
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.[^"']*)["']""")
SUFFIXES = ("", ".ts", ".tsx", ".mjs", "/index.ts")


def fail(message):
    sys.exit(message)


def regular(root, name):
    path = root / name
    if path.is_symlink() or not path.is_file() or path.resolve() != root / pathlib.PurePosixPath(name):
        fail("Unsafe staged source: " + name)
    return path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage")
    parser.add_argument("--entry", action="append", default=[])
    parser.add_argument("--file", action="append", default=[])
    parser.add_argument("--extra", action="append", default=[])
    parser.add_argument("--subset", action="store_true")
    args = parser.parse_args()
    root = pathlib.Path(args.stage).resolve()
    files, extras = set(args.file), set(args.extra)
    expected = files | extras
    if not args.entry or not set(args.entry) <= files:
        fail("Entry points must be allowlisted source files.")
    for name in expected:
        if not NAME.match(name):
            fail("Invalid allowlisted path: " + name)

    manifest = regular(root, "release.sha256") if (root / "release.sha256").exists() else fail("Missing source manifest.")
    found = {}
    for line in manifest.read_text().splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
        if not match or match.group(2) in found or (match.group(2) not in expected and not args.subset):
            fail("Invalid source manifest.")
        found[match.group(2)] = match.group(1)
    if not expected <= set(found) or (not args.subset and set(found) != expected):
        fail("Incomplete source manifest.")

    for name in sorted(expected):
        if hashlib.sha256(regular(root, name).read_bytes()).hexdigest() != found[name]:
            fail("Source digest mismatch: " + name)

    seen, pending = set(), list(args.entry)
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        base = posixpath.dirname(name)
        for spec in IMPORT.findall(regular(root, name).read_text()):
            target = posixpath.normpath(posixpath.join(base, spec))
            resolved = next((target + s for s in SUFFIXES if (root / (target + s)).is_file()), None)
            if resolved is None:
                fail("Unresolved staged import in %s: %s" % (name, spec))
            if resolved not in files:
                fail("Staged import is outside the manifest: %s imports %s" % (name, resolved))
            pending.append(resolved)
    print("Reviewed source manifest and import closure OK (%d files)." % len(expected))


main()
