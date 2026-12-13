import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { buildContext } from '../src/context.mjs';
import { render } from '../src/render.mjs';
import { templateTargets, renderTargets, DASHBOARD_DIR, RUN_LOCK } from '../src/targets.mjs';
import { lineDiff } from './helpers/linediff.mjs';

const at = (...p) => fileURLToPath(new URL(`../${p.join('/')}`, import.meta.url));
const shipirConfig = validateConfig(JSON.parse(readFileSync(at('examples', 'shipir.wavework.json'), 'utf8')));
// The pre-0.2 Shipir config (single-file code map): the golden diffs record the file layout.
const shipirFileConfig = validateConfig(JSON.parse(readFileSync(at('test', 'fixtures', 'shipir-file-layout.wavework.json'), 'utf8')));
const minimalConfig = validateConfig({
  baseBranch: 'main',
  checks: [{ name: 'app', dir: '.', whenPaths: ['src/'], focused: 'npm test', full: 'npm test' }],
});
const UPDATE = process.env.UPDATE_GOLDEN === '1';

// Agents and scripts added in shipr-p9ge.4; all skills (also text-to-task, watch-ci) are covered by templates.test.mjs.
const NEW = ['implementer-sonnet.md', 'implementer-haiku.md', 'red-green-check.sh', 'red-green-check.test.sh'];
const skill = (targets, name) => targets.find((t) => t.target === `.claude/skills/${name}/SKILL.md`);
const base = (target) => target.split('/').pop();
const byBase = (targets) => Object.fromEntries(targets.map((t) => [base(t.target), t]));

test('templateTargets covers every template file exactly once', () => {
  // The Claude and the Codex target together use every template (the Codex agent template only with "target": "codex").
  const codexConfig = validateConfig(JSON.parse(readFileSync(at('examples', 'codex.wavework.json'), 'utf8')));
  const targets = [...templateTargets(shipirConfig), ...templateTargets(codexConfig)];
  const listed = targets.map((t) => t.template).sort();
  const onDisk = [];
  const walk = (dir) => {
    for (const e of readdirSync(at('templates', dir), { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${dir}/${e.name}`);
      else if (e.name !== '.gitkeep') onDisk.push(`${dir}/${e.name}`);
    }
  };
  for (const top of ['skills', 'agents', 'scripts', 'dashboard']) walk(top);
  onDisk.push('dashboard-config.json');
  // the agent template appears once per implementer model, so compare as sets
  assert.deepEqual([...new Set(listed)], onDisk.sort());
  for (const t of targets) assert.ok(existsSync(at('templates', t.template)), t.template);
});

test('templateTargets: targets, modes and vars for the Shipir config', () => {
  const targets = templateTargets(shipirConfig);
  const targetsOf = targets.map((t) => t.target);
  assert.equal(new Set(targetsOf).size, targetsOf.length, 'targets are unique');
  assert.ok(targetsOf.every((t) => t.startsWith('.claude/') && !t.includes('..')));
  const m = Object.fromEntries(targets.map((t) => [t.target, t]));
  assert.equal(m['.claude/skills/next-task/SKILL.md'].mode, 0o644);
  assert.equal(m['.claude/skills/text-to-task/SKILL.md'].template, 'skills/text-to-task/SKILL.md');
  assert.equal(m['.claude/scripts/red-green-check.sh'].mode, 0o755);
  assert.equal(m['.claude/scripts/red-green-check.test.sh'].mode, 0o755);
  assert.equal(m['.claude/agents/implementer-sonnet.md'].mode, 0o644);
  assert.deepEqual(m['.claude/agents/implementer-haiku.md'].vars.agent.model, 'haiku');
  assert.equal(m['.claude/agents/implementer-haiku.md'].template, m['.claude/agents/implementer-sonnet.md'].template);
  assert.deepEqual(m['.claude/skills/next-task/SKILL.md'].vars, {});
});

test('templateTargets: one agent per implementer model, default included even without a rule', () => {
  const cfg = validateConfig({
    baseBranch: 'main',
    checks: minimalConfig.checks,
    models: { implementers: { default: 'opus-lite', rules: { fast: 'Quick fixes only.', deep: 'Hard problems.' } } },
  });
  const agents = templateTargets(cfg).filter((t) => t.target.startsWith('.claude/agents/')).map((t) => t.target);
  assert.deepEqual(agents.sort(), ['.claude/agents/implementer-deep.md', '.claude/agents/implementer-fast.md', '.claude/agents/implementer-opus-lite.md']);
});

test('templateTargets rejects model names that are unsafe as file names', () => {
  for (const bad of ['../evil', 'a/b', 'a b', '.hidden', 'x\\y']) {
    const cfg = validateConfig({ baseBranch: 'main', checks: minimalConfig.checks, models: { implementers: { default: 'sonnet', rules: { [bad]: 'x' } } } });
    assert.throws(() => templateTargets(cfg), /implementer model/, bad);
  }
});

test('renderTargets renders every target without leftovers (minimal config)', () => {
  const rendered = renderTargets(minimalConfig);
  assert.equal(rendered.length, templateTargets(minimalConfig).length);
  const verbatim = new Set(templateTargets(minimalConfig).filter((t) => t.verbatim).map((t) => t.target));
  for (const r of rendered) {
    if (verbatim.has(r.target)) continue; // copied byte for byte (JavaScript/CSS): braces and `undefined` are fine
    assert.doesNotMatch(r.content, /\{\{|\}\}/, r.target);
    if (!r.target.endsWith('.sh')) assert.doesNotMatch(r.content, /\bundefined\b|\[object Object\]/, r.target); // scripts contain JS
    assert.ok(!r.content.includes('\r'), r.target);
  }
});

for (const name of NEW) {
  test(`golden: ${name} rendered with the Shipir config differs from the Shipir original only as recorded`, () => {
    const t = byBase(templateTargets(shipirFileConfig))[name];
    assert.ok(t, `no target for ${name}`);
    const ctx = buildContext(shipirFileConfig, { repoName: 'shipir' });
    const rendered = render(readFileSync(at('templates', t.template), 'utf8'), { ...ctx, ...t.vars }, t.template);
    const source = readFileSync(at('test', 'golden', 'shipir-source', name), 'utf8');
    assert.ok(!source.includes('\r'));
    const diff = lineDiff(source, rendered);
    const file = at('test', 'golden', 'shipir-diff', `${name}.diff`);
    if (UPDATE) writeFileSync(file, diff);
    assert.equal(diff, readFileSync(file, 'utf8'), `${name}: drifted from test/golden/shipir-diff/${name}.diff (review, then UPDATE_GOLDEN=1)`);
  });
}

test('porting.md has a section for every new template whose output differs from Shipir', () => {
  const doc = readFileSync(at('docs', 'porting.md'), 'utf8');
  for (const name of NEW) {
    const diff = readFileSync(at('test', 'golden', 'shipir-diff', `${name}.diff`), 'utf8');
    const heading = name.replace(/\.md$/, '');
    if (diff !== '') assert.match(doc, new RegExp(`^## ${heading.replace(/\./g, '\\.')}$`, 'm'), `docs/porting.md lacks "## ${heading}"`);
  }
});

test('minimal config: text-to-task and watch-ci have intact frontmatter and no Shipir leftovers', () => {
  const rendered = renderTargets(minimalConfig);
  for (const name of ['text-to-task', 'watch-ci']) {
    const out = skill(rendered, name).content;
    assert.match(out, /^---\nname: [\w-]+\ndescription: \S[^\n]*\n---\n/, name);
    assert.doesNotMatch(out, /HANDOFF|CODE_MAP|apple-design|Flyway|ADMIN|OPERATOR|docker\/|compose\/|Shipir/, `${name} leaks Shipir/optional text`);
    assert.doesNotMatch(out, /(^|[^`])``([^`]|$)/, 'empty inline code');
  }
});

test('Shipir config keeps the optional UI and code-map hints in text-to-task', () => {
  const out = skill(renderTargets(shipirFileConfig, { repoName: 'shipir' }), 'text-to-task').content;
  assert.match(out, /apple-design/);
  assert.match(out, /docs\/CODE_MAP\.md/);
  assert.match(out, /model:haiku` or `model:sonnet`/);
});

test('agent files: frontmatter is valid YAML-ish, model and escalation come from config', () => {
  const agents = byBase(renderTargets(shipirConfig));
  const haiku = agents['implementer-haiku.md'].content;
  const sonnet = agents['implementer-sonnet.md'].content;
  assert.match(haiku, /^---\nname: implementer-haiku\ndescription: ".*"\nmodel: haiku\n---\n/);
  assert.match(sonnet, /^---\nname: implementer-sonnet\ndescription: ".*"\nmodel: sonnet\n---\n/);
  assert.match(haiku, /go to implementer-sonnet/);
  assert.doesNotMatch(sonnet, /go to implementer/);
  // a rule text with a colon and quotes must not break the frontmatter
  const cfg = validateConfig({ baseBranch: 'main', checks: minimalConfig.checks, models: { implementers: { default: 'sonnet', rules: { haiku: 'Small: "easy" things # only.', sonnet: 'Rest.' } } } });
  const out = byBase(renderTargets(cfg))['implementer-haiku.md'].content;
  const desc = out.match(/^description: (.*)$/m)[1];
  assert.equal(typeof JSON.parse(desc), 'string');
  assert.match(JSON.parse(desc), /Small: "easy" things # only\./);
  assert.doesNotMatch(JSON.parse(desc), /Scope:/);
});

test('agent descriptions read as sentences: what it does, when to use it, no "Scope:" label', () => {
  const agents = byBase(renderTargets(shipirConfig));
  const desc = (f) => JSON.parse(agents[f].content.match(/^description: (.*)$/m)[1]);
  assert.match(desc('implementer-haiku.md'), /^Implements a planned beads task\. Use it when this rule applies: Small, well-specified/);
  assert.match(desc('implementer-sonnet.md'), /^Implements a planned beads task\. Use it when this rule applies: Everything else: /);
  assert.match(desc('implementer-sonnet.md'), / Pass the bead ID\.$/);
});

test('agent files without a code map or tracker words in a minimal config', () => {
  const out = byBase(renderTargets(minimalConfig))['implementer-sonnet.md'].content;
  assert.doesNotMatch(out, /CODE_MAP/);
  assert.match(out, /next-task-implement\/SKILL\.md/);
});

test('red-green-check area table lists supported areas and marks others unsupported', () => {
  const cfg = validateConfig({
    baseBranch: 'main',
    checks: [
      { name: 'backend', dir: 'backend', whenPaths: ['backend/'], focused: "./backend/mvnw -f backend/pom.xml test -Dtest='x'", full: './backend/mvnw verify' },
      { name: 'frontend', dir: 'frontend', whenPaths: ['frontend/'], focused: 'pnpm vitest run <dirs>', full: 'pnpm test' },
      { name: 'tools', dir: 'tools', whenPaths: ['tools/'], focused: 'pytest', full: 'pytest' },
      { name: 'infra', dir: 'infra', whenPaths: ['infra/'], focused: 'make check', full: 'make check' },
    ],
  });
  const ctx = buildContext(cfg);
  assert.deepEqual(ctx.redGreenAreas.split('\n').map((l) => l.trim()), ["'backend|maven|backend'", "'frontend|vitest|frontend'", "'tools|pytest|tools'", "'infra|unsupported|infra'"]);
});

test('red-green-check area table rejects names or dirs it cannot represent', () => {
  for (const name of ['a|b', "it's"]) {
    const cfg = validateConfig({ baseBranch: 'main', checks: [{ name, dir: '.', whenPaths: ['src/'], focused: 'x', full: 'x' }] });
    assert.throws(() => buildContext(cfg), /area/, name);
  }
});

// ---------- dashboard runtime (shipr-p9ge.6) ----------

const withDashboard = (dashboard) => validateConfig({ baseBranch: 'main', checks: minimalConfig.checks, dashboard });

test('dashboard enabled: the runtime is copied verbatim to .claude/wavework/dashboard, config.json is rendered', () => {
  assert.equal(DASHBOARD_DIR, '.claude/wavework/dashboard');
  const targets = templateTargets(minimalConfig);
  const dash = targets.filter((t) => t.target.startsWith(`${DASHBOARD_DIR}/`));
  const names = dash.map((t) => t.target.slice(DASHBOARD_DIR.length + 1)).sort();
  for (const expected of ['record.mjs', 'server.mjs', 'pricing.json', 'config.json', 'hooks/session-start.mjs', 'hooks/subagent-stop.mjs',
    'lib/ci.mjs', 'lib/derive.mjs', 'lib/settings.mjs', 'lib/tokens.mjs', 'public/index.html', 'public/app.js', 'public/app.css', 'public/default-theme.css', 'public/format.mjs']) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }
  for (const t of dash) {
    assert.equal(t.mode, 0o644, t.target);
    assert.equal(t.verbatim === true, t.target !== `${DASHBOARD_DIR}/config.json`, `${t.target}: only config.json is a template`);
  }
  assert.equal(dash.find((t) => t.target.endsWith('/config.json')).template, 'dashboard-config.json');
});

test('dashboard disabled: no dashboard target at all', () => {
  const targets = templateTargets(withDashboard({ enabled: false }));
  assert.deepEqual(targets.filter((t) => t.target.includes('wavework/')), []);
});

test('renderTargets: verbatim files are byte-identical to the template, even with braces', () => {
  const rendered = renderTargets(minimalConfig);
  for (const name of ['record.mjs', 'server.mjs', 'public/app.js', 'hooks/session-start.mjs']) {
    const r = rendered.find((x) => x.target === `${DASHBOARD_DIR}/${name}`);
    assert.equal(r.content, readFileSync(at('templates', 'dashboard', name), 'utf8'), name);
  }
});

test('renderTargets: config.json carries port and tokensFile as JSON (escaped), nothing else', () => {
  const read = (cfg) => JSON.parse(renderTargets(cfg).find((x) => x.target === `${DASHBOARD_DIR}/config.json`).content);
  assert.deepEqual(read(minimalConfig), { port: 4690, tokensFile: null });
  assert.deepEqual(read(withDashboard({ port: 5555, tokensFile: 'ui/"tokens".css' })), { port: 5555, tokensFile: 'ui/"tokens".css' });
});

test('dashboard targets stay unique and inside .claude/', () => {
  const targets = templateTargets(shipirConfig).map((t) => t.target);
  assert.equal(new Set(targets.map((t) => t.toLowerCase())).size, targets.length);
  assert.ok(targets.every((t) => t.startsWith('.claude/') && !t.includes('..')));
});

test('skill templates and targets agree on where the recorder lives', () => {
  const next = readFileSync(at('templates', 'skills', 'next-task-test', 'SKILL.md'), 'utf8');
  assert.ok(next.includes(`node ${DASHBOARD_DIR}/record.mjs`));
});

test('skill templates and targets agree on where the run lock lives; every taker also releases', () => {
  const read = (name) => readFileSync(at('templates', 'skills', name, 'SKILL.md'), 'utf8');
  assert.ok(read('next-task-branch').includes(`node ${RUN_LOCK} acquire`));
  for (const name of ['next-task', 'next-task-finish']) assert.ok(read(name).includes(`node ${RUN_LOCK} release`), name);
});

// ---------- code map checker script (0.2.0): folder layout only ----------

const CHECKER = '.claude/scripts/code-map-check.mjs';
const withMap = (codeMap) => validateConfig({
  baseBranch: 'main', checks: minimalConfig.checks, ...(codeMap ? { codeMap } : {}),
});

test('folder layout installs the checker script (verbatim, mode 0644); file layout and no codeMap do not', () => {
  const folder = templateTargets(withMap({ path: 'docs/code-map' })).find((t) => t.target === CHECKER);
  assert.ok(folder, 'checker target missing for the folder layout');
  assert.equal(folder.template, 'scripts/code-map-check.mjs');
  assert.equal(folder.mode, 0o644);
  assert.equal(folder.verbatim, true);
  for (const cfg of [withMap({ path: 'docs/CODE_MAP.md' }), withMap(undefined), shipirFileConfig]) {
    assert.equal(templateTargets(cfg).some((t) => t.target === CHECKER), false);
  }
  assert.ok(templateTargets(shipirConfig).some((t) => t.target === CHECKER), 'the example config uses the folder layout');
});

test('the checker target is the template byte for byte and the file layout adds nothing else', () => {
  const rendered = renderTargets(withMap({ path: 'docs/code-map' }));
  const script = rendered.find((t) => t.target === CHECKER);
  assert.equal(script.content, readFileSync(at('templates', 'scripts', 'code-map-check.mjs'), 'utf8'));
  const fileTargets = renderTargets(withMap({ path: 'docs/CODE_MAP.md' })).map((t) => t.target);
  assert.deepEqual(rendered.map((t) => t.target).filter((t) => t !== CHECKER), fileTargets);
});
