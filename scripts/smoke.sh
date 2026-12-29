#!/usr/bin/env bash
# Smoke run of the packed wavework CLI, as a consumer repository would use it.
#
# Packs the package, installs the tarball into two throwaway git repositories and runs the
# commands that README.md documents, checking exit codes and the files they write. Used by the
# CI "smoke" job and locally (`bash scripts/smoke.sh`). Not part of the npm package (scripts/ is
# not in "files" in package.json).
#
# Coverage map (test/readme.test.mjs checks that every README command is a step here or is
# covered by a test file):
#   `npx wavework dashboard`  is not run here (it starts a long-running server). It is covered by
#                             test/dashboard-cli.test.mjs.
#
# Bash 3.2 compatible (macOS default) and bash 5 (CI).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/wavework-smoke.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

fail() {
  echo "smoke: FAIL: $*" >&2
  exit 1
}

# step "<label>": prints the README command the following lines run.
step() {
  echo "+ $1"
}

# expect_exit <code> "<label>" <command...>: runs the command and checks its exit code.
expect_exit() {
  local want="$1" label="$2" got=0
  shift 2
  echo "+ $label    (expect exit $want)"
  "$@" || got=$?
  [ "$got" -eq "$want" ] || fail "\"$label\" exited $got, expected $want"
}

assert_file() {
  local f
  for f in "$@"; do
    [ -f "$f" ] || fail "missing file: $f"
  done
}

# new_repo <dir>: a git repository with the packed wavework installed as a dev dependency.
new_repo() {
  mkdir -p "$1"
  git -C "$1" init -q -b main
  printf '{\n  "name": "smoke-consumer",\n  "version": "0.0.0",\n  "private": true\n}\n' > "$1/package.json"
  (cd "$1" && step "npm i -D <tarball>" && npm i -D "$TARBALL" --no-audit --no-fund >/dev/null) \
    || fail "npm install of the packed tarball failed"
}

VERSION="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$ROOT/package.json")"

echo "== pack"
PACK_DIR="$WORK/pack"
mkdir -p "$PACK_DIR"
(cd "$ROOT" && npm pack --pack-destination "$PACK_DIR" --ignore-scripts >/dev/null)
TARBALL="$(ls "$PACK_DIR"/wavework-*.tgz)"
echo "packed $(basename "$TARBALL") (version $VERSION)"

echo "== repository A: bare init (starter config from origin/HEAD)"
A="$WORK/bare"
new_repo "$A"
git -C "$A" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
cd "$A"
step "npx wavework --version"
[ "$(npx wavework --version)" = "$VERSION" ] || fail "--version does not print $VERSION"
expect_exit 0 "npx wavework init" npx wavework init
assert_file .claude/wavework.json .claude/wavework.lock.json .claude/skills/next-task/SKILL.md
grep -q '"baseBranch": "main"' .claude/wavework.json || fail "starter config does not take baseBranch from origin/HEAD"
expect_exit 1 "npx wavework init" npx wavework init

echo "== repository B: init with --config, update, locally edited file"
B="$WORK/fixture"
new_repo "$B"
cd "$B"
expect_exit 0 "npx wavework init --config <file>" npx wavework init --config "$ROOT/test/fixtures/minimal.wavework.json"
cmp -s .claude/wavework.json "$ROOT/test/fixtures/minimal.wavework.json" || fail "--config file was not copied to .claude/wavework.json"
assert_file \
  .claude/skills/next-task/SKILL.md \
  .claude/skills/watch-ci/SKILL.md \
  .claude/agents/implementer-sonnet.md \
  .claude/agents/implementer-haiku.md \
  .claude/scripts/red-green-check.sh \
  .claude/scripts/run-lock.mjs \
  .claude/scripts/beads-sync.mjs \
  .claude/wavework/dashboard/server.mjs \
  .claude/wavework/dashboard/config.json \
  .claude/settings.json
grep -q 'dashboard/hooks/session-start.mjs' .claude/settings.json || fail "dashboard hooks not registered in settings.json"

cp .claude/wavework.lock.json "$WORK/lock.before"
expect_exit 0 "npx wavework update --dry-run" npx wavework update --dry-run
cmp -s .claude/wavework.lock.json "$WORK/lock.before" || fail "--dry-run changed the lock file"
expect_exit 0 "npx wavework update" npx wavework update

# A locally edited skill whose upstream version changed: the edit is kept and the new version is
# written next to it as .wavework-new. The upstream change is simulated by setting the lock hash to
# one that matches neither the edited file nor the new template.
printf '\nlocal edit\n' >> .claude/skills/next-task/SKILL.md
node -e '
  const fs = require("fs");
  const lock = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  lock.files["skills/next-task/SKILL.md"] = "0".repeat(64);
  fs.writeFileSync(process.argv[1], JSON.stringify(lock, null, 2) + "\n");
' .claude/wavework.lock.json
expect_exit 2 "npx wavework update" npx wavework update
assert_file .claude/skills/next-task/SKILL.md.wavework-new
grep -q 'local edit' .claude/skills/next-task/SKILL.md || fail "the locally edited file was overwritten"

echo "== repository C: init --adopt (identical, differing and missing files)"
C="$WORK/adopt"
new_repo "$C"
cd "$C"
# Existing hand-written files: one identical to what wavework renders (copied from repository B), one different.
mkdir -p .claude/skills/next-task .claude/skills/watch-ci
cp "$B/.claude/skills/watch-ci/SKILL.md" .claude/skills/watch-ci/SKILL.md
printf 'my own next-task\n' > .claude/skills/next-task/SKILL.md
cp .claude/skills/next-task/SKILL.md "$WORK/next-task.mine"
expect_exit 2 "npx wavework init --adopt --dry-run" npx wavework init --adopt --dry-run --config "$ROOT/test/fixtures/minimal.wavework.json"
[ ! -e .claude/wavework.lock.json ] || fail "--adopt --dry-run wrote the lock"
[ ! -e .claude/skills/next-task/SKILL.md.wavework-new ] || fail "--adopt --dry-run wrote a .wavework-new file"
expect_exit 2 "npx wavework init --adopt" npx wavework init --adopt --config "$ROOT/test/fixtures/minimal.wavework.json"
cmp -s .claude/skills/next-task/SKILL.md "$WORK/next-task.mine" || fail "--adopt changed the differing file"
assert_file .claude/skills/next-task/SKILL.md.wavework-new .claude/wavework.lock.json .claude/agents/implementer-sonnet.md
expect_exit 2 "npx wavework update" npx wavework update
rm .claude/skills/next-task/SKILL.md.wavework-new
expect_exit 0 "npx wavework update" npx wavework update
expect_exit 1 "npx wavework init --adopt" npx wavework init --adopt

echo "== repository D: init --adopt where every existing file is identical"
D="$WORK/adopt-identical"
new_repo "$D"
cd "$D"
expect_exit 0 "npx wavework init --config <file>" npx wavework init --config "$ROOT/test/fixtures/minimal.wavework.json"
rm .claude/wavework.lock.json .claude/settings.json
expect_exit 0 "npx wavework init --adopt" npx wavework init --adopt
assert_file .claude/wavework.lock.json
expect_exit 0 "npx wavework update" npx wavework update

echo "== repository E: folder code map layout (index.md required, checker installed and runnable)"
E="$WORK/code-map"
new_repo "$E"
cd "$E"
node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  config.codeMap = { path: "docs/code-map" };
  fs.writeFileSync("folder.wavework.json", JSON.stringify(config, null, 2) + "\n");
' "$ROOT/test/fixtures/minimal.wavework.json"
expect_exit 1 "npx wavework init --config <file> (folder code map without index.md)" npx wavework init --config folder.wavework.json
[ ! -e .claude/wavework.lock.json ] || fail "init wrote the lock although docs/code-map/index.md is missing"
mkdir -p docs/code-map
printf '# Code map\n\n| Path prefix | Map file |\n|---|---|\n| root files | [root.md](root.md) |\n' > docs/code-map/index.md
printf -- '- package.json: package manifest\n' > docs/code-map/root.md
expect_exit 0 "npx wavework init --config <file> (folder code map)" npx wavework init --config folder.wavework.json
assert_file .claude/scripts/code-map-check.mjs
grep -q 'code-map-check.mjs docs/code-map --max 160' .claude/skills/next-task-finish/SKILL.md || fail "next-task-finish does not run the checker"
expect_exit 0 "node .claude/scripts/code-map-check.mjs docs/code-map" node .claude/scripts/code-map-check.mjs docs/code-map
printf -- '- missing.txt: not there\n' >> docs/code-map/root.md
expect_exit 1 "node .claude/scripts/code-map-check.mjs docs/code-map (violation)" node .claude/scripts/code-map-check.mjs docs/code-map
node -e '
  const fs = require("fs");
  const config = JSON.parse(fs.readFileSync(".claude/wavework.json", "utf8"));
  config.codeMap = { path: "docs/CODE_MAP.md" };
  fs.writeFileSync(".claude/wavework.json", JSON.stringify(config, null, 2) + "\n");
'
expect_exit 0 "npx wavework update (back to the single-file layout)" npx wavework update
[ ! -e .claude/scripts/code-map-check.mjs ] || fail "update did not remove the checker after switching to the file layout"

echo "smoke: OK (wavework $VERSION, node $(node -v))"
