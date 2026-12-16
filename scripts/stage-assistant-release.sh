#!/bin/bash
# Package a clean checkout for the isolated bridge and assistant worker. No
# credentials, databases or host dependencies are needed on the build machine.
set -euo pipefail
umask 077
stage=${1:?Pass an absolute path for a new staging directory}
[[ "$stage" == /* && ! -e "$stage" && ! -L "$stage" ]] || { echo 'Choose a new absolute directory.' >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -z "$(git status --porcelain)" ]] || { echo 'Commit or set aside changes before packaging.' >&2; exit 1; }
commit=$(git rev-parse HEAD)
source scripts/assistant-release-files.sh
entries=()
for f in "${BRIDGE_ENTRIES[@]}" "${WORKER_ENTRIES[@]}"; do entries+=(--entry "$f"); done
files=()
for f in "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}"; do files+=(--file "$f"); done
mkdir -m 700 "$stage"
git archive "$commit" "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}" package-lock.json \
  scripts/assistant-release-files.sh scripts/verify-release-manifest.py \
  scripts/install-assistant-storage-macserver.sh scripts/install-assistant-wake-macserver.sh | tar -xf - -C "$stage"
(
  cd "$stage"
  printf '%s\n' "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}" package-lock.json | LC_ALL=C sort -u | \
    while IFS= read -r file; do shasum -a 256 "$file"; done > release.sha256
  python3 scripts/verify-release-manifest.py "$stage" "${entries[@]}" "${files[@]}" --extra package-lock.json
  printf '%s\n' "$commit" > release.commit
  # Compare this digest out of band with the trusted build output before installation.
  shasum -a 256 release.commit release.sha256 scripts/assistant-release-files.sh scripts/verify-release-manifest.py \
    scripts/install-assistant-storage-macserver.sh scripts/install-assistant-wake-macserver.sh > release-control.sha256
  shasum -a 256 release-control.sha256
)
echo "Staged bridge and assistant worker from $commit"
