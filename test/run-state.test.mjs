import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { renderTargets, RUN_STATE } from '../src/targets.mjs';

// The script under test is the one `init` installs, written into a throwaway repository and run from there.
const CONFIG = validateConfig({
  baseBranch: 'main',
  checks: [{ name: 'app', dir: '.', whenPaths: ['src/'], focused: 'x', full: 'x' }],
});
const installed = renderTargets(CONFIG).find((t) => t.target === RUN_STATE);

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A main checkout with one commit on main, origin/main pointing at it, and a run worktree on epic/wv-e1-x. */
function repo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'run-state-'));
  const main = path.join(base, 'main');
  fs.mkdirSync(main);
  g(main, 'init', '-q', '-b', 'main');
  g(main, 'config', 'user.email', 't@example.com');
  g(main, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(main, '.claude/scripts'), { recursive: true });
  fs.writeFileSync(path.join(main, RUN_STATE), installed.content);
  fs.mkdirSync(path.join(main, 'src'));
  fs.writeFileSync(path.join(main, 'src/a.txt'), 'a\n');
  fs.writeFileSync(path.join(main, 'src/b.txt'), 'b\n');
  g(main, 'add', '-A');
  g(main, 'commit', '-qm', 'init');
  g(main, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const wt = path.join(base, 'main-wv-e1');
  g(main, 'worktree', 'add', '-q', '-b', 'epic/wv-e1-x', wt, 'origin/main');
  return { main, wt };
}

const rs = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [path.join(cwd, RUN_STATE), ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const stateOf = (main, unit) => JSON.parse(fs.readFileSync(path.join(main, '.git/wavework-runs', `${unit}.json`), 'utf8'));
const start = (main, wt) => rs(main, 'start', 'wv-e1', '--kind', 'next-task', '--branch', 'epic/wv-e1-x', '--worktree', wt, '--base', 'origin/main');

function commitChild(wt, bead, file, text) {
  fs.writeFileSync(path.join(wt, file), text);
  g(wt, 'add', '-A');
  g(wt, 'commit', '-qm', `Child ${bead} (${bead})`);
}

test('run-state is always installed, verbatim, as a plain module', () => {
  assert.ok(installed, 'run-state target missing');
  assert.equal(installed.mode, 0o644);
  assert.equal(installed.content, fs.readFileSync(fileURLToPath(new URL('../templates/scripts/run-state.mjs', import.meta.url)), 'utf8'));
});

test('start creates the state; a second start before the end resumes it and keeps the children', () => {
  const { main, wt } = repo();
  const first = start(main, wt);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^started\n/);
  assert.equal(rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'planned', '--wave', '1', '--model', 'sonnet', '--files', 'src/a.txt').code, 0);
  const again = start(main, wt);
  assert.match(again.out, /^resumed\n/);
  assert.match(again.out, /- wv-e1\.1: planned, wave 1, sonnet/);
  assert.deepEqual(stateOf(main, 'wv-e1').children['wv-e1.1'].files, ['src/a.txt']);
});

test('child rejects unknown statuses and values; running again drops the facts of the earlier attempt', () => {
  const { main, wt } = repo();
  start(main, wt);
  assert.equal(rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'done').code, 2);
  assert.equal(rs(main, 'child', 'wv-e1', 'wv-e1.1', '--review', 'OK').code, 2);
  assert.equal(rs(main, 'child', 'wv-e1', 'bad id!').code, 2);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'running', '--round', '1', '--review', 'FIX', '--red-green', 'ok', '--tests', 'pass');
  assert.equal(stateOf(main, 'wv-e1').children['wv-e1.1'].redGreen, 'ok');
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'running');
  const ch = stateOf(main, 'wv-e1').children['wv-e1.1'];
  assert.equal(ch.review, undefined);
  assert.equal(ch.redGreen, undefined);
});

test('verify passes only with a commit, a review PASS, a red-green result and passing tests per committed child', () => {
  const { main, wt } = repo();
  start(main, wt);
  commitChild(wt, 'wv-e1.1', 'src/a.txt', 'A\n');
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'committed', '--review', 'PASS', '--red-green', 'ok');
  let v = rs(main, 'verify', 'wv-e1');
  assert.equal(v.code, 1);
  assert.match(v.out, /FAIL wv-e1\.1: committed without passing focused tests/);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--tests', 'pass');
  v = rs(main, 'verify', 'wv-e1');
  assert.equal(v.code, 0, v.out);
  assert.equal(v.out, 'verify: ok');

  // A committed child without its commit, uncommitted changes, and a blocked child whose work got committed all fail.
  rs(main, 'child', 'wv-e1', 'wv-e1.2', '--status', 'committed', '--review', 'PASS', '--red-green', 'exception', '--tests', 'pass');
  rs(main, 'child', 'wv-e1', 'wv-e1.3', '--status', 'blocked', '--reason', 'retry cap');
  commitChild(wt, 'wv-e1.3', 'src/b.txt', 'B\n');
  fs.writeFileSync(path.join(wt, 'src/c.txt'), 'c\n');
  v = rs(main, 'verify', 'wv-e1');
  assert.equal(v.code, 1);
  assert.match(v.out, /FAIL uncommitted changes in the worktree/);
  assert.match(v.out, /FAIL wv-e1\.2: committed, but no commit "\(wv-e1\.2\)"/);
  assert.match(v.out, /FAIL wv-e1\.3: status blocked, but origin\/main\.\.HEAD has its commit/);
});

test('verify matches the bead exactly: wv-e1.1 is not satisfied by a commit for wv-e1.12', () => {
  const { main, wt } = repo();
  start(main, wt);
  commitChild(wt, 'wv-e1.12', 'src/a.txt', 'A\n');
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'committed', '--review', 'PASS', '--red-green', 'ok', '--tests', 'pass');
  rs(main, 'child', 'wv-e1', 'wv-e1.12', '--status', 'committed', '--review', 'PASS', '--red-green', 'ok', '--tests', 'pass');
  const v = rs(main, 'verify', 'wv-e1');
  assert.match(v.out, /FAIL wv-e1\.1: committed, but no commit/);
  assert.doesNotMatch(v.out, /wv-e1\.12:/);
});

test('save-wip --clean keeps a blocked child\'s work under a ref and resets its files; restore-wip brings it back in a new worktree', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'blocked', '--files', 'src/a.txt,src/new');
  rs(main, 'child', 'wv-e1', 'wv-e1.2', '--status', 'running', '--files', 'src/b.txt');
  fs.writeFileSync(path.join(wt, 'src/a.txt'), 'half done\n');
  fs.mkdirSync(path.join(wt, 'src/new'));
  fs.writeFileSync(path.join(wt, 'src/new/n.txt'), 'new file\n');
  fs.writeFileSync(path.join(wt, 'src/b.txt'), 'other child\n');

  const saved = rs(main, 'save-wip', 'wv-e1', 'wv-e1.1', '--clean');
  assert.equal(saved.code, 0, saved.err);
  assert.match(saved.out, /saved wv-e1\.1's uncommitted work as refs\/wavework\/wip\/wv-e1\.1; reset 2 path\(s\) to HEAD/);
  assert.equal(fs.readFileSync(path.join(wt, 'src/a.txt'), 'utf8'), 'a\n');
  assert.equal(fs.existsSync(path.join(wt, 'src/new/n.txt')), false);
  assert.equal(fs.readFileSync(path.join(wt, 'src/b.txt'), 'utf8'), 'other child\n', 'another child\'s files are untouched');
  assert.equal(g(wt, 'diff', '--cached', '--name-only'), '', 'the index is untouched');
  assert.equal(g(main, 'show', 'refs/wavework/wip/wv-e1.1:src/a.txt'), 'half done');

  // The run lands without it; the rerun works in a fresh worktree from the new base.
  fs.writeFileSync(path.join(wt, 'src/b.txt'), 'b\n');
  g(main, 'worktree', 'remove', wt);
  const wt2 = path.join(path.dirname(main), 'main-wv-e1-again');
  g(main, 'worktree', 'add', '-q', '-b', 'epic/wv-e1-y', wt2, 'origin/main');
  rs(main, 'start', 'wv-e1', '--kind', 'next-task', '--branch', 'epic/wv-e1-y', '--worktree', wt2, '--base', 'origin/main');
  const restored = rs(main, 'restore-wip', 'wv-e1', 'wv-e1.1');
  assert.equal(restored.code, 0, restored.out);
  assert.equal(fs.readFileSync(path.join(wt2, 'src/a.txt'), 'utf8'), 'half done\n');
  assert.equal(fs.readFileSync(path.join(wt2, 'src/new/n.txt'), 'utf8'), 'new file\n');
  assert.equal(g(wt2, 'diff', '--cached', '--name-only'), '', 'restored work is left unstaged');
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/wavework/wip/wv-e1.1'], { cwd: main }).status, 1, 'the ref is gone');
  assert.match(rs(main, 'restore-wip', 'wv-e1', 'wv-e1.1').out, /no saved work/);
});

test('save-wip needs the child\'s file set', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'blocked');
  const r = rs(main, 'save-wip', 'wv-e1', 'wv-e1.1');
  assert.equal(r.code, 2);
  assert.match(r.err, /no --files recorded/);
});

test('pushed lands the committed children; end writes the result file for whoever started the run', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'committed');
  rs(main, 'child', 'wv-e1', 'wv-e1.2', '--status', 'blocked', '--reason', 'spec: criterion 2 contradicts CLAUDE.md', '--question', 'Which one wins?');
  rs(main, 'child', 'wv-e1', 'wv-e1.3', '--status', 'skipped');
  rs(main, 'backup', 'wv-e1', '--sha', 'aaa111');
  rs(main, 'pushed', 'wv-e1', '--sha', 'bbb222');
  assert.equal(rs(main, 'end', 'wv-e1', '--result', 'finished').code, 2);
  const end = rs(main, 'end', 'wv-e1', '--result', 'needs_decision', '--reason', 'one spec question');
  assert.equal(end.code, 0, end.err);
  const result = JSON.parse(fs.readFileSync(path.join(main, '.git/wavework-runs/wv-e1.result.json'), 'utf8'));
  assert.equal(result.result, 'needs_decision');
  assert.equal(result.pushed, 'bbb222');
  assert.equal(result.backup, 'aaa111');
  assert.deepEqual(result.landed, ['wv-e1.1']);
  assert.deepEqual(result.blocked, [{ bead: 'wv-e1.2', reason: 'spec: criterion 2 contradicts CLAUDE.md', wip: null }]);
  assert.deepEqual(result.skipped, ['wv-e1.3']);
  assert.deepEqual(result.questions, [{ bead: 'wv-e1.2', question: 'Which one wins?' }]);

  // An ended run whose worktree is gone (it pushed and cleaned up) starts fresh.
  g(main, 'worktree', 'remove', '--force', wt);
  g(main, 'worktree', 'add', '-q', '-b', 'epic/wv-e1-z', wt, 'origin/main');
  assert.match(rs(main, 'start', 'wv-e1', '--kind', 'next-task', '--branch', 'epic/wv-e1-z', '--worktree', wt, '--base', 'origin/main').out, /^started\n/);
  assert.deepEqual(stateOf(main, 'wv-e1').children, {});
});

test('hook: silent without unfinished runs; after a restart it tells the model to continue, at startup only where to resume', () => {
  const { main, wt } = repo();
  const hook = (source) => spawnSync(process.execPath, [path.join(main, RUN_STATE), 'hook'], { cwd: main, encoding: 'utf8', input: JSON.stringify({ cwd: wt, source }) });
  assert.equal(hook('startup').stdout, '');
  start(main, wt);
  rs(main, 'step', 'wv-e1', 'wave-2');
  const resumed = JSON.parse(hook('resume').stdout);
  assert.equal(resumed.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(resumed.hookSpecificOutput.additionalContext, /wv-e1 \(next-task\): step wave-2/);
  assert.match(resumed.hookSpecificOutput.additionalContext, /continue it now without waiting for the user/);
  assert.match(resumed.systemMessage, /^wavework: a run is not finished:\n- wv-e1/);
  const fresh = JSON.parse(hook('startup').stdout);
  assert.doesNotMatch(fresh.hookSpecificOutput.additionalContext, /continue it now/);
  assert.match(fresh.hookSpecificOutput.additionalContext, /run its skill again with the same ID/);
  rs(main, 'end', 'wv-e1', '--result', 'ok');
  assert.equal(hook('resume').stdout, '');
});

test('hook never fails the session, even outside a repository or with bad input', () => {
  const { main } = repo();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'run-state-outside-'));
  for (const input of ['not json', JSON.stringify({ cwd: outside })]) {
    const r = spawnSync(process.execPath, [path.join(main, RUN_STATE), 'hook'], { cwd: outside, encoding: 'utf8', input });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('usage errors exit 2: no state, unknown command, missing options', () => {
  const { main, wt } = repo();
  assert.equal(rs(main, 'show', 'wv-e1').code, 2);
  assert.equal(rs(main, 'frobnicate', 'wv-e1').code, 2);
  assert.equal(rs(main, 'start', 'wv-e1', '--kind', 'next-task', '--worktree', wt, '--base', 'origin/main').code, 2);
  assert.equal(rs(main, 'start', 'wv-e1', '--kind', 'batch', '--branch', 'b', '--worktree', wt, '--base', 'origin/main').code, 2);
  assert.match(rs(main, 'list').out, /^no runs$/);
});

test('end without a state still writes a result file (a run that stopped before start)', () => {
  const { main } = repo();
  const r = rs(main, 'end', 'wv-e9', '--result', 'stopped', '--reason', 'lock held by another run');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /no run state/);
  const result = JSON.parse(fs.readFileSync(path.join(main, '.git/wavework-runs/wv-e9.result.json'), 'utf8'));
  assert.equal(result.result, 'stopped');
  assert.equal(result.reason, 'lock held by another run');
  assert.deepEqual(result.blocked, []);
  assert.equal(fs.existsSync(path.join(main, '.git/wavework-runs/wv-e9.json')), false, 'no state is invented');
});

test('a run that stopped keeps its state: a rerun in the same worktree resumes it; re-planning keeps committed children', () => {
  const { main, wt } = repo();
  start(main, wt);
  commitChild(wt, 'wv-e1.1', 'src/a.txt', 'A\n');
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'committed', '--review', 'PASS', '--red-green', 'ok', '--tests', 'pass');
  rs(main, 'end', 'wv-e1', '--result', 'stopped', '--reason', 'gate failed');
  const again = start(main, wt);
  assert.match(again.out, /^resumed\n/);
  assert.equal(stateOf(main, 'wv-e1').ended, null);
  const replan = rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'planned', '--wave', '1');
  assert.match(replan.out, /kept: already committed/);
  const ch = stateOf(main, 'wv-e1').children['wv-e1.1'];
  assert.equal(ch.status, 'committed');
  assert.equal(ch.review, 'PASS');
  assert.equal(rs(main, 'verify', 'wv-e1').code, 0);
});

test('end --result-only writes the result and leaves another live run\'s state alone', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'running');
  const r = rs(main, 'end', 'wv-e1', '--result', 'needs_decision', '--reason', 'lock held', '--result-only');
  assert.equal(r.code, 0, r.err);
  assert.equal(stateOf(main, 'wv-e1').ended, null, 'the live run is not ended');
  assert.equal(stateOf(main, 'wv-e1').children['wv-e1.1'].status, 'running');
  assert.equal(JSON.parse(fs.readFileSync(path.join(main, '.git/wavework-runs/wv-e1.result.json'), 'utf8')).reason, 'lock held');
});

test('save-wip skips planned files the child never created', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'blocked', '--files', 'src/a.txt,src/never.txt');
  fs.writeFileSync(path.join(wt, 'src/a.txt'), 'half\n');
  const r = rs(main, 'save-wip', 'wv-e1', 'wv-e1.1', '--clean');
  assert.equal(r.code, 0, r.err);
  assert.equal(g(main, 'show', 'refs/wavework/wip/wv-e1.1:src/a.txt'), 'half');
  assert.equal(g(wt, 'status', '--porcelain'), '');
  rs(main, 'child', 'wv-e1', 'wv-e1.2', '--status', 'blocked', '--files', 'src/none.txt');
  assert.match(rs(main, 'save-wip', 'wv-e1', 'wv-e1.2').out, /none of its files exist; nothing to save/);
});

test('restore-wip that does not apply cleanly changes nothing and keeps the ref', () => {
  const { main, wt } = repo();
  start(main, wt);
  rs(main, 'child', 'wv-e1', 'wv-e1.1', '--status', 'blocked', '--files', 'src/a.txt');
  fs.writeFileSync(path.join(wt, 'src/a.txt'), 'saved version\n');
  rs(main, 'save-wip', 'wv-e1', 'wv-e1.1', '--clean');
  fs.writeFileSync(path.join(wt, 'src/a.txt'), 'someone else changed it\n');
  const r = rs(main, 'restore-wip', 'wv-e1', 'wv-e1.1');
  assert.equal(r.code, 1);
  assert.match(r.out, /does not apply cleanly to this worktree; nothing changed/);
  assert.equal(fs.readFileSync(path.join(wt, 'src/a.txt'), 'utf8'), 'someone else changed it\n');
  assert.equal(g(wt, 'diff', '--cached', '--name-only'), '');
  assert.equal(g(main, 'show', 'refs/wavework/wip/wv-e1.1:src/a.txt'), 'saved version');
});
