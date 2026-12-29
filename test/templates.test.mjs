import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../src/config.mjs';
import { buildContext } from '../src/context.mjs';
import { render } from '../src/render.mjs';
import { lineDiff } from './helpers/linediff.mjs';

const at = (...p) => fileURLToPath(new URL(`../${p.join('/')}`, import.meta.url));

const SKILLS = [
  'bug-to-task', 'findings-triage',
  'next-task', 'next-task-batch', 'next-task-beads', 'next-task-branch', 'next-task-code',
  'next-task-deps', 'next-task-e2e', 'next-task-findings', 'next-task-finish', 'next-task-implement',
  'next-task-plan', 'next-task-review', 'next-task-test', 'next-task-write-tests',
  'pr-review', 'retro', 'text-to-task', 'watch-ci',
];
// Skills written for wavework itself: no Shipir source, so no golden diff.
const NATIVE = ['bug-to-task', 'findings-triage', 'pr-review', 'retro'];
const PORTED = SKILLS.filter((s) => !NATIVE.includes(s));
const template = (skill) => readFileSync(at('templates', 'skills', skill, 'SKILL.md'), 'utf8');

// The pre-0.2 Shipir config (single-file code map): the golden diffs record the file layout.
const shipirConfig = validateConfig(JSON.parse(readFileSync(at('test', 'fixtures', 'shipir-file-layout.wavework.json'), 'utf8')));
const shipirFolderConfig = validateConfig(JSON.parse(readFileSync(at('examples', 'shipir.wavework.json'), 'utf8')));
// Golden runs keep Shipir's dashboard Record lines and its repo name so the diff only shows real generalisations.
const shipirContext = buildContext(shipirConfig, { repoName: 'shipir' });
const minimalRaw = {
  baseBranch: 'main',
  checks: [{ name: 'app', dir: '.', whenPaths: ['src/'], focused: 'npm test', full: 'npm test' }],
};
// The dashboard is on by default; most minimal-config checks want a skill without it.
const minimalContext = buildContext(validateConfig({ ...minimalRaw, dashboard: { enabled: false } }));
const dashboardContext = buildContext(validateConfig(minimalRaw));
const UPDATE = process.env.UPDATE_GOLDEN === '1';

test('every skill has a template and no unknown skill sneaks in', () => {
  const dirs = readdirSync(at('templates', 'skills')).sort();
  assert.deepEqual(dirs, [...SKILLS].sort());
  assert.equal(existsSync(at('templates', '.gitkeep')), false);
});

test('templates and golden sources use LF line endings', () => {
  for (const s of SKILLS) assert.ok(!template(s).includes('\r'), `${s} template has CR`);
  for (const s of PORTED) {
    assert.ok(!readFileSync(at('test', 'golden', 'shipir-source', `${s}.md`), 'utf8').includes('\r'), `${s} source has CR`);
  }
});

for (const skill of PORTED) {
  test(`golden: ${skill} rendered with the Shipir config differs from the Shipir skill only as recorded`, () => {
    const rendered = render(template(skill), shipirContext, skill);
    assert.ok(!rendered.includes('\r'));
    const source = readFileSync(at('test', 'golden', 'shipir-source', `${skill}.md`), 'utf8');
    const diff = lineDiff(source, rendered);
    const file = at('test', 'golden', 'shipir-diff', `${skill}.diff`);
    if (UPDATE) writeFileSync(file, diff);
    assert.equal(diff, readFileSync(file, 'utf8'), `${skill}: rendered output drifted from test/golden/shipir-diff/${skill}.diff (review, then UPDATE_GOLDEN=1)`);
  });
}

test('porting.md documents every skill whose output differs from Shipir', () => {
  const doc = readFileSync(at('docs', 'porting.md'), 'utf8');
  for (const skill of PORTED) {
    const diff = readFileSync(at('test', 'golden', 'shipir-diff', `${skill}.diff`), 'utf8');
    if (diff !== '') assert.match(doc, new RegExp(`^## ${skill}$`, 'm'), `docs/porting.md lacks "## ${skill}"`);
  }
});

for (const skill of SKILLS) {
  test(`minimal config: ${skill} leaves no placeholders, empty sections or bad values`, () => {
    const out = render(template(skill), minimalContext, skill);
    assert.doesNotMatch(out, /\{\{|\}\}/, 'leftover braces');
    assert.doesNotMatch(out, /\bundefined\b|\bnull\b|\[object Object\]/, 'undefined/null value');
    assert.doesNotMatch(out, /(^|[^`])``([^`]|$)/, 'empty inline code (a command is missing)');
    assert.doesNotMatch(out, /(^|\n)\s*(Run|Focused|Full|Lint|Build|E2E)[:*\s]*$/m, 'label without a command');
    assert.doesNotMatch(out, /record\.mjs|pipeline-dashboard/, 'dashboard text without dashboard');
    assert.doesNotMatch(out, /CODE_MAP|apple-design/, 'optional section leaked');
    const lines = out.split('\n');
    lines.forEach((line, i) => {
      if (!/^#{1,6} /.test(line)) return;
      const next = lines.slice(i + 1).find((l) => l.trim() !== '');
      assert.ok(next !== undefined && !/^#{1,6} /.test(next), `empty heading "${line}"`);
    });
    assert.match(out, /^---\nname: [\w-]+\ndescription: \S[^\n]*\n---\n/, 'frontmatter intact (name, non-empty description, closing ---)');
  });
}

test('minimal config still renders the main branch and model names', () => {
  const out = render(template('next-task-branch'), minimalContext, 'next-task-branch');
  assert.match(out, /origin\/main/);
  assert.doesNotMatch(out, /origin\/dev/);
});

test('Shipir config keeps the optional sections', () => {
  const out = render(template('next-task-code'), shipirContext, 'next-task-code');
  assert.match(out, /docs\/CODE_MAP\.md/);
  assert.match(out, /apple-design/);
});

test('skills whose Shipir guidance moved to CLAUDE.md point the agent there', () => {
  const expected = {
    'next-task-write-tests': /test conventions[^\n]*CLAUDE\.md/,
    'next-task-e2e': /e2e conventions[^\n]*CLAUDE\.md/,
    'next-task-test': /CLAUDE\.md.*force the \*\*Full\*\* command/,
    'next-task-deps': /CLAUDE\.md.*dependency-update commands/,
  };
  for (const [skill, re] of Object.entries(expected)) {
    // the e2e skill only has conventions when an area configures e2e
    for (const ctx of skill === 'next-task-e2e' ? [shipirContext] : [minimalContext, shipirContext]) {
      assert.match(render(template(skill), ctx, skill), re, `${skill} lacks the CLAUDE.md pointer`);
    }
  }
});

test('next-task-test runs the lint command of an area only when one is configured', () => {
  const withoutLint = render(template('next-task-test'), minimalContext, 'next-task-test');
  assert.doesNotMatch(withoutLint, /Lint/);
  const withLint = render(template('next-task-test'), shipirContext, 'next-task-test');
  assert.match(withLint, /also run its \*\*Lint\*\* command/);
  assert.match(withLint, /- \*\*Lint:\*\* `pnpm lint`/);
});

test('dashboard enabled by default: Record lines call the installed recorder, nothing is left over', () => {
  const recorderCalls = [];
  for (const skill of SKILLS) {
    const out = render(template(skill), dashboardContext, skill);
    assert.doesNotMatch(out, /\{\{|\}\}|tools\/pipeline-dashboard/, skill);
    for (const m of out.matchAll(/node (\S*record\.mjs)/g)) recorderCalls.push(m[1]);
    assert.doesNotMatch(out, /(^|[^`])``([^`]|$)/, `${skill}: empty inline code`);
  }
  assert.ok(recorderCalls.length > 0, 'no Record line rendered');
  assert.deepEqual([...new Set(recorderCalls)], ['.claude/wavework/dashboard/record.mjs']);
});

test('dashboard disabled: no skill mentions the recorder or the dashboard', () => {
  for (const skill of SKILLS) {
    assert.doesNotMatch(render(template(skill), minimalContext, skill), /record\.mjs|pipeline-dashboard|wavework\/dashboard/, skill);
  }
});

test('next-task-e2e lists the commands once: no blank line inside the list, no second Focused/Full list', () => {
  const e2eConfig = validateConfig({
    baseBranch: 'main',
    checks: [
      { name: 'web', dir: 'web', whenPaths: ['web/'], focused: 't', full: 't', e2e: 'pnpm e2e' },
      { name: 'api', dir: 'api', whenPaths: ['api/'], focused: 't', full: 't', e2e: 'make e2e' },
    ],
  });
  for (const ctx of [shipirContext, buildContext(e2eConfig)]) {
    const out = render(template('next-task-e2e'), ctx, 'next-task-e2e');
    const run = out.slice(out.indexOf('## Run'));
    assert.doesNotMatch(run, /\n\n- [^\n]*\n\n- /, 'list split by a blank line');
    assert.equal((run.match(/^- \*\*?Focused/gm) ?? []).length, 0, 'second Focused/Full list');
    assert.equal((run.match(/Commands per area/g) ?? []).length, 1);
  }
});

// ---------- code map layouts (0.2.0) ----------

const folderConfig = (codeMap = { path: 'docs/code-map' }) => validateConfig({ ...minimalRaw, dashboard: { enabled: false }, codeMap });
const folderCtx = buildContext(folderConfig());
const fileCtx = buildContext(folderConfig({ path: 'docs/CODE_MAP.md' }));
const rendered = (skill, ctx) => render(template(skill), ctx, skill);
const CODE_MAP_SKILLS = ['next-task-code', 'next-task-implement', 'next-task-plan', 'next-task-review', 'next-task-finish', 'text-to-task'];

test('the examples/shipir.wavework.json is the file-layout fixture with the folder path (golden stays meaningful)', () => {
  const fixture = JSON.parse(readFileSync(at('test', 'fixtures', 'shipir-file-layout.wavework.json'), 'utf8'));
  const example = JSON.parse(readFileSync(at('examples', 'shipir.wavework.json'), 'utf8'));
  assert.equal(fixture.codeMap.path, 'docs/CODE_MAP.md');
  assert.equal(example.codeMap.path, 'docs/code-map');
  assert.deepEqual({ ...example, codeMap: fixture.codeMap }, fixture);
  assert.equal(shipirFolderConfig.codeMap.path, 'docs/code-map');
});

test('file layout: every code map skill names the single file and none mentions the folder layout', () => {
  for (const skill of [...CODE_MAP_SKILLS, 'next-task-implement']) {
    const out = rendered(skill, fileCtx);
    assert.match(out, /docs\/CODE_MAP\.md/, skill);
    assert.doesNotMatch(out, /index\.md|code-map-check|module file/, `${skill} leaks the folder layout`);
  }
  assert.match(render(readFileSync(at('templates', 'agents', 'implementer.md'), 'utf8'), { ...fileCtx, agent: { isDefault: true, defaultName: 'x', name: 'x', model: 'x', description: 'x', rule: '' } }), /grep `docs\/CODE_MAP\.md` to find files/);
});

test('folder layout: no skill points at a single code map file; each names the index and module file', () => {
  for (const skill of CODE_MAP_SKILLS) {
    const out = rendered(skill, folderCtx);
    assert.doesNotMatch(out, /CODE_MAP/, skill);
    assert.match(out, /docs\/code-map/, skill);
  }
  for (const skill of ['next-task-implement', 'next-task-code', 'next-task-plan', 'text-to-task']) {
    assert.match(rendered(skill, folderCtx), /module file/, skill);
  }
  assert.match(rendered('next-task-implement', folderCtx), /Read `docs\/code-map\/index\.md`.*then grep or read only the module file/);
  assert.match(rendered('next-task-code', folderCtx), /same change.*at most 160 characters.*no bead IDs/s);
});

test('folder layout: next-task-finish runs the checker and fixes violations before committing', () => {
  const out = rendered('next-task-finish', folderCtx);
  assert.match(out, /run `node \.claude\/scripts\/code-map-check\.mjs docs\/code-map --max 160`/);
  assert.match(out, /fix every violation before (the commit|committing)/);
  assert.doesNotMatch(rendered('next-task-finish', fileCtx), /code-map-check/);
});

test('folder layout: next-task-review flags missing, stale and over-limit entries (also in the branch review)', () => {
  const out = rendered('next-task-review', folderCtx);
  assert.match(out, /missing, stale or over-limit/);
  assert.match(out, /over 160 characters/);
  assert.match(out, /node \.claude\/scripts\/code-map-check\.mjs docs\/code-map --max 160/);
  assert.match(out, /whole branch[^\n]*docs\/code-map|code map entries/);
});

test('folder layout: next-task-plan lets parallel agents edit their own module file lines', () => {
  const out = rendered('next-task-plan', folderCtx);
  assert.match(out, /Exception: Code Map lines in the module files under `docs\/code-map\/`/);
  assert.match(out, /`index\.md`/);
});

test('folder layout: the limit and the bead ID prefix of the config reach the skills', () => {
  const ctx = buildContext(validateConfig({ ...minimalRaw, tracker: { idPrefix: 'proj' }, codeMap: { path: 'map', maxDescription: 90 } }));
  assert.match(rendered('next-task-finish', ctx), /map --id-prefix proj- --max 90/);
  assert.match(rendered('next-task-code', ctx), /at most 90 characters/);
});

for (const skill of SKILLS) {
  test(`folder layout: ${skill} renders cleanly (no braces, empty code or undefined)`, () => {
    const out = rendered(skill, folderCtx);
    assert.doesNotMatch(out, /\{\{|\}\}|\bundefined\b|\[object Object\]/);
    assert.doesNotMatch(out, /(^|[^`])``([^`]|$)/);
  });
}

// ---------- pr-review ----------

test('pr-review: triggers on merge requests and never merges without the user picking a merge option', () => {
  const out = rendered('pr-review', minimalContext);
  assert.match(out, /^description: [^\n]*whenever the user asks to merge a pull request/m);
  assert.match(out, /Merging is not authorized by the request itself/);
  assert.match(out, /Only after the user picks a method: `gh pr merge <n>/);
  assert.match(out, /"Don't merge"/);
  assert.match(out, /Never `gh pr merge --admin` or `--auto`/);
});

test('pr-review: runs the full command of every area, and e2e only when configured', () => {
  const two = validateConfig({
    baseBranch: 'main',
    dashboard: { enabled: false },
    checks: [
      { name: 'api', dir: 'api', whenPaths: ['api/'], focused: 'a', full: 'mvn verify' },
      { name: 'web', dir: 'web', whenPaths: ['web/'], focused: 'w', full: 'pnpm test', e2e: 'pnpm e2e' },
    ],
  });
  const out = rendered('pr-review', buildContext(two));
  const suite = out.slice(out.indexOf('## Whole test suite'), out.indexOf('## Report'));
  assert.match(suite, /- `api`: `mvn verify`\n- `web`: `pnpm test`/);
  assert.match(suite, /- `web`: `pnpm e2e`/);
  assert.doesNotMatch(rendered('pr-review', minimalContext), /e2e command/);
});

test('pr-review: review, rebase, test-fix and comment steps are all there, in order', () => {
  const out = rendered('pr-review', minimalContext);
  const order = ['**Review for bugs.**', '**Bugs found: suggest', '**Rebase if needed.**', '**Whole test suite.**', '**Fix test failures.**', '**Summary comment:**', '**Ask before merging.**'];
  const at = order.map((s) => out.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing step: ${order[at.indexOf(-1)]}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.match(out, /--force-with-lease=<headRef>:<old-head>/);
  assert.match(out, /never delete, skip or weaken a test/);
});

test('pr-review: attribution rule follows the config', () => {
  assert.match(rendered('pr-review', minimalContext), /never add attribution lines/);
  const allowed = buildContext(validateConfig({ ...minimalRaw, dashboard: { enabled: false }, attribution: { allowAiTrailer: true } }));
  assert.doesNotMatch(rendered('pr-review', allowed), /attribution/);
});

test('pr-review: paths are literal (no shell variables across Bash calls), cleanup runs from the main repo, red-green uses the fork point', () => {
  const out = rendered('pr-review', minimalContext);
  assert.doesNotMatch(out, /\$WT|\$MAIN/);
  assert.match(out, /`git -C <MAIN> worktree remove <WT>` \(never `--force`\)/);
  assert.match(out, /red-green-check\.sh <WT> <fork-point>`[^\n]*git merge-base origin\/<base> HEAD/);
});

// ---------- planning helpers: council, bug-to-task, retro, findings-triage ----------

const ADVISED = ['text-to-task', 'bug-to-task', 'retro', 'findings-triage'];

test('planning helper skills start their sub-agents on models.advisors (default sonnet), and follow an override', () => {
  for (const skill of ADVISED) {
    assert.match(rendered(skill, minimalContext), /`model: "sonnet"`/, `${skill} does not pass the advisors model`);
  }
  const haiku = buildContext(validateConfig({ ...minimalRaw, dashboard: { enabled: false }, models: { advisors: 'haiku' } }));
  for (const skill of ADVISED) {
    const out = rendered(skill, haiku);
    assert.match(out, /`model: "haiku"`/, `${skill} ignores models.advisors`);
    assert.doesNotMatch(out, /`model: "sonnet"`/);
  }
});

test('planning helper skills check the planning model first', () => {
  for (const skill of ['bug-to-task', 'retro', 'findings-triage']) {
    assert.match(rendered(skill, minimalContext), /isn't on `opus`, say so and suggest `\/model opus`/, skill);
  }
});

test('text-to-task: the council runs between the scope check and the breakdown, seats in parallel and independent', () => {
  const out = rendered('text-to-task', minimalContext);
  const order = ['## 2. Scope check', '## 3. Council', '## 4. Break it down', '## 5. Create', '## 6. Report'];
  const at = order.map((s) => out.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing section: ${order[at.indexOf(-1)]}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  for (const seat of ['Architect', 'Skeptic', 'Test critic']) assert.match(out, new RegExp(`\\| ${seat} \\|`));
  assert.match(out, /--council/);
  assert.match(out, /--no-council/);
  assert.match(out, /in one message/);
  assert.match(out, /Never paste one seat's answer into another seat's prompt/);
  assert.match(out, /Read-only: no Edit\/Write, no `bd` writes/);
});

test('bug-to-task: reproduces in a throwaway worktree, never commits it, and files one bug carrying the test', () => {
  const out = rendered('bug-to-task', minimalContext);
  assert.match(out, /worktree add --detach <WT> origin\/main/);
  assert.match(out, /Nothing in `<WT>` is ever committed or pushed/);
  assert.match(out, /`git -C <MAIN> worktree remove <WT>` \(never `--force`\)/);
  assert.doesNotMatch(out, /\$WT|\$MAIN/);
  assert.match(out, /REPRO: REPRODUCED \| NOT REPRODUCED/);
  assert.match(out, /-t bug/);
  assert.match(out, /The reproduction test from the description is added/);
  assert.match(out, /`\/next-task-beads <id>`/);
  assert.match(out, /Never fix the bug here/);
});

test('retro: reads the run store only with the dashboard, proposes only for repeated patterns and never edits managed files', () => {
  const on = rendered('retro', dashboardContext);
  assert.match(on, /pipeline-runs\/<run-id>\//);
  const off = rendered('retro', minimalContext);
  assert.doesNotMatch(off, /pipeline-runs|dashboard/);
  assert.match(off, /there are no run records/);
  assert.match(off, /happened at least twice/);
  assert.match(off, /Never edit the files wavework manages/);
  assert.match(off, /AskUserQuestion \(multiSelect\)/);
});

test('findings-triage: checks against origin, never closes security findings as stale, never closes category epics', () => {
  const out = rendered('findings-triage', minimalContext);
  assert.match(out, /git show origin\/main:<path>/);
  for (const v of ['VALID', 'FIXED', 'STALE', 'DUPLICATE <id>', 'RECATEGORIZE <slug>', 'REPRIORITIZE <0-4>', 'NOT RUNNABLE']) {
    assert.ok(out.includes(`- ${v}:`), `missing verdict ${v}`);
  }
  assert.match(out, /never closed as STALE/);
  assert.match(out, /Never close a category epic/);
  assert.match(out, /"Apply all"/);
  assert.match(out, /four/);
});

// ---------- guards and the real stack (0.9.0): opt-in, nothing rendered without them ----------

const GUARD = { name: 'flyway-versions', whenPaths: ['backend/db/migration/'], command: 'node scripts/check-migrations.mjs' };
const STACK = { up: 'scripts/stack.sh up', e2e: 'pnpm e2e:real', down: 'scripts/stack.sh down', whenPaths: ['backend/', 'frontend/src/'] };
const fullContext = buildContext(validateConfig({
  ...minimalRaw, dashboard: { enabled: false },
  checks: [{ ...minimalRaw.checks[0], e2e: 'pnpm e2e' }],
  guards: [GUARD], stack: STACK,
}));

test('guards and stack: nothing about them is rendered without the config', () => {
  for (const skill of SKILLS) {
    const out = rendered(skill, minimalContext);
    assert.doesNotMatch(out, /\bguards\b|real-stack|real stack|e2e:real|WAVEWORK_RUN|WAVEWORK_BASE/i, skill);
  }
});

test('guards: next-task-test lists them with their trigger paths and environment; finish runs them after every rebase', () => {
  const test_ = rendered('next-task-test', fullContext);
  const section = test_.slice(test_.indexOf('## Guards'), test_.indexOf('## Real stack'));
  assert.match(section, /- `flyway-versions` \(changed files under `backend\/db\/migration\/`\): `node scripts\/check-migrations\.mjs`/);
  assert.match(section, /WAVEWORK_BASE=origin\/main/);
  assert.match(section, /WAVEWORK_CHANGED/);
  assert.match(section, /never edit a guard or its script/);
  const finish = rendered('next-task-finish', fullContext);
  const step1 = finish.slice(finish.indexOf('1. **Rebase'), finish.indexOf('2. **Full test gate'));
  assert.match(step1, /Then run the guards \(`next-task-test`, \*\*Guards\*\*\)\. A failing guard stops the run/);
  assert.match(finish, /rebase again \(step 1, guards included; conflicts stop\)/);
  assert.match(rendered('pr-review', fullContext), /Rebased or not, then run the guards[^\n]*counts as a test failure caused by the PR \(step 7\)/);
});

test('stack: one up/e2e/down sequence, down always; full runs it when its paths change; pr-review always', () => {
  const test_ = rendered('next-task-test', fullContext);
  const section = test_.slice(test_.indexOf('## Real stack'), test_.indexOf('## Report'));
  assert.match(section, /1\. `scripts\/stack\.sh up`[\s\S]*2\. `pnpm e2e:real`[\s\S]*3\. `scripts\/stack\.sh down`: \*\*always\*\*/);
  assert.match(section, /WAVEWORK_RUN/);
  assert.match(section, /same `flock` as full runs/);
  assert.match(test_, /When a changed path starts with one of `backend\/`, `frontend\/src\/`, also run the \*\*Real stack\*\* suite/);
  const suite = rendered('pr-review', fullContext).split('## Whole test suite')[1];
  assert.match(suite, /Then the real-stack suite[^\n]*`scripts\/stack\.sh down` in every case/);
  assert.match(rendered('next-task-finish', fullContext), /\(the real-stack suite as its own line\)/);
});

test('stack: text-to-task plans one last e2e:real child; only it writes real-stack specs, as a red-green exception', () => {
  const plan = rendered('text-to-task', fullContext);
  assert.match(plan, /add one last child "Real-stack journey test: <feature>" with the labels `e2e:real` and `model:sonnet`, depending on every other child/);
  const e2e = rendered('next-task-e2e', fullContext);
  assert.match(e2e, /## Real-stack journey test \(beads labelled `e2e:real`\)/);
  assert.match(e2e, /Only this bead writes real-stack specs/);
  assert.match(e2e, /never call a real external service/);
  assert.match(e2e, /exception: real-stack/);
  assert.match(rendered('next-task-implement', fullContext), /exception: <refactor\|docs\|config\|real-stack>/);
  assert.match(rendered('next-task-write-tests', fullContext), /the `e2e:real` journey bead/);
  assert.match(rendered('next-task', fullContext), /or the `e2e:real` journey bead\), where/);
  assert.match(rendered('next-task-review', fullContext), /or the `e2e:real` journey bead\)/);
});

// ---------- beads that several clones create at once, and a gate that is red on the base branch ----------

test('skills sync beads only through beads-sync.mjs, and findings are never created with --parent', () => {
  for (const skill of SKILLS) {
    const out = rendered(skill, minimalContext);
    assert.doesNotMatch(out, /bd dolt pull/, skill);
    // The one bare push left is the last step of the recovery a person runs by hand.
    assert.equal((out.match(/bd dolt push/g) ?? []).length, skill === 'next-task-branch' ? 1 : 0, skill);
  }
  const findings = rendered('next-task-findings', minimalContext);
  const command = /ID=\$\(bd create[\s\S]*?echo "\$ID"/.exec(findings)[0];
  assert.doesNotMatch(command.split('bd update')[0], /--parent/);
  assert.match(command, /bd update "\$ID" --parent <epic-id>/);
});

test('next-task-finish: only a test that fails the same way on the base branch lets a red gate through', () => {
  const out = rendered('next-task-finish', minimalContext);
  assert.match(out, /PASS \| FAIL \| FLAKY \| BASE RED/);
  assert.match(out, /git worktree add --detach <temporary path> origin\/main/);
  assert.match(out, /\*\*with the same error\*\*/);
  assert.match(out, /one `FAIL` makes it `FAIL`/);
});
