# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.12.0] - 2026-12-29

From an analysis of 199 Taskpod tasks and 96 local runs: runs working at the same time gave the same bead ID to different findings (105 IDs in one repository, 41 in another), which broke the beads sync and lost findings, and full gates stopped finished work for tests that were already broken on the base branch.

### Added

- **`.claude/scripts/beads-sync.mjs`** (always installed) replaces the bare `bd dolt pull` and `bd dolt push` in every skill. When two clones gave one ID to different beads, this clone's bead gets a new ID, with its labels, dependencies and mentions, and the sync goes on; before, the pull stopped with a merge conflict. When both sides changed the same bead and only bookkeeping differs (in progress here, closed there), it is merged too; if text, labels or links would be lost it stops (exit 3), and a `bd` older than the database is named as such (exit 4, `needs_env`).
- `next-task-deps` checks that the lint command, the tools of the full gate and the outside hosts a task needs work, before anything is implemented.

### Changed

- **Findings get their own random ID:** `next-task-findings` creates the bead first and moves it under its category epic afterwards. `bd create --parent` numbers per clone, which caused the collisions.
- **Full gate, base rule:** a test that fails twice is run once on the base branch. If it fails there with the same error, the gate is `BASE RED`: the test is filed and the run lands. Anything else still stops the run.

### Fixed

- Dashboard: an agent's duration starts at its own prompt. Messages queued in the parent session made about one in five agents look longer than their run.

## [0.11.0] - 2026-12-13

Changes from an analysis of every recorded run in four repositories. The biggest costs were finished work lost when a run stopped before its single push, one blocked task holding back a whole epic, restarted sessions waiting for "continue", and mid-run questions stalling runs for hours.

### Added

- **Run state on disk.** `.claude/scripts/run-state.mjs` (always installed) keeps each run's plan, per-task status and verification facts in `<git common dir>/wavework-runs/<unit>.json`. `verify` is a deterministic check before the push: clean worktree, and every committed task has its commit, passing focused tests, a red-green result and a review PASS. `end` writes `<unit>.result.json` (`ok`, `needs_decision`, `needs_env`, `already_done` or `stopped`, with landed, blocked and skipped beads and open questions) for whoever started the run.
- **Resume after a restart.** A SessionStart hook (Claude Code) lists unfinished runs; after a restart or compaction it tells the session to continue from the recorded state.
- **Partial landing.** When some tasks are blocked and others committed, the committed ones land and their beads close; the blocked tasks' uncommitted work is saved under `refs/wavework/wip/<bead>` and restored on the next run. Beads still close only once their code is on the base branch.
- **Backup push** of the run branch after each wave (`run.backupPush`, default `true`), deleted after the push. **`run.maxChildren`** (default 15) caps the tasks of one run; `/text-to-task` splits larger requests into chained epics.
- **Unattended mode:** `--unattended` or `WAVEWORK_UNATTENDED=1` never asks (takes the documented default or ends `needs_decision`) and never ends its turn while the run is in progress. See `docs/unattended.md`.
- **`red-green-check.sh --files <paths>`** limits the check to one task's file set, so other tasks' half-written tests in the shared worktree stay out. pytest areas (found by their command or a Python project file) and Playwright specs (an area with `playwright.config.*`) are now checked; e2e specs that cannot run on the old code are a SKIP, not an error.
- `checks[].affected`: an optional command that runs only the tests affected by `WAVEWORK_CHANGED`, used to re-verify a task and after a rebase.
- Review lens `whenPaths` accept `<folder>/**/*.<ext>` and `**/*.<ext>`, so a UI lens can skip server-only changes in a shared `src/`.
- Every sub-agent prompt starts with `Role: <role>`; the dashboard's `agent` events record it, so cost can be split by step.

### Changed

- **Questions park a task** instead of stopping the run; every open question is listed in the report. CI is watched after the push by default (`--no-watch-ci` skips it; `--watch-ci` is still accepted).
- `next-task-finish` runs the branch review before the full gate, so the gate runs once on the final code, and runs `run-state.mjs verify` before the push. Its fix commit is now `Fix branch review findings of <unit-id>` (no bead ID in parentheses). A stop keeps the run state for the rerun; a pushed run is ended after the CI step.
- The plan closes tasks whose commit already reached the base branch instead of implementing them again.
- Findings: notes are appended (`--append-notes`; `--notes` replaced the earlier ones), new findings are pushed with `bd dolt push` at once, priority 4 and nits are listed in the report instead of filed, and duplicates are also searched by file path. `bd close` uses `--reason`.
- A review round in which every lens passes ends the review: no extra rounds for nits or touch-ups.
- `red-green-check.sh` prints untouched tests as one `UNCHANGED` count instead of a row each, and a blank line added next to a new test no longer marks its neighbour as changed.
- Implementers: read before Edit, the `Bash` tool, no Monitor or `sleep` polling, red proven by running (never by stash or reset), and no report while their own commands still run. A test the run skips for a missing database is no red evidence and no pass.
- `/pr-review` never says "Ready to merge" when part of the whole suite did not run ("Not fully tested: ...").
- Reports of `/next-task*` and `/pr-review` end with a **Safe to exit** block (pushed, still running, kept).
- `next-task-branch` gives `bd dolt pull` a timeout and lists the recovery steps for a diverged beads database.

## [0.10.0] - 2026-12-04

### Added

- Codex target (experimental): `"target": "codex"` in `.claude/wavework.json` writes the pipeline for the OpenAI Codex CLI. Skills go to `.agents/skills/`, implementer agents to `.codex/agents/implementer-<model>.toml`, and the skills read `AGENTS.md`, ask in chat with numbered options, start sub-agents by name and wait for CI in the foreground. Model names are required for Codex; the dashboard is not available there. See `docs/codex.md` and `examples/codex.wavework.json`.
- `test/claude-output.test.mjs` freezes every file written for Claude Code (five configs), so other targets cannot change the Claude output.

### Changed

- `init` and `update` may write to `.agents/` and `.codex/` besides `.claude/` (only the Codex target does). Their lock keys are `../.agents/...` and `../.codex/...`, checked like `.claude/` paths (no symlinks, no `..`). Claude Code output and lock files are unchanged.

## [0.9.0] - 2026-12-03

### Added

- **Guards** (`guards` in the config): your own pre-push checks, each with `name`, `whenPaths` and `command`. `next-task-finish` runs the guards whose paths the branch changes after every rebase, with `WAVEWORK_BASE` and `WAVEWORK_CHANGED` set; a failure stops the run before the push and the beads stay open. `/pr-review` runs them after its rebase and treats a failure like a test failure caused by the PR. wavework ships no language-specific guard; `docs/guards.md` has tested recipes for Flyway version clashes, Alembic multiple heads, API snapshots and file names that differ only in case.
- **Real-stack e2e** (`stack` in the config: `up`, `e2e`, `down`, `whenPaths`): end-to-end tests against your real backend and database, with services outside them faked by the backend's test mode. `/text-to-task` adds one last child per epic with user-visible changes, "Real-stack journey test: <feature>" (label `e2e:real`), depending on every other child; only that child writes real-stack specs (`next-task-e2e`), as a stated red-before-green exception. `next-task-test full` runs the whole suite when the branch changes `whenPaths`, `/pr-review` always runs it. The three commands get `WAVEWORK_RUN`, run under the test `flock`, and `down` always runs. `docs/real-stack.md` describes the one-time setup with a tested docker compose example.

Without `guards` and `stack` the rendered skills are unchanged.

## [0.8.0] - 2026-12-03

### Added

- **Run lock.** `next-task-branch` locks the unit (epic ID, or the first bead ID) with the new `.claude/scripts/run-lock.mjs` before it creates or resumes the worktree. The lock is a file in the git common dir, created atomically, so a second session on the same unit stops with the holder's start time, host and worktree instead of resuming into the first session's worktree. Every end of the run releases it with its token; a crashed run's lock is taken over with `--force` only after the user confirms. Run `wavework update` to install the script.

### Changed

- **Beads close after the push.** `next-task-finish` writes the docs (step 4) and pushes (step 5) first, then closes the beads and runs `bd dolt push` (step 6). A failed gate, rejected push or abandoned run no longer leaves beads closed whose code never reached the base branch. The `.beads/issues.jsonl` snapshot in the docs commit shows the run's beads still in progress; the next run's export catches up. A resumed run whose branch was already pushed ("pushed, not closed") goes straight to closing the beads.

## [0.7.0] - 2026-11-29

### Added

- **Council in `/text-to-task`.** A new step between the scope check and the breakdown: three independent, read-only sub-agents (Architect: simplest breakdown; Skeptic: risks and their mitigations; Test critic: testable criteria and the tests that prove them) run in parallel without seeing each other's answers, then the planner merges them and asks the user about real disagreements. Runs for large requests (4 or more children, more than one area, or security/architecture rules touched), always with `--council`, never with `--no-council`.
- **`/bug-to-task`**: turns a bug report into one bug bead with a reproduction test. A sub-agent writes the smallest test that fails on `origin/<base>` for the reported reason, in a throwaway detached worktree that is removed afterwards; the bead carries the test code and makes "the reproduction test passes" its first acceptance criterion. Checks for duplicates and the closed bead or commit behind a regression first.
- **`/findings-triage`**: checker sub-agents go through the open findings under the standing findings epics and check each against `origin/<base>` (valid, fixed, stale, duplicate, wrong category or priority, not runnable). One proposal table; only approved rows are applied. Security and priority 0–1 findings are only closed as fixed with a checked commit.
- **`/retro`**: an analyst sub-agent summarizes recent runs (the dashboard's run records when enabled, plus blocked children, review rounds, spec must-fixes, red-green exceptions, flakes and findings); problems that happened at least twice become proposals for CLAUDE.md, `review.lenses` or model rules, applied only when the user picks them. Never edits files wavework manages.
- `models.advisors` (default `sonnet`): the model of those helper sub-agents, passed as the Agent tool's `model`.

## [0.6.0] - 2026-11-26

### Added

- **`/pr-review`** skill, used whenever the user asks to merge a pull request: reviews the PR with the branch-review lenses (each must-fix with a suggested fix, applied only on a yes), rebases it onto its base when it is behind, runs the full command of every area (and e2e), fixes failures the PR caused (failures that also happen on the base are filed as findings instead), pushes with a lease, waits for CI, posts one summary comment, and merges only after the user picks a merge method. Never `--admin` or `--auto`; fork PRs are reviewed and tested but never pushed to.

## [0.5.0] - 2026-11-22

### Added

- **Review lenses.** `next-task-review` runs one fresh reviewer per lens in parallel and merges their findings: the built-in `code` lens always, plus `review.lenses` from the config (defaults: `security` when the diff touches risky areas, and with a `uiSkill` a per-bead `ui` lens and a branch-level `ux` lens). Each must-fix is typed `impl` (back to the implementer) or `spec` (the bead is wrong: the child stops like a blocked one and goes back to planning).
- **Flaky-test rule** in `next-task-finish`: the full gate reruns only the failing tests, once. A flake in code the branch didn't touch is filed as a `tests` finding and the run continues; anything else stops. `next-task-findings` also checks closed beads for a failing test and files regressions with a raised priority.
- `fullGate.skipPaths` (default `docs/`, `.beads/`, `*.md`).

### Changed

- `next-task-test full` runs only the areas the branch changed (all of them when a path belongs to no area), and nothing for docs-only branches. After a re-rebase before the push, the gate reruns only for areas both the new base commits and the branch change.
- The full gate runs in a sub-agent that reports a short verdict, and the orchestrator is told to keep its context small: checks log to a file in the git dir and only the tail is read, implementer and reviewer reports have a fixed short format.
- `next-task-test` says how to run and wait for checks: foreground with an explicit timeout, background only with the completion notification (no `sleep`, no polling), full/e2e/red-green under `flock` on the git common dir, never `pkill`/`pgrep` by pattern. `next-task-implement` forbids `git stash`/`reset`/`checkout -- <file>`/`clean` in the shared worktree.
- `review` Record lines are one per round with `--lenses`.

### Fixed

- Dashboard: sub-agent tokens and cost were never recorded when the sub-agent started in the main checkout (the usual case): `SubagentStop` now also finds the run by the worktree path named in the agent's transcript.
- Recorder: `--units a b` (space-separated) is split like `a,b`; `--bead` must be a bead id (or `branch`), so an empty variable no longer records `bead: true`.

## [0.4.1] - 2026-11-21

### Fixed

- The skills' example bead IDs, branch names, worktree paths and run ids use the repository's own bead prefix (`tracker.idPrefix`, else the repository directory name) instead of Shipir's `shipr-`, and `text-to-task`'s title example is no longer Shipir-specific.

## [0.4.0] - 2026-11-21

### Added

- Dashboard: an **Agents** section in the run detail shows every agent of the run (orchestrator, implementers, reviewers) with the step it is in right now (e.g. `next-task-test`), how long it has been in that step and running in total, and its model; expand an agent for its steps so far. Click a bead (in the pipeline graph or the Beads table) to see only that bead's agents. The "Now" line names the step too (`rumbo-11y.35 (sonnet) in next-task-test`).
- A third dashboard hook, `PreToolUse` with matcher `Read|Skill` (`hooks/agent-step.mjs`): when an agent reads or runs a skill inside a run's worktree it records an `agent-step` event with the skill, agent id and type, model and bead. `next-task-implement` records its steps 2–5 (write tests, code, e2e, test) with `agent-step` Record lines. Run `wavework update` to install it.

### Fixed

- Beads stay in sync across clones: `next-task-branch` and `text-to-task` pull before work, `next-task-finish` exports `.beads/issues.jsonl` before the documentation commit and pushes the beads after the git push, `text-to-task` pushes the beads it created.

## [0.3.2] - 2026-11-17

### Changed

- Implementer retries are no longer blind: after a failed focused run and before changing code again, the implementer writes one line with the root cause read from the failing output and the fix it will make; if two consecutive failed runs show the same root cause it changes the approach. The 3-run retry cap is unchanged, and a BLOCKED report now lists the root-cause line of each failed run (`next-task-implement`, `next-task-test`).
- The reviewer reads the diff first (`git diff -U10`) and reads more of a changed file only where the diff isn't enough, with line ranges or grep; whole files only when they are small or mostly rewritten. This keeps the reviewer's context small on large changes, above all in the branch review (`next-task-review`).

## [0.3.1] - 2026-11-14

### Removed

- README: the comparison section with another tool.

## [0.3.0] - 2026-11-14

### Fixed

- Pipeline dashboard: runs of a second repository no longer stay invisible until the first repository's server is stopped. Every repository uses the same port (4690 by default), and the SessionStart hook accepted any healthy dashboard on it, so a session in repository B kept showing repository A's server and B's runs. `/api/health` now reports the run store it serves (`store`); the hook only accepts a server that serves its own repository's store (servers from before this change are matched by their checkout) and otherwise uses the next port (up to 9 above the configured one), starting its own server there. It prints the dashboard URL at every session start, so the actual port is always visible.

### Changed

- Pipeline dashboard UI, laid out like a GitHub Actions run. Each run in the list shows its stages as a strip (Plan, Wave 1..n, Finish, CI; one per epic for a batch), each with a status icon (succeeded, failed, in progress, queued, skipped), a line saying what the agents are doing right now (e.g. `Wave 2 · rumbo-qu3.2 (sonnet) fixing review round 1`), how long ago the last event was (flagged as quiet after 20 minutes) and failure and warning counts. The run page has a stage sidebar, a pipeline graph with sub-steps (Deps, Review, Push) and beads per wave, a "Now" banner, and Annotations listing every problem with the stage it happened in: failed tests, review rounds that asked for fixes (a warning once a later round passed), blocked beads, red-before-green exceptions, where a blocked run stopped, and failed CI workflows. The bead, review, test, finding and CI tables stay below.
- New default theme tokens for the status icons and the layout (`--color-status-*`, `--color-on-status`, `--size-icon`, `--size-sidebar`, `--size-stage`, `--size-connector`, `--duration-spin`, `--page-width-detail`); a project `tokensFile` may override them.

## [0.2.0] - 2026-11-13

### Added

- Folder code map layout. `codeMap.path` may now name a folder (a path that does not end in `.md`, e.g. `"docs/code-map"`) instead of a single file. The folder must contain an `index.md` (path prefix to module file table) next to one map file per module; `init` and `update` check this and fail with a clear error before writing anything. Optional `codeMap.maxDescription` (integer 20 to 1000, default 160) sets the longest allowed entry description. The skills then tell agents to read the index, open only the module file that covers their path, and update its lines in the same change (`next-task-implement`, `next-task-code`, `next-task-plan`, `text-to-task`, the implementer agents); `next-task-finish` runs the checker and requires a clean result before committing; `next-task-review` flags missing, stale and over-limit entries.
- Code map checker, installed as `.claude/scripts/code-map-check.mjs` for the folder layout only (Node built-ins, run with `node`; a switch back to the single-file layout removes it on `update`). Rules: description at most `codeMap.maxDescription` characters, no bead IDs, every listed path exists (exact case, normalized repo-relative paths, `{A,B}` braces and `*` `?` `**` globs, no symlink escaping the repository), every map file linked from `index.md`, no path listed twice, no malformed bullets. Exit code 0 ok, 1 violations (`file:line: message`), 2 usage error.
- Optional `tracker.idPrefix` (e.g. `"shipr"`) names the bead ID prefix for the checker's no-bead-ID rule. Without it the checker derives the prefix at run time from `.beads/config.yaml` (`issue-prefix`) or the first ID in `.beads/issues.jsonl`, and skips the rule when neither exists.

### Changed

- Compatibility: in 0.1.2 any string was a single-file `codeMap.path`; now only a path ending in `.md` is the file layout, so an extension-less path such as `"docs/CODE_MAP"` is read as a folder and `update` stops with a clear error until you add the `.md` suffix (or create the folder with an `index.md`).
- `examples/shipir.wavework.json` uses the folder layout (`"docs/code-map"`). A config with a single-file `codeMap.path` (ending in `.md`) renders byte for byte as in 0.1.2; `test/fixtures/shipir-file-layout.wavework.json` keeps that case under the golden tests.

## [0.1.2] - 2026-11-13

### Fixed

- `init` and `update` derive the repository name for the worktree example (`../<repo>-<unit-id>`) from the main checkout (the directory above `git rev-parse --git-common-dir`, as the skills do) instead of the current directory name, so running them in a linked worktree no longer renders the worktree's own name. `next-task-branch` therefore renders the same in every checkout.
- `init` and `update` work from a subdirectory or a linked worktree: they resolve the working tree root with `git rev-parse --show-toplevel` and use its `.claude/` (a worktree gets its own, as `.claude/` is committed per checkout). `--config <file>` stays relative to the directory you run in. Path safety is unchanged (symlinked `.claude/` and `..` paths are still refused). Outside a git working tree (or in a bare repository) they now fail with `not inside a git repository working tree` instead of looking for `.git` in the current directory.
- `init` and `update` print `wavework: repository <root> (<name>)` as their first line, so it is visible which repository they act on (the enclosing git repository's working tree root, e.g. when run from a directory nested inside another repository). Their git calls ignore inherited `GIT_DIR`, `GIT_WORK_TREE` and similar variables, so a stray one can no longer move `.claude/` outside the repository.
- `wavework dashboard` also resolves the working tree root, so it starts the checkout's own installed server from a subdirectory or a linked worktree.
- `next-task-e2e` template: the "Run" section is a single list of commands per area, without the stray blank line and the duplicate Focused/Full list.
- Generated agent descriptions no longer read `Scope: <rule>`: they say `Implements a planned beads task. Use it when this rule applies: <rule> Pass the bead ID.`

## [0.1.1] - 2026-11-13

### Added

- `wavework init --adopt` for repositories that already have hand-written pipeline files: existing files with identical content are kept and locked, differing files are kept untouched with the rendered version written to `<file>.wavework-new` and listed with a short `+N -M` line diff summary, missing files are created, and a script whose content matches but whose exec bit is wrong gets the bit fixed. The lock records the rendered hash for every target, so `update` keeps reporting unresolved files (exit code 2) until you merge and delete the `.wavework-new` file or make the file equal to the rendered one. `--adopt` needs `.claude/wavework.json` or `--config` (no starter config for adoption), refuses an existing lock, supports `--dry-run`, and applies the same path safety as `init`.

### Changed

- `update` reports a file whose `.wavework-new` still exists even when upstream did not change since the last run, so unresolved review files no longer go silent, and it fails closed (exit 1, nothing written) when a symlink sits at a `.wavework-new` path.

## [0.1.0] - 2026-11-13

### Added

- Package skeleton: `wavework` CLI with `--version` and `--help`, test setup with `node:test`, and CI on Node 22 and 24.
- Config: `src/config.mjs` validates and loads `.claude/wavework.json` (defaults, unknown-key rejection, errors as `<json.path>: <reason>`), documented in `docs/config.md` with Shipir's values as `examples/shipir.wavework.json`.
- Skill templates: the 14 `next-task*` skills as `templates/skills/<name>/SKILL.md`, rendered by `src/render.mjs` (`{{var}}`, `{{#if}}`/`{{else}}`) from `src/context.mjs`; golden test against Shipir's skills with reviewed differences in `docs/porting.md`.
- Agent, skill and script templates: the implementer agents (one file per implementer model), the `text-to-task` and `watch-ci` skills and `red-green-check.sh` with its test; `src/targets.mjs` maps every template to its `.claude/` target. `red-green-check.sh` needs only bash, git and node, discovers Maven and Vitest tests and prints `SKIP <area>: unsupported` for other areas.
- `wavework init` and `wavework update`: render the templates into `.claude/`, record a sha256 lock (`docs/lock.md`), keep locally edited files and write `<file>.wavework-new`, restore lost exec bits, merge hooks into `.claude/settings.json` without touching foreign entries, `--dry-run`, exit code 2 when files need review. Every path stays inside `.claude/` (no `..`, absolute paths or symlinks, also for a tampered lock). Config path fields (`checks[].dir`, `whenPaths`, `codeMap.path`, `uiSkill.appliesTo`) must be repo-relative; `.` means the whole repo.
- Pipeline dashboard: `init`/`update` install the recorder, hooks, server and UI into `.claude/wavework/dashboard/` (committed, works in worktrees without `node_modules`) and register its `SessionStart`/`SubagentStop` hooks while `dashboard.enabled`; `dashboard.port` and `dashboard.tokensFile` in the config; `wavework dashboard` starts the server; the skills' `Record:` lines follow the config; neutral default theme; disabling removes its hooks and unedited runtime files on `update` (`docs/dashboard.md`).
- README: install, daily use, configuration, upgrading, and dashboard. `scripts/smoke.sh` runs the README commands against the packed package in CI (`smoke` job), and `test/readme.test.mjs` fails when a README command has no smoke step or test.

[Unreleased]: https://github.com/csSTK/wavework/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/csSTK/wavework/releases/tag/v0.12.0
[0.11.0]: https://github.com/csSTK/wavework/releases/tag/v0.11.0
[0.10.0]: https://github.com/csSTK/wavework/releases/tag/v0.10.0
[0.9.0]: https://github.com/csSTK/wavework/releases/tag/v0.9.0
[0.8.0]: https://github.com/csSTK/wavework/releases/tag/v0.8.0
[0.7.0]: https://github.com/csSTK/wavework/releases/tag/v0.7.0
[0.6.0]: https://github.com/csSTK/wavework/releases/tag/v0.6.0
[0.5.0]: https://github.com/csSTK/wavework/releases/tag/v0.5.0
[0.4.1]: https://github.com/csSTK/wavework/releases/tag/v0.4.1
[0.4.0]: https://github.com/csSTK/wavework/releases/tag/v0.4.0
[0.3.2]: https://github.com/csSTK/wavework/releases/tag/v0.3.2
[0.3.1]: https://github.com/csSTK/wavework/releases/tag/v0.3.1
[0.3.0]: https://github.com/csSTK/wavework/releases/tag/v0.3.0
[0.2.0]: https://github.com/csSTK/wavework/releases/tag/v0.2.0
[0.1.2]: https://github.com/csSTK/wavework/releases/tag/v0.1.2
[0.1.1]: https://github.com/csSTK/wavework/releases/tag/v0.1.1
[0.1.0]: https://github.com/csSTK/wavework/releases/tag/v0.1.0
