---
name: next-task-test
description: Runs the checks of the area that changed (or, with "full", the full suite of every area the branch changed). Used by implementer sub-agents and the next-task orchestrator.
---

# next-task-test

{{#if codex}}
**Codex:** a skill named here (such as `next-task-test`) is a file: read `{{skillsDir}}/<name>/SKILL.md` and follow it. An `implementer-<model>` sub-agent is the custom agent of that name in `{{agentsDir}}/`; start it by that name.

{{/if}}
Work out the changed area with `git status --porcelain` plus `git diff --name-only origin/{{baseBranch}}...HEAD`, run inside the worktree you were given. An area counts as changed when a changed path starts with one of its path prefixes below. Run only what that area needs.

If the argument is `full`, run the **Full** command of every changed area (same diff, against `origin/{{baseBranch}}`):
- A changed path that belongs to no area and isn't skipped (below) can affect anything (root config, CI, shared scripts): then run the **Full** command of **every** area.
{{#if fullGateSkipPaths}}
- Paths matching {{fullGateSkipPaths}} (a trailing `/` is a folder, `*.<ext>` a file extension) never trigger an area on their own. If they are all that changed, there is nothing to run: report `full: skipped (only <paths> changed)`.
{{/if}}
- Name the areas you ran and why, and the ones you left out.
{{#if stack}}
- When a changed path starts with one of {{stack.paths}}, also run the **Real stack** suite (below) after the area commands, and report it as its own line `stack: <passed>/<failed>`. A real-stack test that fails while the e2e specs with the faked API for the same flow pass: add "real-stack only: the faked API may have drifted from the real one".
{{/if}}

{{#if hasAffected}}
If the argument is `affected` with a list of files: for each area of those files that has an **Affected** command, run that command with `WAVEWORK_CHANGED` set to the files, one per line (`WAVEWORK_CHANGED="$(printf '%s\n' <files>)" <command>`); an area without one runs its **Focused** command. The orchestrator uses it to re-verify a child and after a rebase.

{{/if}}
{{checksSection}}

{{#if hasLint}}
When an area lists a **Lint** command, also run its **Lint** command with the focused command.

{{/if}}
Run the **Full** command of an area instead of the focused one if its build or dependency manifests, shared configuration or shared test infrastructure changed. {{rulesFile}} may list more files whose change should force the **Full** command; follow it.

If a check needs a service that isn't running (a container runtime, a database), report that. Don't skip the tests. A run that passes while it skipped tests because a database or service is not configured did not test them: report it as not run (with the skip count), never as passed.

{{#if hasE2e}}
E2E commands run as part of their area. Run the focused e2e spec for the changed feature, and the whole e2e command if shared code or fixtures changed. See `next-task-e2e` for the conventions.

{{/if}}
## Running a command

Other agents run tests in parallel on the same machine, often in the same worktree. So:

- **Log to a file, read only the end.** `cd <worktree> && LOG="$(git rev-parse --absolute-git-dir)/wavework-test-$(date +%s).log"; <command> >"$LOG" 2>&1; echo "exit=$?"; tail -n 60 "$LOG"`. Read more of the log (with `grep` for the failing test names, never whole) only when the tail doesn't show the cause.
- **Full, e2e and the red-green check run one at a time per repository** (they share ports, containers and the database daemon): wrap them as `flock "$(git rev-parse --git-common-dir)/wavework-tests.lock" <command>` when `flock` exists (`command -v flock`); without it, run them unwrapped.
- **Wait in the foreground** {{#if codex}}with your shell tool's timeout set long enough for the command. Only a command that can run longer than the longest timeout goes to the background: `( <command>; echo "exit=$?" ) >"$LOG" 2>&1 & echo "pid=$!"`, then check `kill -0 <pid>` at most once a minute until it is gone and read the tail of the log. Never start it a second time, never loop on `pgrep`/`ps`.{{else}}with an explicit Bash `timeout` (up to 600000 ms). Only a command that can run longer than that goes to the background (`run_in_background`): then do nothing else with it until its completion notification arrives. Never poll it, never `sleep`, never loop on `pgrep`/`ps`.{{/if}}
- **Stop only what you started**, by the PID or the background task you got when you started it. Never `pkill`/`killall` or kill by name or pattern: that hits other agents' runs.

{{#if hasGuards}}
## Guards

Project checks that must hold right before a push, for example migration versions that clash with ones already on the base branch. Run them only where a skill says so (`next-task-finish` after every rebase, `{{cmd}}pr-review` after its rebase), never as part of a focused run.

Changed files: `git diff --name-only origin/{{baseBranch}}...HEAD` (in `{{cmd}}pr-review`: against the PR's base branch). Run every guard below whose paths a changed file starts with, from the worktree root, logged like any other command (below), with two environment variables set: `WAVEWORK_BASE=origin/{{baseBranch}}` (the PR's base in `{{cmd}}pr-review`) and `WAVEWORK_CHANGED` (the changed files, one per line):

{{guardsList}}

Exit 0 passes. Anything else fails: report the guard's name and the last ~40 lines of its output. Never rerun a failing guard to make it pass, and never edit a guard or its script to make it pass.

{{/if}}
{{#if stack}}
## Real stack

Real-stack e2e tests run against the started backend and database with no faked API; services outside the project's own backend are faked by its test mode ({{rulesFile}} describes the setup). Run them only where a skill says so (`full` above, the `e2e:real` bead in `next-task-e2e`, the whole suite of `{{cmd}}pr-review`), never for a focused run of another bead.

One {{#if codex}}shell command{{else}}Bash command{{/if}}, from the worktree root, under the same `flock` as full runs, with `WAVEWORK_RUN` set to the run id (the branch name with `/` replaced by `.`) so the stack can pick its own project name and ports:

1. `{{stack.up}}`. If it fails, report `stack up failed` with the tail and skip the suite.
2. `{{stack.e2e}}`: the whole suite; for one bead's spec append the spec file.
3. `{{stack.down}}`: **always**, also after a failed start or suite, e.g. `export WAVEWORK_RUN=<run>; <up> && <e2e>; s=$?; <down>; exit $s`.

The stack holds ports and containers, so never leave it running and never stop another run's stack.

{{/if}}
{{#if dashboard}}
Record: after each run, `node .claude/wavework/dashboard/record.mjs tests --scope <{{areaNamesPipe}}|e2e|full> --passed <n> --failed <n> --duration <seconds>` (no `--run` needed inside the worktree; append `2>/dev/null || true`, it must never fail a standalone run). A skipped full run records `--scope full --passed 0 --failed 0 --duration 0`.

{{/if}}
## Report

For each command: the command, pass or fail, and the test counts. On failure, give the failing test names and the first relevant error lines, not the whole log, and keep the last ~40 lines of the failing output so a BLOCKED report can quote it. Implementers count failed runs for the retry cap in `next-task-implement` and read the root-cause line for each retry from these error lines.
