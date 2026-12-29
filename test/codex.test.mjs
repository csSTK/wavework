/**
 * The Codex target (`"target": "codex"`): config rules, where the files go, what the rendered text says, and a real
 * init/update round trip. The Claude output is frozen separately by test/claude-output.test.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { buildContext } from '../src/context.mjs';
import { render } from '../src/render.mjs';
import { renderTargets, templateTargets, SKILLS } from '../src/targets.mjs';
import { CONFIG, makeRepo, writeConfig, cleanup, cli, readJson, snapshot } from './helpers/repo.mjs';

const at = (...p) => fileURLToPath(new URL(`../${p.join('/')}`, import.meta.url));
const example = () => JSON.parse(readFileSync(at('examples', 'codex.wavework.json'), 'utf8'));
const codexConfig = () => validateConfig(example());
const MODELS = example().models;

// ---------- config ----------

test('a config without "target" validates exactly as before (no target key, Claude defaults)', () => {
  const config = validateConfig(CONFIG);
  assert.equal('target' in config, false);
  assert.equal(config.dashboard.enabled, true);
  assert.equal(config.models.implementers.default, 'sonnet');
  assert.deepEqual(validateConfig({ ...CONFIG, target: 'claude' }), config);
});

test('target must be "claude" or "codex"', () => {
  assert.throws(() => validateConfig({ ...CONFIG, target: 'cursor' }), /target: must be "claude" or "codex", got "cursor"/);
});

test('codex needs explicit model names (the defaults are Claude models)', () => {
  const err = (() => { try { validateConfig({ ...CONFIG, target: 'codex' }); } catch (e) { return e.message; } return ''; })();
  for (const path of ['models.planning', 'models.orchestration', 'models.advisors', 'models.implementers.default', 'models.implementers.rules']) {
    assert.match(err, new RegExp(`${path.replace('.', '\\.')}: required with "target": "codex"`));
  }
});

test('codex: the dashboard is off by default and refused when switched on', () => {
  assert.equal(codexConfig().dashboard.enabled, false);
  assert.equal(codexConfig().target, 'codex');
  assert.throws(() => validateConfig({ ...example(), dashboard: { enabled: true } }), /dashboard\.enabled: the dashboard is not available with "target": "codex"/);
  assert.equal(validateConfig({ ...example(), dashboard: { enabled: false, port: 5000 } }).dashboard.enabled, false);
});

test('codex: the default ui lens points at the skill in .agents/skills', () => {
  const config = validateConfig({ ...example(), uiSkill: { name: 'house-style', appliesTo: ['web/'] } });
  const ui = config.review.lenses.find((l) => l.name === 'ui');
  assert.match(ui.checklist, /read \.agents\/skills\/house-style\/SKILL\.md/);
});

// ---------- targets ----------

test('codex targets: skills in .agents/skills, TOML agents in .codex/agents, scripts in .claude/scripts, no dashboard', () => {
  const targets = templateTargets(codexConfig()).map((t) => t.target).sort();
  const expected = [
    ...SKILLS.map((s) => `.agents/skills/${s}/SKILL.md`),
    '.codex/agents/implementer-gpt-6-luna.toml',
    '.codex/agents/implementer-gpt-6.1-sol.toml',
    '.claude/scripts/red-green-check.sh',
    '.claude/scripts/red-green-check.test.sh',
    '.claude/scripts/beads-sync.mjs',
    '.claude/scripts/run-lock.mjs',
    '.claude/scripts/run-state.mjs',
  ].sort();
  assert.deepEqual(targets, expected);
});

// The Claude Code tools and conventions a Codex skill must not tell the agent to use.
const CLAUDE_ONLY = [
  'AskUserQuestion', 'subagent_type', 'run_in_background', 'Monitor', 'Agent calls', 'multiSelect', 'SendMessage',
  'scratchpad', '$ARGUMENTS', 'CLAUDE.md', '.claude/skills', '.claude/agents', 'Bash command', 'Bash calls', 'Bash `timeout`',
  'opus', 'sonnet', 'haiku', 'Record:', 'record.mjs',
];

test('rendered Codex skills and agents mention no Claude Code tool, path or model', () => {
  for (const { target, content } of renderTargets(codexConfig(), { repoName: 'app' })) {
    if (target.startsWith('.claude/scripts/')) continue; // shared scripts, not instructions
    for (const word of CLAUDE_ONLY) assert.ok(!content.includes(word), `${target} contains ${JSON.stringify(word)}`);
  }
});

test('rendered Codex skills use AGENTS.md, $-commands, the .agents/skills paths and the configured models', () => {
  const files = Object.fromEntries(renderTargets(codexConfig(), { repoName: 'app' }).map((t) => [t.target, t.content]));
  const nextTask = files['.agents/skills/next-task/SKILL.md'];
  assert.match(nextTask, /\*\*Codex:\*\* a skill named here .* read `\.agents\/skills\/<name>\/SKILL\.md`/);
  assert.match(nextTask, /custom agent of that name in `\.codex\/agents\/`/);
  assert.match(nextTask, /If it isn't gpt-6\.2-sol \(Model Policy in AGENTS\.md\)/);
  assert.match(nextTask, /\(the text after the skill name\)/);
  assert.match(files['.agents/skills/bug-to-task/SKILL.md'], /`\$next-task-beads <id>`/);
  assert.match(files['.agents/skills/retro/SKILL.md'], /the default agent role and model `gpt-6\.1-sol`/);
  assert.match(files['.agents/skills/watch-ci/SKILL.md'], /`gh run watch <id> --exit-status` in the foreground/);
  assert.match(files['.agents/skills/pr-review/SKILL.md'], /Then ask with numbered options in chat with a one-paragraph summary/);
  for (const skill of SKILLS) assert.ok(!/\{\{|\}\}/.test(files[`.agents/skills/${skill}/SKILL.md`]), skill);
});

/** Minimal reader for the three agent-file shapes the template produces: `key = "..."` and `key = """..."""`. */
function parseAgentToml(text) {
  const out = {};
  const re = /^(\w+) = (?:"""\n([\s\S]*?)"""|("(?:[^"\\]|\\.)*"))$/gm;
  for (const m of text.matchAll(re)) out[m[1]] = m[2] ?? JSON.parse(m[3]);
  return out;
}

test('Codex agent files: TOML with name, description, model and the implementer instructions of the Markdown agent', () => {
  const config = codexConfig();
  const context = buildContext(config, { repoName: 'app' });
  const md = readFileSync(at('templates', 'agents', 'implementer.md'), 'utf8');
  const targets = templateTargets(config).filter((t) => t.target.startsWith('.codex/agents/'));
  const rendered = Object.fromEntries(renderTargets(config, { repoName: 'app' }).map((t) => [t.target, t.content]));
  assert.equal(targets.length, 2);
  for (const t of targets) {
    const toml = parseAgentToml(rendered[t.target]);
    assert.deepEqual(Object.keys(toml).sort(), ['description', 'developer_instructions', 'model', 'name']);
    assert.equal(toml.name, t.vars.agent.name);
    assert.equal(toml.model, t.vars.agent.model);
    assert.equal(JSON.stringify(toml.description), t.vars.agent.description);
    // Same instructions as the Claude agent file (its body after the frontmatter), rendered for Codex.
    const body = render(md, { ...context, ...t.vars }, 'implementer.md').split('---\n')[2].replace(/^\n/, '');
    assert.equal(toml.developer_instructions, body);
    assert.ok(!toml.developer_instructions.includes('"""') && !toml.developer_instructions.includes('\\'));
  }
  const luna = parseAgentToml(rendered['.codex/agents/implementer-gpt-6-luna.toml']).developer_instructions;
  assert.match(luna, /stop and report back so it can go to implementer-gpt-6\.1-sol/);
});

// ---------- init / update in a real repository ----------

test('init with a Codex config writes .agents/ and .codex/, locks them as ../ keys, writes no hooks; update is a no-op', async () => {
  const repo = makeRepo();
  try {
    writeConfig(repo, example());
    const init = await cli(['init'], repo);
    assert.equal(init.code, 0, init.stderr);
    assert.ok(existsSync(join(repo, '.agents/skills/next-task/SKILL.md')));
    assert.ok(existsSync(join(repo, '.codex/agents/implementer-gpt-6.1-sol.toml')));
    assert.ok(existsSync(join(repo, '.claude/scripts/run-lock.mjs')));
    assert.equal(existsSync(join(repo, '.claude/skills')), false);
    assert.equal(existsSync(join(repo, '.claude/settings.json')), false);
    const lock = readJson(repo, '.claude/wavework.lock.json');
    assert.ok(lock.files['../.agents/skills/next-task/SKILL.md']);
    assert.ok(lock.files['../.codex/agents/implementer-gpt-6-luna.toml']);
    assert.ok(lock.files['scripts/run-lock.mjs']);
    assert.deepEqual(lock.hooks, []);

    const before = snapshot(repo);
    const update = await cli(['update'], repo);
    assert.equal(update.code, 0, update.stderr);
    assert.match(update.stdout, /nothing to do/);
    assert.deepEqual(snapshot(repo), before);
  } finally { cleanup(repo); }
});

test('switching a repository from codex to claude moves the skills back to .claude/ and removes the Codex folders', async () => {
  const repo = makeRepo();
  try {
    writeConfig(repo, example());
    assert.equal((await cli(['init'], repo)).code, 0);
    writeConfig(repo, CONFIG);
    const res = await cli(['update'], repo);
    assert.equal(res.code, 0, res.stderr);
    assert.ok(existsSync(join(repo, '.claude/skills/next-task/SKILL.md')));
    assert.ok(existsSync(join(repo, '.claude/agents/implementer-sonnet.md')));
    assert.equal(existsSync(join(repo, '.agents/skills')), false);
    assert.equal(existsSync(join(repo, '.codex/agents')), false);
    const lock = readJson(repo, '.claude/wavework.lock.json');
    assert.ok(Object.keys(lock.files).every((k) => !k.startsWith('../')));
  } finally { cleanup(repo); }
});

test('a symlinked .agents folder is refused and nothing is written', async () => {
  const repo = makeRepo();
  try {
    writeConfig(repo, example());
    mkdirSync(join(repo, 'elsewhere'));
    symlinkSync(join(repo, 'elsewhere'), join(repo, '.agents'));
    const res = await cli(['init'], repo);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /symlink/);
    assert.equal(existsSync(join(repo, '.claude/wavework.lock.json')), false);
  } finally { cleanup(repo); }
});

test('a lock key outside .claude/, .agents/ and .codex/ is refused', async () => {
  const repo = makeRepo();
  try {
    writeConfig(repo, example());
    assert.equal((await cli(['init'], repo)).code, 0);
    const lockPath = join(repo, '.claude/wavework.lock.json');
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    lock.files['../src/evil.js'] = '0'.repeat(64);
    writeConfig(repo, example());
    (await import('node:fs')).writeFileSync(lockPath, JSON.stringify(lock));
    const res = await cli(['update'], repo);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /outside \.claude\/ only \.agents\/ and \.codex\/ are allowed/);
  } finally { cleanup(repo); }
});
