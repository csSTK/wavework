// beads-sync.mjs against the real `bd`: two clones of one throwaway database that diverge. Skipped without bd >= 1.4.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCollision, lostFields, missingLines } from '../templates/scripts/beads-sync.mjs';

const SCRIPT = fileURLToPath(new URL('../templates/scripts/beads-sync.mjs', import.meta.url));
const version = /(\d+)\.(\d+)/.exec(spawnSync('bd', ['--version'], { encoding: 'utf8' }).stdout ?? '');
const skip = version && (+version[1] > 1 || +version[2] >= 4) ? false : 'needs bd 1.4 or newer';

const env = (home) => ({ ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', BD_NON_INTERACTIVE: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });

function clone(root, name) {
  const cwd = path.join(root, name);
  const exec = (cmd, args) => spawnSync(cmd, args, { cwd, env: env(path.join(root, 'home')), encoding: 'utf8' });
  const bd = (...args) => {
    const r = exec('bd', args);
    assert.equal(r.status, 0, `bd ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  return { cwd, exec, bd, sync: (...args) => exec(process.execPath, [SCRIPT, ...args]),
    all: () => new Map(bd('export', '--all').split('\n').map((l) => JSON.parse(l)).filter((b) => b.id).map((b) => [b.id, b])) };
}

// `bd init` takes most of the time: done once, then copied for every test.
let seed;
function makeSeed() {
  const root = mkdtempSync(path.join(tmpdir(), 'beads-sync-seed-'));
  mkdirSync(path.join(root, 'home'));
  mkdirSync(path.join(root, 'a'));
  const a = clone(root, 'a');
  a.exec('git', ['init', '-q']);
  a.exec('git', ['config', 'user.name', 't']);
  a.exec('git', ['config', 'user.email', 't@example.invalid']);
  a.bd('init', '--prefix', 't', '--non-interactive');
  seed = { root, epic: a.bd('create', 'Standing findings', '-t', 'epic', '--silent'), task: a.bd('create', 'A task', '--silent') };
}

/** Two clones, a and b, of one shared database that holds an epic and a task. */
function clones(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'beads-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(seed.root, root, { recursive: true });
  const a = clone(root, 'a');
  a.bd('dolt', 'remote', 'add', 'origin', `file://${path.join(root, 'remote')}`);
  a.bd('dolt', 'push');
  cpSync(a.cwd, path.join(root, 'b'), { recursive: true });
  return { a, b: clone(root, 'b'), epic: seed.epic, task: seed.task };
}
const wait = () => new Promise((r) => { setTimeout(r, 1100); }); // creation times have a resolution of one second
const titles = (all) => [...all.values()].map((b) => b.title).sort();

describe('against the real bd', { concurrency: 3, skip }, () => {
  before(makeSeed);
  after(() => rmSync(seed.root, { recursive: true, force: true }));

test('one ID for two beads: both survive with their own labels and links, on both clones', async (t) => {
  const { a, b, epic, task } = clones(t);
  const id = a.bd('create', 'from a', '--parent', epic, '-l', 'finding,model:sonnet', '--silent');
  a.bd('dolt', 'push');
  await wait();
  assert.equal(b.bd('create', 'from b', '--parent', epic, '-l', 'finding,model:haiku', '--deps', `discovered-from:${task}`, '--silent'), id);
  const waiting = b.bd('create', 'waits for b', '--deps', `blocked-by:${id}`, '--silent');
  const r = b.sync('push');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`${id.replace('.', '\\.')} is another bead in the shared database`));
  assert.equal(a.sync('pull').status, 0);
  for (const all of [a.all(), b.all()]) {
    assert.deepEqual(titles(all), ['A task', 'Standing findings', 'from a', 'from b', 'waits for b']);
    assert.equal(all.get(id).title, 'from a');
    assert.deepEqual(all.get(id).labels, ['finding', 'model:sonnet']);
    const moved = [...all.values()].find((x) => x.title === 'from b');
    assert.deepEqual(moved.labels, ['finding', 'model:haiku']);
    assert.deepEqual(moved.dependencies.map((d) => d.depends_on_id).sort(), [epic, task].sort());
    assert.deepEqual(all.get(waiting).dependencies.map((d) => d.depends_on_id), [moved.id]);
  }
});

test('findings created without --parent and moved under the epic never collide', async (t) => {
  const { a, b, epic } = clones(t);
  for (const c of [a, b]) c.bd('update', c.bd('create', 'finding', '--silent'), '--parent', epic);
  a.bd('dolt', 'push');
  const r = b.sync('push');
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /another bead/);
  assert.equal(b.all().size, 4);
});

test('the same bead changed on both sides: exit 3 and nothing lost; --published-wins keeps the notes and the close', async (t) => {
  const { a, b, task } = clones(t);
  const since = new Date(Date.now() - 1000).toISOString();
  a.bd('update', task, '--append-notes', 'note from a');
  a.bd('dolt', 'push');
  b.bd('update', task, '--append-notes', 'note from b');
  b.bd('close', task, '--reason', 'Done in abc123');
  const strict = b.sync('push');
  assert.equal(strict.status, 3, strict.stderr);
  assert.match(strict.stderr, new RegExp(`${task} \\(notes`));
  assert.equal(b.all().get(task).status, 'closed');
  const r = b.sync('push', '--published-wins', '--since', since);
  assert.equal(r.status, 0, r.stderr);
  a.sync('pull');
  const bead = a.all().get(task);
  assert.equal(bead.status, 'closed');
  assert.equal(bead.close_reason, 'Done in abc123');
  assert.match(bead.notes, /note from a/);
  assert.match(bead.notes, /note from b/);
});

test('only bookkeeping differs: merged without a person, a close on either side stays', async (t) => {
  const { a, b, epic, task } = clones(t);
  // bd settles status changes itself, but not for any bead once one of them has a real conflict: here `t-same`.
  b.bd('update', task, '--claim');
  a.bd('update', epic, '--claim');
  await wait();
  a.bd('close', task, '--reason', 'Done by a');
  a.bd('create', 'recovered', '--id', 't-same', '--silent');
  a.bd('dolt', 'push');
  await wait();
  b.bd('close', epic, '--reason', 'Done by b');
  b.bd('create', 'recovered', '--id', 't-same', '--silent');
  assert.match(b.exec('bd', ['dolt', 'pull']).stderr, /merge conflicts/);
  const r = b.sync('push');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /merged \d bead\(s\) changed on both sides/);
  assert.equal(a.sync('pull').status, 0);
  for (const all of [a.all(), b.all()]) {
    assert.equal(all.get(task).close_reason, 'Done by a');
    assert.equal(all.get(epic).close_reason, 'Done by b');
    assert.equal(all.size, 3);
  }
});

test('one bead created again under its old ID is not duplicated', async (t) => {
  const { a, b } = clones(t);
  a.bd('create', 'recovered', '--id', 't-same', '--silent');
  a.bd('dolt', 'push');
  await wait();
  b.bd('create', 'recovered', '--id', 't-same', '--silent');
  const r = b.sync('push');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(titles(b.all()), ['A task', 'Standing findings', 'recovered']);
});

test('a collision and a changed bead in one sync', async (t) => {
  const { a, b, epic, task } = clones(t);
  const since = new Date(Date.now() - 1000).toISOString();
  a.bd('create', 'from a', '--parent', epic, '--silent');
  a.bd('update', task, '--append-notes', 'note from a');
  a.bd('dolt', 'push');
  await wait();
  b.bd('create', 'from b', '--parent', epic, '--silent');
  b.bd('close', task, '--reason', 'Done');
  const r = b.sync('push', '--published-wins', '--since', since);
  assert.equal(r.status, 0, r.stderr);
  const all = b.all();
  assert.deepEqual(titles(all), ['A task', 'Standing findings', 'from a', 'from b']);
  assert.equal(all.get(task).status, 'closed');
  assert.match(all.get(task).notes, /note from a/);
});
});

test('a bd older than the database: exit 4 with the reason', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'beads-sync-old-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'bd'), '#!/bin/sh\necho "Error: schema version mismatch: database is at v74, binary knows up to v66" >&2\nexit 1\n');
  chmodSync(path.join(dir, 'bd'), 0o755);
  const r = spawnSync(process.execPath, [SCRIPT, 'pull'], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
  assert.equal(r.status, 4);
  assert.match(r.stderr, /database is at v74.*Upgrade bd/);
});

test('usage errors exit 2', () => {
  for (const args of [[], ['sync'], ['push', '--published-wins'], ['pull', '--force']]) {
    assert.equal(spawnSync(process.execPath, [SCRIPT, ...args]).status, 2, args.join(' '));
  }
});

test('helpers: collision by creation time, missing note lines', () => {
  assert.equal(isCollision({ ours: { created_at: '1' }, published: { created_at: '2', title: 'x' } }), true);
  assert.equal(isCollision({ ours: { created_at: '1', title: 'x' }, published: { created_at: '2', title: 'x' } }), false);
  assert.equal(isCollision({ ours: { created_at: '1' }, published: { created_at: '1', title: 'x' } }), false);
  const bead = { title: 'x', status: 'open', notes: 'n', labels: ['l'], dependencies: [{ type: 'blocks', depends_on_id: 'y' }] };
  assert.deepEqual(lostFields(bead, { ...bead, status: 'closed', assignee: 'z', labels: ['l', 'm'] }), []);
  assert.deepEqual(lostFields(bead, { title: 'x', status: 'open' }), ['notes', 'labels', 'dependencies']);
  assert.deepEqual(lostFields({ ...bead, title: 'mine' }, bead), ['title']);
  assert.deepEqual(lostFields(bead, undefined), ['the whole bead']);
  const closed = { ...bead, status: 'closed', closed_at: '2026-01-02T00:00:00Z' };
  assert.deepEqual(lostFields(closed, { ...bead, updated_at: '2026-01-01T00:00:00Z' }), []);
  assert.deepEqual(lostFields(closed, { ...bead, updated_at: '2026-01-03T00:00:00Z' }), ['status']);
  assert.equal(missingLines('a\nb\n c ', 'a\nc'), 'b');
  assert.equal(missingLines(undefined, undefined), '');
});
