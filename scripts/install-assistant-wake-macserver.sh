#!/bin/bash
# Administrator-only bridge-first rollout. Credentials and backups never leave macserver.
set -euo pipefail
umask 077
STAGE=${1:?Pass the absolute staged release directory}
MODE=${2:---check}
BASE=/Users/Shared/AfterImageService
CODE="$BASE/code"
PRIVATE="$BASE/private"
BRIDGE_LABEL=dev.aarushagarwal.afterimage-storage-isolated
BRIDGE_PLIST="/Library/LaunchDaemons/$BRIDGE_LABEL.plist"
WORKER_USER=agarwalaarush
WORKER_LABEL=dev.aarushagarwal.afterimage-assistant
WORKER_PLIST="/Users/$WORKER_USER/Library/LaunchAgents/$WORKER_LABEL.plist"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
fail() { echo "$*" >&2; exit 1; }
# One fixed allowlist: BRIDGE_FILES (root-owned bridge code, including learning and the
# release check) and WORKER_FILES (the whole worker import closure, incl. assistant-codex and learning-ai).
[[ -f "$HERE/assistant-release-files.sh" && ! -L "$HERE/assistant-release-files.sh" && -f "$HERE/verify-release-manifest.py" && ! -L "$HERE/verify-release-manifest.py" ]] || fail 'Missing staged release helpers.'
source "$HERE/assistant-release-files.sh"
FILES=("${BRIDGE_FILES[@]}")
[[ "$(hostname -s)" == macserver && "$(id -u)" == 0 ]] || fail 'Run as administrator on macserver.'
[[ "$MODE" == --check || "$MODE" == --install || "$MODE" == --upgrade || "$MODE" == --verify || "$MODE" == --recover-rollback ]] || fail 'Expected --check, --install (first wake rollout), --upgrade (existing wake rollout), --verify or --recover-rollback.'
[[ "$STAGE" == /* && -d "$STAGE" && ! -L "$STAGE" ]] || fail 'Invalid stage.'
[[ -f "$PRIVATE/afterimage.sqlite" && -f "$BRIDGE_PLIST" && -f "$WORKER_PLIST" ]] || fail 'Existing isolated services are required.'
run() { /usr/bin/sudo -u _afterimage /usr/local/bin/node "$@"; }
# Before the new code is installed, every rehearsal must use the staged (new) release checker and
# backup tool through a private copy; the older files still installed in $CODE are never trusted for it.
REHEARSAL=
check() { if [[ -n "$REHEARSAL" ]]; then (cd "$REHEARSAL" && run --import tsx scripts/check-assistant-release.ts "$@"); else run --import tsx scripts/check-assistant-release.ts "$@"; fi; }
backup_tool() { if [[ -n "$REHEARSAL" ]]; then (cd "$REHEARSAL" && run scripts/backup-sqlite.mjs "$@"); else run scripts/backup-sqlite.mjs "$@"; fi; }
backup() { backup_tool "$PRIVATE/afterimage.sqlite" "$PRIVATE/backups" | /usr/local/bin/node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(JSON.parse(s).path))'; }
idle() { check idle "$PRIVATE/afterimage.sqlite"; }
stage_rehearsal() {
  [[ -d "$CODE/node_modules" && -d "$PRIVATE/migration" ]] || fail 'Bridge dependencies or migration directory are missing.'
  REHEARSAL="$PRIVATE/migration/assistant-wake-rehearsal-$$"
  /usr/bin/install -d -o _afterimage -g wheel -m 700 "$REHEARSAL"
  for file in "${BRIDGE_FILES[@]}"; do
    # install -d applies ownership only to the last component on macOS.
    /usr/bin/sudo -u _afterimage /bin/mkdir -p "$REHEARSAL/$(dirname "$file")"
    /usr/bin/install -o _afterimage -g wheel -m 600 "$STAGE/$file" "$REHEARSAL/$file"
  done
  # macOS enforces readlink permissions on symlinks created under umask 077.
  /usr/bin/sudo -u _afterimage /bin/ln -s "$CODE/node_modules" "$REHEARSAL/node_modules"
}
cleanup_rehearsal() {
  if [[ -n "$REHEARSAL" && "$REHEARSAL" == "$PRIVATE/migration/assistant-wake-rehearsal-"* ]]; then
    # Unlink the dependency symlink first so recursive removal never follows it.
    /bin/rm -f "$PRIVATE/migration/assistant-wake-rehearsal-$$/node_modules"
    /bin/rm -rf "$PRIVATE/migration/assistant-wake-rehearsal-$$"
  fi
  REHEARSAL=
}
trap cleanup_rehearsal EXIT
# An existing wake rollout (the credential pair and both loaded configurations) is preserved byte for byte.
validate_existing_wake() {
  python3 - "$PRIVATE" "$CURRENT" "$BRIDGE_PLIST" "$WORKER_PLIST" <<'PY'
import pathlib,plistlib,re,stat,sys
private,current,bridge,worker=sys.argv[1:5]
tokens=[]
for path in (pathlib.Path(private)/'assistant-wake.env',pathlib.Path(current)/'.env.assistant-wake'):
 st=path.lstat()
 if not stat.S_ISREG(st.st_mode) or st.st_mode&0o077:raise SystemExit('Invalid existing wake credential file.')
 match=re.search(r'^AFTERIMAGE_ASSISTANT_WAKE_TOKEN=([0-9a-f]{64})$',path.read_text(),re.M)
 if not match:raise SystemExit('Invalid existing wake credential file.')
 tokens.append(match.group(1))
if tokens[0]!=tokens[1]:raise SystemExit('Bridge and worker wake credentials differ.')
with open(bridge,'rb') as f:b=plistlib.load(f)
if '--env-file='+private+'/assistant-wake.env' not in b['ProgramArguments']:raise SystemExit('Bridge does not load the existing wake configuration.')
with open(worker,'rb') as f:w=plistlib.load(f)
if '--env-file=.env.assistant-wake' not in w['ProgramArguments']:raise SystemExit('Worker does not load the existing wake configuration.')
print('Existing wake configuration is valid and will be preserved.')
PY
}
reload_service() {
  local domain=$1 label=$2 plist=$3 attempt
  if /bin/launchctl print "$domain/$label" >/dev/null 2>&1; then
    /bin/launchctl bootout "$domain/$label"
  fi
  # launchd removal is asynchronous. Wait until the old registration disappears;
  # no storage action or queued mutation is replayed by this service operation.
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    if ! /bin/launchctl print "$domain/$label" >/dev/null 2>&1; then break; fi
    (( attempt < 10 )) || return 1
    /bin/sleep 1
  done
  for attempt in 1 2 3 4 5; do
    /bin/launchctl bootstrap "$domain" "$plist" || true
    /bin/sleep 1
    if /bin/launchctl print "$domain/$label" >/dev/null 2>&1; then return; fi
    (( attempt < 5 )) || return 1
  done
}
probe() {
  /usr/bin/sudo -u _afterimage /usr/bin/env NODE_ENV=development AFTERIMAGE_STORAGE=macserver AFTERIMAGE_BACKEND_URL=http://127.0.0.1:3102 \
    /usr/local/bin/node --env-file="$PRIVATE/service.env" --env-file="$PRIVATE/assistant-wake.env" --import tsx --input-type=module <<'JS'
import {macserverRequest} from './src/lib/macserver-client.ts';
if(!Number.isSafeInteger((await macserverRequest({action:'status'})).version))throw Error('Signed status failed.');
const practice=await macserverRequest({action:'learning',operation:{op:'summary'}});
if(!Number.isSafeInteger(practice.due)||practice.due<0)throw Error('Signed practice summary failed.');
const stop=new AbortController(),timeout=setTimeout(()=>stop.abort(),3000);
try {
 const r=await fetch('http://127.0.0.1:3104/internal/assistant/events',{headers:{Authorization:`Bearer ${process.env.AFTERIMAGE_ASSISTANT_WAKE_TOKEN}`},signal:stop.signal});
 if(r.status!==200||!r.body)throw Error('Wake authentication failed.');
 const frame=new TextDecoder().decode((await r.body.getReader().read()).value);
 if(!frame.startsWith('event: connected\ndata: {}\n\n'))throw Error('Invalid wake stream.');
 console.log('Signed storage and local wake authentication OK.');
}finally{clearTimeout(timeout);stop.abort();}
JS
}
cd "$CODE"
if [[ "$MODE" == --recover-rollback ]]; then
  # Archive only an unused credential after proving the previous release is restored.
  /bin/launchctl print "system/$BRIDGE_LABEL" >/dev/null
  /bin/launchctl print "gui/$(id -u "$WORKER_USER")/$WORKER_LABEL" >/dev/null
  if /usr/sbin/lsof -nP -iTCP:3104 -sTCP:LISTEN >/dev/null; then fail 'Wake listener is active; recovery refused.'; fi
  python3 - "$PRIVATE" "$CODE" "$BRIDGE_PLIST" "$WORKER_PLIST" "${BRIDGE_FILES[@]}" <<'PY'
import os,pathlib,plistlib,sys
private,code,bridge,worker=map(pathlib.Path,sys.argv[1:5])
bridge_files=sys.argv[5:]
releases=sorted(private.glob('assistant-wake-release-*'))
if not releases:raise SystemExit('Missing rollback snapshot.')
release=releases[-1]
for active,saved in ((bridge,release/'bridge.plist'),(worker,release/'worker.plist')):
 if active.read_bytes()!=saved.read_bytes():raise SystemExit('Service configuration differs from rollback snapshot.')
 with active.open('rb') as f:p=plistlib.load(f)
 if any('assistant-wake' in arg for arg in p['ProgramArguments']):raise SystemExit('Wake configuration remains active.')
 if 'assistant-wake' in p['WorkingDirectory']:raise SystemExit('Wake worker remains active.')
for name in bridge_files:
 saved=release/name;active=code/name
 if not saved.is_file() and not pathlib.Path(str(saved)+'.absent').exists():continue # snapshot from an earlier, smaller release never touched this file
 if pathlib.Path(str(saved)+'.absent').exists():
  if active.exists():raise SystemExit('Unexpected wake source remains active.')
 elif active.read_bytes()!=saved.read_bytes():raise SystemExit('Bridge source differs from rollback snapshot.')
source=private/'assistant-wake.env';target=release/'unused-wake.env'
if not source.is_file() or source.is_symlink() or target.exists():raise SystemExit('Invalid unused wake configuration.')
os.rename(source,target)
print('Previous release verified; unused wake credential archived on macserver.')
PY
  exit 0
fi
if [[ "$MODE" == --verify ]]; then
  probe
  python3 - "$WORKER_PLIST" "$WORKER_USER" "$WORKER_LABEL" <<'PY'
import os,plistlib,pwd,re,subprocess,sys
with open(sys.argv[1],'rb') as f:p=plistlib.load(f)
if '--env-file=.env.assistant-wake' not in p['ProgramArguments']:raise SystemExit('Wake worker configuration is not installed.')
domain='gui/'+str(pwd.getpwnam(sys.argv[2]).pw_uid)+'/'+sys.argv[3]
state=subprocess.check_output(['/bin/launchctl','print',domain],text=True)
match=re.search(r'\n\s*pid = (\d+)\n',state)
if not match or '\n\tstate = running\n' not in state or p['WorkingDirectory'] not in state:raise SystemExit('Expected worker release is not running.')
subprocess.run(['/usr/sbin/lsof','-a','-p',match[1],'-iTCP:3104','-sTCP:ESTABLISHED'],stdout=subprocess.DEVNULL,check=True)
print('Expected worker release running with an established local wake connection.')
PY
  BACKUP=$(backup)
  RESTORE="$PRIVATE/migration/assistant-wake-restore-$$.sqlite"
  /usr/bin/sudo -u _afterimage /usr/bin/sqlite3 "$BACKUP" ".backup '$RESTORE'"
  # Post-cutover: the restored copy must hold both practice tables and equal this backup.
  check verify "$RESTORE" "$BACKUP"
  /bin/rm -f "$RESTORE" "$RESTORE-wal" "$RESTORE-shm"
  echo 'Post-release local backup restore verified. Check Vercel traffic and desktop behavior separately.'
  exit 0
fi
for file in "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}" package-lock.json; do
  [[ -f "$STAGE/$file" && ! -L "$STAGE/$file" ]] || fail "Missing staged source: $file"
done
[[ -f "$STAGE/release.sha256" && ! -L "$STAGE/release.sha256" ]] || fail 'Missing source manifest.'
# Only fixed allowlisted paths are accepted and every import reachable from the bridge and
# worker entry points must be in the manifest; no manifest can read private host files.
entries=(); for file in "${BRIDGE_ENTRIES[@]}" "${WORKER_ENTRIES[@]}"; do entries+=(--entry "$file"); done
listed=(); for file in "${BRIDGE_FILES[@]}" "${WORKER_FILES[@]}"; do listed+=(--file "$file"); done
python3 "$HERE/verify-release-manifest.py" "$STAGE" "${entries[@]}" "${listed[@]}" --extra package-lock.json
CURRENT=$(/usr/libexec/PlistBuddy -c 'Print :WorkingDirectory' "$WORKER_PLIST")
[[ "$CURRENT" == "/Users/$WORKER_USER/Projects/AfterImage-assistant-"* && -d "$CURRENT/node_modules" ]] || fail 'Inspect the current assistant release before installation.'
python3 - "$STAGE/package-lock.json" "$CURRENT/node_modules/.package-lock.json" <<'PY'
import json,sys
with open(sys.argv[1]) as f:expected=json.load(f)['packages']
with open(sys.argv[2]) as f:installed=json.load(f)['packages']
seen=set()
def check(name,optional=False):
 key='node_modules/'+name
 if key in seen:return
 seen.add(key)
 if optional and key not in installed:return
 if key not in expected or key not in installed:raise SystemExit('Missing pinned assistant dependency.')
 a,b=expected[key],installed[key]
 if any(a.get(k)!=b.get(k) for k in ('version','resolved','integrity')):raise SystemExit('Assistant dependency lock mismatch.')
 for dep in a.get('dependencies',{}):check(dep)
 for dep in a.get('optionalDependencies',{}):check(dep,True)
check('tsx');check('zod')
print('Pinned assistant dependency closure matches; existing bytes will be reused.')
PY
[[ "$(/usr/bin/sudo -u _afterimage /usr/bin/sqlite3 "$PRIVATE/afterimage.sqlite" "SELECT count(*) FROM assistant_migrations WHERE id='legacy-v1';")" == 1 ]] || fail 'Activate the compatible conversation release first.'
# Rehearse with the staged release checker; nothing below touches $CODE until the install loop.
stage_rehearsal
idle
HAS_WAKE=0; [[ -e "$PRIVATE/assistant-wake.env" ]] && HAS_WAKE=1
if [[ "$MODE" == --upgrade ]]; then
  # A rollout that already has wake is upgraded in place; its credential pair is copied, never regenerated.
  (( HAS_WAKE )) || fail 'No existing wake configuration; use --install for the first wake rollout.'
  validate_existing_wake
elif (( HAS_WAKE )); then
  [[ "$MODE" == --check ]] || fail 'Wake configuration already exists; use --upgrade to deploy a newer release while preserving it.'
  validate_existing_wake
  echo 'An existing wake rollout was found: apply this release with --upgrade.'
fi
if [[ "$MODE" == --check ]]; then cleanup_rehearsal; echo 'Wake rollout preflight passed. No files or services changed.'; exit 0; fi
if [[ "$MODE" == --upgrade ]]; then KIND=upgrade; else KIND=release; fi
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
# Upgrade snapshots are not first-rollout snapshots, so --recover-rollback never mistakes one for the other.
RELEASE="$PRIVATE/assistant-wake-$KIND-$STAMP"
NEW="/Users/$WORKER_USER/Projects/AfterImage-assistant-wake-$STAMP"
[[ ! -e "$NEW" && ! -e "$RELEASE" ]] || fail 'Release destination exists.'
/bin/mkdir -m 700 "$RELEASE"
/bin/cp -p "$BRIDGE_PLIST" "$RELEASE/bridge.plist"
/bin/cp -p "$WORKER_PLIST" "$RELEASE/worker.plist"
for file in "${FILES[@]}"; do
  /bin/mkdir -p "$RELEASE/$(dirname "$file")"
  if [[ -f "$CODE/$file" ]]; then /bin/cp -p "$CODE/$file" "$RELEASE/$file"; else /usr/bin/touch "$RELEASE/$file.absent"; fi
done
BEFORE=$(backup)
echo 'Macserver-only pre-release snapshot created.'
RESTORE="$PRIVATE/migration/assistant-wake-preflight-$$.sqlite"
/usr/bin/sudo -u _afterimage /usr/bin/sqlite3 "$BEFORE" ".backup '$RESTORE'"
# Pre-cutover rehearsal: an older database may predate practice, so migrate the restored
# copy and prove it kept everything in this backup (practice must be empty or identical).
check restore "$RESTORE" "$BEFORE"
/bin/rm -f "$RESTORE" "$RESTORE-wal" "$RESTORE-shm"
cleanup_rehearsal
installed=0; switched=0
rollback() {
  status=$?
  cleanup_rehearsal
  if (( status != 0 && installed )); then
    for file in "${FILES[@]}"; do
      if [[ -f "$RELEASE/$file.absent" ]]; then /bin/rm -f "$CODE/$file"; else /usr/bin/install -o root -g wheel -m 644 "$RELEASE/$file" "$CODE/$file"; fi
    done
    /bin/cp -p "$RELEASE/bridge.plist" "$BRIDGE_PLIST"
    /bin/cp -p "$RELEASE/worker.plist" "$WORKER_PLIST"
    reload_service system "$BRIDGE_LABEL" "$BRIDGE_PLIST" || true
    if (( switched )); then
      reload_service "gui/$(id -u "$WORKER_USER")" "$WORKER_LABEL" "$WORKER_PLIST" || true
    fi
    if [[ "$MODE" == --upgrade ]]; then
      echo 'Service code/configuration restored; authoritative data was not rolled back. The existing wake credential was never changed.' >&2
    else
      echo 'Service code/configuration restored; authoritative data was not rolled back. Retained wake files require inspection before retry.' >&2
    fi
  fi
}
trap rollback EXIT
/usr/bin/install -d -o "$WORKER_USER" -g staff -m 700 "$NEW"
/usr/bin/rsync -a --exclude=node_modules --exclude='.env*' --exclude='.data/' --exclude='.artifacts/' --exclude='.assistant-runtime/' --exclude='.git/' --exclude='.next*/' --exclude='.vercel/' --exclude='*.log' "$CURRENT/" "$NEW/"
# rsync preserves the old release directory owner; this new worker-only copy
# must belong to its existing worker account, without following dependency links.
/usr/sbin/chown -R -P "$WORKER_USER:staff" "$NEW"
/bin/chmod 700 "$NEW"
/usr/bin/sudo -u "$WORKER_USER" /bin/ln -s "$CURRENT/node_modules" "$NEW/node_modules"
# The worker imports learning-ai, assistant-codex and the shared source closure; install all of it.
for dir in worker src src/lib; do /usr/bin/install -d -o "$WORKER_USER" -g staff -m 755 "$NEW/$dir"; done
for file in "${WORKER_FILES[@]}"; do /usr/bin/install -o "$WORKER_USER" -g staff -m 644 "$STAGE/$file" "$NEW/$file"; done
/usr/bin/install -o "$WORKER_USER" -g staff -m 600 "$CURRENT/.env" "$NEW/.env"
if [[ "$MODE" == --upgrade ]]; then
  /usr/bin/install -o "$WORKER_USER" -g staff -m 600 "$CURRENT/.env.assistant-wake" "$NEW/.env.assistant-wake"
else
python3 - "$PRIVATE/assistant-wake.env" "$NEW/.env.assistant-wake" "$WORKER_USER" <<'PY'
import os,pwd,secrets,sys
contents='AFTERIMAGE_ASSISTANT_WAKE_TOKEN='+secrets.token_hex(32)+'\n'
for name,user in ((sys.argv[1],'_afterimage'),(sys.argv[2],sys.argv[3])):
 fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
 with os.fdopen(fd,'w') as f:f.write(contents)
 p=pwd.getpwnam(user);os.chown(name,p.pw_uid,p.pw_gid)
PY
fi
installed=1
for file in "${FILES[@]}"; do /usr/bin/install -o root -g wheel -m 644 "$STAGE/$file" "$CODE/$file"; done
# The first rollout adds the wake credential to the bridge; an upgrade already loads it.
if [[ "$MODE" != --upgrade ]]; then /usr/bin/plutil -insert ProgramArguments.2 -string "--env-file=$PRIVATE/assistant-wake.env" "$BRIDGE_PLIST"; fi
reload_service system "$BRIDGE_LABEL" "$BRIDGE_PLIST"
for attempt in 1 2 3 4 5; do if probe; then break; fi; (( attempt < 5 )) || fail 'Bridge probe failed.'; /bin/sleep 1; done
idle
# The new bridge has created practice tables: before switching the worker, a fresh backup
# must restore to an exact post-cutover copy (rollback above covers a failure here).
AFTER=$(backup)
RESTORE="$PRIVATE/migration/assistant-wake-bridge-$$.sqlite"
/usr/bin/sudo -u _afterimage /usr/bin/sqlite3 "$AFTER" ".backup '$RESTORE'"
check verify "$RESTORE" "$AFTER"
/bin/rm -f "$RESTORE" "$RESTORE-wal" "$RESTORE-shm"
python3 - "$WORKER_PLIST" "$NEW" "$MODE" <<'PY'
import plistlib,sys
with open(sys.argv[1],'rb') as f:p=plistlib.load(f)
p['WorkingDirectory']=sys.argv[2]
if sys.argv[3]!='--upgrade':p['ProgramArguments']=[p['ProgramArguments'][0],'--env-file=.env','--env-file=.env.assistant-wake','--import','tsx','worker/assistant.ts']
with open(sys.argv[1],'wb') as f:plistlib.dump(p,f)
PY
# The loaded LaunchAgent must be re-bootstrapped to pick up changed arguments/directory.
switched=1
reload_service "gui/$(id -u "$WORKER_USER")" "$WORKER_LABEL" "$WORKER_PLIST"
echo 'Bridge installed before assistant worker. Run --verify and inspect live idle request cadence. Previous code, plists and dependency directory retained.'
