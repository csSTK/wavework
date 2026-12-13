# Configuration: `.claude/wavework.json`

wavework reads one JSON file from the repository root. Unknown keys are rejected at every level, and all problems are reported together as `<json.path>: <reason>`. A complete example is [`examples/shipir.wavework.json`](../examples/shipir.wavework.json).

Minimal valid config:

```json
{
  "baseBranch": "main",
  "checks": [
    { "name": "app", "dir": ".", "whenPaths": ["src/"], "focused": "npm test", "full": "npm test" }
  ]
}
```

## Fields

| Path | Type | Required | Default |
|---|---|---|---|
| `target` | `"claude"` or `"codex"` | no | `"claude"` |
| `baseBranch` | string | yes | none |
| `worktree.pathPattern` | string | no | `"../{repo}-{unit}"` |
| `worktree.branchPattern` | string | no | `"{prefix}/{unit}-{slug}"` |
| `checks` | array of areas, at least one | yes | none |
| `models.planning` | string | no (yes for Codex) | `"opus"` |
| `models.orchestration` | string | no (yes for Codex) | `"opus"` |
| `models.advisors` | string | no (yes for Codex) | `"sonnet"` |
| `models.implementers.default` | string | no (yes for Codex) | `"sonnet"` |
| `models.implementers.rules` | map model name to text | no (yes for Codex) | haiku and sonnet rules (see `DEFAULTS` in `src/config.mjs`) |
| `tracker.kind` | `"beads"` | no | `"beads"` |
| `tracker.idPrefix` | bead ID prefix, e.g. `"shipr"` | no | derived by the code map checker from `.beads/` |
| `codeMap.path` | string, a `.md` file or a folder | required if `codeMap` is present | `codeMap` omitted |
| `codeMap.maxDescription` | integer 20 to 1000, folder layout only | no | `160` |
| `uiSkill.name` | string | required if `uiSkill` is present | `uiSkill` omitted |
| `uiSkill.appliesTo` | array of path prefixes, at least one | required if `uiSkill` is present | |
| `findings.epicTitles` | map category to epic title | no | four categories, see below |
| `attribution.allowAiTrailer` | boolean | no | `false` |
| `dashboard.enabled` | boolean | no | `true` (`false` for Codex, where `true` is an error) |
| `dashboard.port` | integer 1024 to 65535 | no | `4690` |
| `dashboard.tokensFile` | repo-relative path to a `.css` file | no | omitted |
| `review.lenses` | array of lenses | no | `security`, plus `ui` and `ux` with a `uiSkill` (see below) |
| `fullGate.skipPaths` | array of `folder/` prefixes or `*.<ext>` | no | `["docs/", ".beads/", "*.md"]` |
| `guards` | array of guards | no | none |
| `stack` | object: `up`, `e2e`, `down`, `whenPaths` | no | omitted |
| `run.backupPush` | boolean | no | `true` |
| `run.maxChildren` | integer 1 to 500 | no | `15` |

All strings must be non-empty.

### `target`

The coding agent the files are written for. `"claude"` (Claude Code, the default) is the main target. `"codex"` writes the same pipeline for the OpenAI Codex CLI: skills to `.agents/skills/`, implementer agents as TOML to `.codex/agents/`, project rules read from `AGENTS.md`. With Codex the `models` names are required (the defaults are Claude models) and the dashboard is not available. See [codex.md](codex.md).

### `baseBranch`

Branch that work branches from and is pushed back to. Example: `"dev"`.

### `worktree`

Each run works in its own git worktree. Patterns use placeholders in braces.

- `pathPattern`: allowed placeholders `{repo}` (repository directory name) and `{unit}` (epic or bead ID). Must contain `{unit}`. Example: `"../{repo}-{unit}"`.
- `branchPattern`: allowed placeholders `{prefix}` (`epic` or `task`), `{unit}` and `{slug}` (2 to 5 lowercase words from the title). Must contain `{unit}`. Example: `"{prefix}/{unit}-{slug}"`.

Any other placeholder is an error.

### `checks`

One entry per area of the codebase with its own test commands. Area names must be unique.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | string | yes | Unique area name, e.g. `"backend"` |
| `dir` | string | yes | Directory commands run from, relative to the repo root (no leading `/`, no `..` segments; `.` is fine) |
| `whenPaths` | array of strings, at least one | yes | Path prefixes relative to the repo root (no leading `/`, no `..` or `.` segments such as `./x`); `.` alone means the whole repo; the area counts as changed when a changed file path starts with one |
| `focused` | string | yes | Command for the changed part only |
| `full` | string | yes | Command for the whole area |
| `affected` | string | no | Command that runs only the tests affected by the files in `WAVEWORK_CHANGED` (one per line), e.g. `pnpm vitest related --run $WAVEWORK_CHANGED`; used to re-verify a task and after a rebase, instead of the focused command |
| `lint` | string | no | Lint command |
| `build` | string | no | Build command |
| `e2e` | string | no | Browser or end-to-end command |

### `models`

Which model each role uses (Claude Code model aliases such as `opus`, `sonnet`, `haiku`). `planning` runs `/text-to-task`, `/bug-to-task`, `/retro` and `/findings-triage`; `orchestration` runs `/next-task*`. `advisors` is the model of the read-only helper sub-agents those planning skills start: the council seats of `/text-to-task`, the reproducer of `/bug-to-task` (it writes only a test, in a throwaway worktree), the analyst of `/retro` and the checkers of `/findings-triage`; it is passed as the Agent tool's `model`. `implementers.default` is used when no rule picks another; `implementers.rules` maps a model name to the text that says when to use it. Example:

```json
"implementers": { "default": "sonnet", "rules": { "haiku": "Small, low-risk changes only." } }
```

When `rules` is given it replaces the default rules entirely.

### `tracker`

`kind` must be `"beads"`, the only supported tracker.

`idPrefix` (optional): the prefix of your bead IDs, with or without the trailing `-` (`"shipr"` for `shipr-abc1`; stored as `shipr-`). The code map checker uses it (it must not find bead IDs in code map entries), and the skills' example IDs and branch names use it (without it: the repository directory name). Without it the checker reads the prefix at run time from `.beads/config.yaml` (an uncommented `issue-prefix:`), else from the first ID in `.beads/issues.jsonl`, and skips the rule when it finds none. Set it when your repo has neither.

### `codeMap` (optional)

Lets agents find files without reading the whole codebase. Omit the whole object if the repo has no code map. `path` is repo-relative (no leading `/`, no `..` segments) and selects one of two layouts:

- **File layout:** `path` ends in `.md`, e.g. `"docs/CODE_MAP.md"`. One file with one line per source file (`path: what it is`) that implementers keep current. Nothing is checked and no script is installed; the rendered skills are the same as in 0.1.x.
- **Folder layout:** `path` does not end in `.md`, e.g. `"docs/code-map"`. The folder holds one map file per module (any depth) and an `index.md` that maps path prefixes to those files. Agents read the index, open only the module file for their path, and update its lines in the same change; each entry is one line `- <path>[, <path>...]: <description>` of at most `maxDescription` characters. `init` and `update` require `<path>/index.md` (a real folder and file, no symlinks) and fail with `codeMap.path "...": must contain index.md` otherwise; the path may only contain letters, digits, `.`, `_`, `-` and `/`, and `.` itself is not allowed. The folder layout also installs `.claude/scripts/code-map-check.mjs`; `next-task-finish` runs it and fixes violations before committing, `next-task-review` runs it read-only. Switching the layout in the config and running `update` adds or removes the script (a locally edited copy is kept for review).

A path without `.md` is always a folder: in 0.1.2 an extension-less single file such as `"docs/CODE_MAP"` was accepted, now `update` fails until you add the `.md` suffix.

`maxDescription` (folder layout only, default 160): the longest description the checker accepts and the skills tell agents to write. Using it with a `.md` path is an error.

The checker (`node .claude/scripts/code-map-check.mjs [dir] [--id-prefix p-] [--max N]`) enforces, per entry: description length, no bead ID (see `tracker.idPrefix`), every path exists with exact case (`{A,B}` braces and `*`, `?`, `**` globs allowed; the path must be normalized and inside the repository), no path listed twice; per folder: every map file is linked from `index.md` and every index link exists. Exit code 0 ok, 1 violations printed as `file:line: message`, 2 usage error.

### `uiSkill` (optional)

A skill implementers must read before touching UI. `name`: the skill name, `appliesTo`: repo-relative path prefixes it covers (no leading `/`, no `..` segments). Example: `{ "name": "apple-design", "appliesTo": ["frontend/"] }`.

### `findings.epicTitles`

Maps a finding category (any key) to the title of its standing epic. Defaults: `security` "Findings: Security & authorization", `bugs` "Findings: Bugs & correctness", `tests` "Findings: Tests & CI stability", `quality` "Findings: Code quality, UI & docs". Categories you give override the default title; the others keep theirs.

### `attribution`

`allowAiTrailer`: `false` (default) means commits and PRs carry no AI attribution trailers. Set `true` to allow them.

### `dashboard`

The pipeline dashboard (see [dashboard.md](dashboard.md)). `enabled: false` leaves out the `Record:` lines in the skills, the runtime in `.claude/wavework/dashboard/` and its three hooks; `update` removes what an earlier run installed. `port`: where the server listens (127.0.0.1 only). `tokensFile`: a CSS file of your design tokens (no leading `/`, no `..` or `.` segments, no backslash, must end in `.css`) that the UI loads after its neutral default theme. Example: `{ "port": 4690, "tokensFile": "frontend/src/shared/styles/tokens.css" }`.

### `review.lenses`

Every review (after each bead, and the branch review before the push) is split into **lenses**: one fresh read-only reviewer per lens, started in parallel, each with one checklist, merged into one must-fix list. The built-in `code` lens always runs (acceptance criteria, red-green output, CLAUDE.md rules, code map, scope creep, secrets) and cannot be configured. The lenses listed here are the others; a configured list replaces the defaults, `[]` leaves only `code`.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | lowercase letters, digits, `-` | yes | lens name, not `code`; unique |
| `checklist` | string | yes | what the reviewer checks |
| `scope` | `"bead"`, `"branch"` or `"both"` | no, `"bead"` | per-bead review, branch review, or both |
| `whenPaths` | array of path prefixes or `<folder>/**/*.<ext>` / `**/*.<ext>` patterns | no | runs when a changed file starts with one of the prefixes or matches one of the patterns (that extension below that folder, any depth) |
| `when` | string | no | runs when the orchestrator judges the diff matches this text |
| `model` | an implementer model | no, the default implementer | the reviewer is `implementer-<model>` |

Without `whenPaths` and `when` a lens always runs; with both, either one is enough. A pattern keeps a lens off code it has nothing to say about: with server and UI code under one `src/`, a UI lens with `"whenPaths": ["src/**/*.tsx", "src/**/*.css"]` skips server-only changes. Defaults: `security` (per bead, `when` the diff touches auth, sessions, permissions, secrets, crypto, LLM prompts or input reaching a shell, path, query or outbound request), and with a `uiSkill` also `ui` (per bead, `whenPaths` = `uiSkill.appliesTo`, checks the UI skill, states, themes and accessibility) and `ux` (branch review, same paths, checks the flows end to end). Give `security` your own trigger by listing the lenses yourself, e.g. the areas of your model rules' "never for haiku" list. Every must-fix item is typed `impl` (back to the implementer) or `spec` (the bead itself is wrong; the child stops and goes back to planning).

### `fullGate.skipPaths`

`next-task-test full` runs the **Full** command of each area the branch changed (and of every area when a changed path belongs to no area). Paths matching `skipPaths` never trigger an area, so a branch that only changes them skips the gate. Entries are folder prefixes ending in `/` or `*.<ext>`. `[]` turns skipping off.

### `guards`

Project checks that run right before the push, after the last rebase, when the branch changes one of their paths. Typical: migration versions that clash with ones another branch pushed in the meantime, or an API snapshot that no longer matches. wavework knows no language: the command is yours, wavework decides when it runs and stops the push when it fails. Recipes in [guards.md](guards.md).

| Field | Type | Required | Meaning |
|---|---|---|---|
| `name` | lowercase letters, digits, `-` | yes | unique guard name |
| `whenPaths` | array of path prefixes, at least one | yes | runs when a changed file starts with one of them |
| `command` | string | yes | run from the worktree root; exit 0 passes |

The command gets `WAVEWORK_BASE` (e.g. `origin/dev`) and `WAVEWORK_CHANGED` (the branch's changed files, one per line). `next-task-finish` runs the guards after every rebase (a failure stops the run before the push, the beads stay open); `/pr-review` runs them after its rebase step and treats a failure like a test failure caused by the PR. Example:

```json
"guards": [
  { "name": "flyway-versions", "whenPaths": ["backend/src/main/resources/db/migration/"], "command": "node scripts/check-migrations.mjs" }
]
```

### `stack`

The real stack for end-to-end tests without a faked API: your backend and database actually running, services outside them faked by the backend's test mode. All three commands run from the worktree root with `WAVEWORK_RUN` set to the run id, so `up` can choose its own compose project name and ports; they run under the same `flock` as full test runs, and `down` always runs. Setup guide: [real-stack.md](real-stack.md).

| Field | Type | Required | Meaning |
|---|---|---|---|
| `up` | string | yes | starts an isolated stack: throwaway database, migrations, seeded test user, backend in test mode, frontend pointing at it |
| `e2e` | string | yes | runs the real-stack suite; a spec file appended runs just that spec |
| `down` | string | yes | stops the stack and removes its data |
| `whenPaths` | array of path prefixes, at least one | yes | the full gate runs the suite when a changed file starts with one of them |

With a `stack`, `/text-to-task` adds one last child per epic with user-visible changes under `whenPaths`: "Real-stack journey test: <feature>", labelled `e2e:real`, depending on every other child. Only that child writes real-stack specs (`next-task-e2e`); its red-before-green is a stated exception, because the features land in earlier waves. The full gate (`next-task-test full`) runs the whole suite when the branch changes `whenPaths`, and `/pr-review` always runs it. Example:

```json
"stack": { "up": "scripts/stack.sh up", "e2e": "pnpm --dir frontend e2e:real", "down": "scripts/stack.sh down", "whenPaths": ["backend/", "frontend/src/"] }
```

### `run`

Limits of one `/next-task*` run.

- `backupPush` (default `true`): after each wave that committed something, push the run's branch (`epic/...`, `task/...`) to origin as a backup, so a crashed session, a removed worktree or a lost machine loses nothing. Updated with `--force-with-lease` on that branch only after the finish rebases it, and deleted from origin once the run has pushed to the base branch. Repositories whose CI runs on every pushed branch see one more CI run per wave; set `false` to keep runs local until the push.
- `maxChildren` (default `15`): the most children one run plans. A larger epic is done in several runs of the same command, each landing what it finished; `/text-to-task` splits requests larger than this into several chained epics.

## API

`src/config.mjs` exports `validateConfig(raw)` (pure), `loadConfig(repoRoot)` (reads `.claude/wavework.json`, errors name the file) and `DEFAULTS`.
