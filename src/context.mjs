/**
 * Turns a validated wavework config (src/config.mjs) into the variables the skill templates use
 * (src/render.mjs). Repeated structures (check areas, model rules, findings epics) are computed here
 * as Markdown, so the template engine needs no loops.
 */

import { CODE_LENS, codeMapLayout } from './config.mjs';

const FINDING_CLASSES = {
  security: { kind: 'Real', typical: 'auth, permission, token, egress, path, subprocess, secret handling, missing re-authorization' },
  bugs: { kind: 'Real', typical: 'wrong behaviour, data loss, races, broken UX flows' },
  tests: { kind: 'Quality', typical: 'flaky tests, missing malicious-case or edge tests, CI gaps' },
  quality: { kind: 'Quality', typical: 'duplication, dead code, naming, design-system gaps, stale docs' },
};
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

const code = (s) => `\`${s}\``;
const orList = (items) => items.map(code).join(' or ');
const fill = (pattern, values) => pattern.replace(/\{(\w+)\}/g, (_, key) => values[key]);

function worktreeExpression(pattern, repoName) {
  const values = { repo: repoName ?? '$(basename "$MAIN")', unit: '<unit-id>' };
  // `../x` is a sibling of the main checkout; anything else is anchored at the main checkout itself.
  return pattern.startsWith('../')
    ? `$(dirname "$MAIN")/${fill(pattern.slice(3), values)}`
    : `$MAIN/${fill(pattern, values)}`;
}

function areaSection(area) {
  const lines = [
    `## ${area.name}: files under ${area.whenPaths.map(code).join(', ')}`,
    '',
    `- **Focused:** ${code(area.focused)}`,
    `- **Full:** ${code(area.full)}`,
  ];
  if (area.affected) lines.push(`- **Affected:** ${code(area.affected)}`);
  if (area.lint) lines.push(`- **Lint:** ${code(area.lint)}`);
  if (area.build) lines.push(`- **Build:** ${code(area.build)}`);
  if (area.e2e) lines.push(`- **E2E:** ${code(area.e2e)}`);
  return lines.join('\n');
}

function findingsRows(epicTitles) {
  return Object.entries(epicTitles)
    .map(([slug, title]) => {
      const { kind, typical } = FINDING_CLASSES[slug] ?? { kind: 'Quality', typical: '' };
      return `| ${kind} | ${title.replace(/^Findings:\s*/, '')} | ${code(slug)} | ${typical} |`;
    })
    .join('\n');
}

/**
 * Implementer models in agent order: the default first, then the other rule keys. The default is included
 * even without a rule of its own (rule is then null).
 *
 * @param {object} config validated config
 * @returns {{model: string, rule: string|null, isDefault: boolean}[]}
 */
export function implementerAgents(config) {
  const { default: fallback, rules } = config.models.implementers;
  return [fallback, ...Object.keys(rules).filter((m) => m !== fallback)].map((model) => ({
    model,
    rule: Object.hasOwn(rules, model) ? rules[model] : null,
    isDefault: model === fallback,
  }));
}

/** Where `init` installs the code map checker (src/targets.mjs) and how the skills call it. */
export const CODE_MAP_CHECKER = '.claude/scripts/code-map-check.mjs';

/**
 * Code map variables for the templates. File layout: the path as configured (templates render exactly the pre-0.2 text).
 * Folder layout: the index, the description limit and the checker command; the bead ID prefix is passed only when the
 * config names one (the checker derives it from `.beads/` otherwise).
 */
function codeMapContext(config) {
  const map = config.codeMap;
  if (!map) return false;
  if (codeMapLayout(map.path) === 'file') return { ...map, layout: 'file', folder: false };
  const prefix = config.tracker.idPrefix ? ` --id-prefix ${config.tracker.idPrefix}` : '';
  return {
    ...map,
    layout: 'folder',
    folder: true,
    indexPath: `${map.path}/index.md`,
    checkCommand: `node ${CODE_MAP_CHECKER} ${map.path}${prefix} --max ${map.maxDescription}`,
  };
}

const AREA_KINDS = [['maven', /\bmvnw?\b/], ['vitest', /\bvitest\b/], ['pytest', /\bpytest\b/]];

/**
 * One line per check area for the `AREAS` table of scripts/red-green-check.sh: `'name|kind|dir'`. The kind
 * (maven, vitest, pytest) is guessed from the area's focused command; anything else is `unsupported`, which the script
 * refines at run time (a Python project file makes it pytest, a playwright.config.* adds its e2e specs).
 */
function redGreenAreas(checks) {
  return checks.map((a) => {
    for (const field of [a.name, a.dir]) {
      if (/[|'\n]/.test(field)) throw new Error(`area "${a.name}": name and dir must not contain "|", "'" or newlines (red-green-check.sh area table)`);
    }
    const kind = AREA_KINDS.find(([, re]) => re.test(a.focused))?.[0] ?? 'unsupported';
    return `'${a.name}|${kind}|${a.dir.replace(/\/+$/, '') || '.'}'`;
  }).join('\n');
}

/** One line per guard: name, the paths that trigger it, the command. */
function guardsList(guards) {
  return guards.map((g) => `- ${code(g.name)} (changed files under ${g.whenPaths.map(code).join(', ')}): ${code(g.command)}`).join('\n');
}

/** The real stack's commands and trigger paths, or false without a `stack` config. */
function stackContext(stack) {
  if (!stack) return false;
  return { up: stack.up, e2e: stack.e2e, down: stack.down, paths: stack.whenPaths.map(code).join(', ') };
}

const SCOPE_TEXT = { bead: 'each bead', branch: 'branch review', both: 'each bead and branch review' };

/** Markdown table of the review lenses, the built-in code lens first. */
function lensTable(config) {
  const fallback = config.models.implementers.default;
  const rows = [
    `| ${code(CODE_LENS)} | each bead and branch review | always | ${code(`implementer-${fallback}`)} | the checklist under "Code lens" below |`,
    ...config.review.lenses.map((l) => {
      const when = [
        l.whenPaths ? `changed files under ${l.whenPaths.map(code).join(', ')}` : null,
        l.when ? l.when.replace(/\|/g, '/') : null,
      ].filter(Boolean).join('; or ') || 'always';
      return `| ${code(l.name)} | ${SCOPE_TEXT[l.scope]} | ${when} | ${code(`implementer-${l.model ?? fallback}`)} | ${l.checklist.replace(/\|/g, '/')} |`;
    }),
  ];
  return ['| Lens | Runs for | Runs when | Reviewer | Checks |', '|---|---|---|---|---|', ...rows].join('\n');
}

/**
 * @param {object} config validated config (see validateConfig)
 * @param {object} [options]
 * @param {string} [options.repoName] repository directory name for the worktree path; the skill asks the shell when absent
 * @returns {object} template variables
 */
export function buildContext(config, options = {}) {
  const { repoName } = options;
  const { worktree, models, checks } = config;
  const rules = models.implementers.rules;
  const labels = Object.keys(rules);
  if (!labels.includes(models.implementers.default)) labels.push(models.implementers.default);
  const agents = implementerAgents(config).map((a) => a.model);
  const branch = (values) => fill(worktree.branchPattern, values);
  const withE2e = checks.filter((a) => a.e2e);
  const titles = config.findings.epicTitles;
  const count = Object.keys(titles).length;
  // Example bead IDs use the repo's own prefix: tracker.idPrefix, else the repo name (beads' default prefix), else "proj".
  const prefix = config.tracker?.idPrefix ?? (/^[A-Za-z][A-Za-z0-9-]*$/.test(repoName ?? '') ? `${repoName.toLowerCase()}-` : 'proj-');
  const epicBranchExample = branch({ prefix: 'epic', unit: `${prefix}yy7`, slug: 'project-skeleton' });

  const codex = config.target === 'codex';
  return {
    // Target: Claude Code (default) or Codex. The Claude values are what every template said before the Codex target.
    codex,
    rulesFile: codex ? 'AGENTS.md' : 'CLAUDE.md',
    skillsDir: codex ? '.agents/skills' : '.claude/skills',
    agentsDir: codex ? '.codex/agents' : '.claude/agents',
    cmd: codex ? '$' : '/',
    args: codex ? 'the text after the skill name' : '`$ARGUMENTS`',
    baseBranch: config.baseBranch,
    repoName: repoName ?? '',
    worktreeExpr: worktreeExpression(worktree.pathPattern, repoName),
    worktreeExample: fill(worktree.pathPattern, { repo: repoName ?? 'repo', unit: `${prefix}cxk` }),
    branchExpr: branch({ prefix: '<prefix>', unit: '<unit-id>', slug: '<slug>' }),
    epicBranch: branch({ prefix: 'epic', unit: '<epic-id>', slug: '<slug>' }),
    branchGlob: branch({ prefix: '<prefix>', unit: '<unit-id>', slug: '*' }),
    taskBranchExample: branch({ prefix: 'task', unit: `${prefix}hae`, slug: 'event-worker-interrupt' }),
    epicBranchExample,
    runIdExample: branch({ prefix: 'epic', unit: `${prefix}1hxo`, slug: 'pipeline-dashboard' }).replaceAll('/', '.'),
    models,
    orchestrationModelName: codex ? models.orchestration : models.orchestration.charAt(0).toUpperCase() + models.orchestration.slice(1),
    modelLabelsOr: orList(labels.map((l) => `model:${l}`)),
    modelLabelPipe: labels.join('|'),
    implementerModelPipe: agents.join('|'),
    implementerAgentsPlain: agents.map((a) => `implementer-${a}`).join(' and '),
    implementerAgentsOr: orList(agents.map((a) => `implementer-${a}`)),
    modelRules: Object.entries(rules).map(([model, text]) => `- ${code(model)}: ${text}`).join('\n'),
    areaNamesPipe: checks.map((a) => a.name).join('|'),
    checksSection: checks.map(areaSection).join('\n\n'),
    depsSection: checks.map((a) => `- ${code(a.name)} (${code(a.dir)}, only if it exists)`).join('\n'),
    fullChecksList: checks.map((a) => `- ${code(a.name)}: ${code(a.full)}`).join('\n'),
    hasLint: checks.some((a) => a.lint),
    hasE2e: withE2e.length > 0,
    e2eList: withE2e.map((a) => `- ${code(a.name)}: ${code(a.e2e)}`).join('\n'),
    codeMap: codeMapContext(config),
    uiSkill: config.uiSkill ?? false,
    uiPaths: config.uiSkill ? config.uiSkill.appliesTo.map(code).join(', ') : '',
    findingsEpics: findingsRows(titles),
    findingsEpicCount: NUMBER_WORDS[count] ?? String(count),
    redGreenAreas: redGreenAreas(checks),
    noAttribution: !config.attribution.allowAiTrailer,
    dashboard: config.dashboard.enabled,
    reviewLenses: lensTable(config),
    lensNamesPipe: [CODE_LENS, ...config.review.lenses.map((l) => l.name)].join('|'),
    fullGateSkipPaths: config.fullGate.skipPaths.length ? config.fullGate.skipPaths.map(code).join(', ') : '',
    hasGuards: (config.guards ?? []).length > 0,
    guardsList: guardsList(config.guards ?? []),
    stack: stackContext(config.stack),
    hasAffected: checks.some((a) => a.affected),
    backupPush: config.run.backupPush,
    maxChildren: config.run.maxChildren,
  };
}
