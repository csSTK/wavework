import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { renderTargets, RUN_LOCK } from '../src/targets.mjs';

// The script under test is the one `init` installs, written into a throwaway repository and run from there.
const CONFIG = validateConfig({
  baseBranch: 'main',
  checks: [{ name: 'app', dir: '.', whenPaths: ['src/'], focused: 'x', full: 'x' }],
});
const installed = renderTargets(CONFIG).find((t) => t.target === RUN_LOCK);

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'run-lock-'));
  execFileSync('git', ['init', '-q', root]);
  fs.mkdirSync(path.join(root, '.claude/scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, RUN_LOCK), installed.content);
  return root;
}

const sh = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [path.join(cwd, RUN_LOCK), ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const tokenOf = (out) => /token=([0-9a-f]+)/.exec(out)?.[1];

test('the run lock is always installed, verbatim, as a plain module', () => {
  assert.ok(installed, 'run-lock target missing');
  assert.equal(installed.mode, 0o644);
  assert.equal(installed.content, fs.readFileSync(fileURLToPath(new URL('../templates/scripts/run-lock.mjs', import.meta.url)), 'utf8'));
});

test('acquire, held, release with the token, free again', () => {
  const root = repo();
  const first = sh(root, 'acquire', 'wv-abc', '--worktree', '/tmp/wv-abc');
  assert.equal(first.code, 0, first.err);
  const token = tokenOf(first.out);
  assert.match(token, /^[0-9a-f]{8}$/);
  const lock = JSON.parse(fs.readFileSync(path.join(root, '.git/wavework-locks/wv-abc.json'), 'utf8'));
  assert.equal(lock.token, token);
  assert.equal(lock.worktree, '/tmp/wv-abc');

  const second = sh(root, 'acquire', 'wv-abc');
  assert.equal(second.code, 3);
  assert.match(second.out, /^held: unit=wv-abc since=\S+ \(0 min ago\) host=\S+ worktree=\/tmp\/wv-abc$/);
  assert.equal(sh(root, 'status', 'wv-abc').code, 3);
  assert.equal(sh(root, 'acquire', 'wv-other').code, 0, 'other units are independent');

  assert.deepEqual(sh(root, 'release', 'wv-abc', '--token', token), { code: 0, out: 'released', err: '' });
  assert.deepEqual(sh(root, 'status', 'wv-abc'), { code: 0, out: 'free', err: '' });
  assert.equal(sh(root, 'release', 'wv-abc', '--token', token).out, 'not held');
});

test('a wrong token never releases; --force takes over and the old token is then refused', () => {
  const root = repo();
  const old = tokenOf(sh(root, 'acquire', 'wv-abc').out);
  const wrong = sh(root, 'release', 'wv-abc', '--token', 'deadbeef');
  assert.equal(wrong.code, 3);
  assert.equal(sh(root, 'status', 'wv-abc').code, 3, 'lock untouched');

  const taken = sh(root, 'acquire', 'wv-abc', '--force');
  assert.equal(taken.code, 0);
  assert.match(taken.out, /^taken over from held: unit=wv-abc /);
  const fresh = tokenOf(taken.out);
  assert.notEqual(fresh, old);
  assert.equal(sh(root, 'release', 'wv-abc', '--token', old).code, 3, 'the crashed run cannot release the new lock');
  assert.equal(sh(root, 'release', 'wv-abc', '--token', fresh).code, 0);
});

test('the lock lives in the git common dir, so a linked worktree sees it', () => {
  const root = repo();
  execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const wt = `${root}-wt`;
  execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'side', wt]);
  fs.mkdirSync(path.join(wt, '.claude/scripts'), { recursive: true });
  fs.writeFileSync(path.join(wt, RUN_LOCK), installed.content);
  assert.equal(sh(root, 'acquire', 'wv-abc').code, 0);
  assert.equal(sh(wt, 'acquire', 'wv-abc').code, 3);
});

test('of many sessions acquiring at once, exactly one gets the lock', async () => {
  const root = repo();
  const runs = Array.from({ length: 8 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, RUN_LOCK), 'acquire', 'wv-race'], { cwd: root });
    child.on('close', resolve);
  }));
  const codes = await Promise.all(runs);
  assert.equal(codes.filter((c) => c === 0).length, 1, `exit codes: ${codes}`);
  assert.equal(codes.filter((c) => c === 3).length, 7);
});

test('a torn lock file still counts as held', () => {
  const root = repo();
  fs.mkdirSync(path.join(root, '.git/wavework-locks'));
  fs.writeFileSync(path.join(root, '.git/wavework-locks/wv-abc.json'), '{"unit": "wv-');
  assert.deepEqual(sh(root, 'acquire', 'wv-abc'), { code: 3, out: 'held: unreadable lock file', err: '' });
});

test('usage errors exit 2', async () => {
  const root = repo();
  for (const args of [[], ['lock', 'wv-abc'], ['acquire'], ['acquire', '../etc'], ['acquire', 'wv-abc', '--token', 'x'], ['release', 'wv-abc'], ['status', 'wv-abc', '--force']]) {
    const r = sh(root, ...args);
    assert.equal(r.code, 2, `args ${JSON.stringify(args)}: ${r.out}`);
    assert.match(r.err, /^run-lock: /);
  }
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'run-lock-nogit-'));
  const r = spawnSync(process.execPath, [path.join(root, RUN_LOCK), 'status', 'wv-abc'], { cwd: outside, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not inside a git repository/);
  // importing the module runs nothing
  const mod = await import(pathToFileURL(path.join(root, RUN_LOCK)).href);
  assert.equal(typeof mod.run, 'function');
});
