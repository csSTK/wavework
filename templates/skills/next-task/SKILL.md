---
name: next-task
description: Implement a whole beads epic end to end. Takes an epic ID, creates a branch, prepares dependencies, plans the work, works in its own git worktree, hands each child task to an implementer sub-agent (tests first, implementation, e2e, focused test runs), records out-of-scope findings as beads, then closes the beads, updates docs, pushes to {{baseBranch}} and removes the worktree and branch. Use when the user says "next-task <epic-id>" or asks to implement an epic.
---

# next-task

{{#if codex}}
**Codex:** a skill named here (such as `next-task-test`) is a file: read `{{skillsDir}}/<name>/SKILL.md` and follow it. An `implementer-<model>` sub-agent is the custom agent of that name in `{{agentsDir}}/`; start it by that name.

{{/if}}
Orchestrates one epic from branch to push. You coordinate; the implementer sub-agents write the code. **Model check first:** before any other step or tool call, check the session model. If it isn't {{orchestrationModelName}} (Model Policy in {{rulesFile}}), stop, say so and suggest `/model {{models.orchestration}}`. Don't create branches or claim beads first.

**Input:** an epic ID, optionally with the flags `--no-watch-ci` and `--unattended` ({{args}}). Remove the flags, then take the rest as the epic ID (`--watch-ci` is still accepted and changes nothing: CI is watched by default). If the ID is missing, or `bd show <id>` says it isn't an epic, stop and ask for one, whatever flags were passed. A whole-branch review always runs before the push (step 7). Never pick an epic yourself.

**By invoking this skill the user authorizes** for this epic: creating and deleting its branch and worktree, committing, pushing the branch to `{{baseBranch}}` (fast-forward only){{#if backupPush}}, pushing the run's own branch to origin as a backup and deleting it there after the push (with `--force-with-lease`, on that branch only){{/if}} and filing `finding` beads (under the standing findings epics, see `next-task-findings`). Nothing else: never force-push {{baseBranch}} or any other branch, never rewrite pushed history of {{baseBranch}}{{#if noAttribution}}, never add attribution lines (see {{rulesFile}}){{/if}}.

## Steps

Each step lives in its own skill under `{{skillsDir}}/`. Read that skill's `SKILL.md` and follow it. Stop and report to the user whenever a step says to stop. Don't skip ahead.

**Keep your context small.** A run lasts hours and every tool output stays in your context. Run checks as `next-task-test` says (output to a log file, read only the summary and the failing tail), never read whole logs, and keep only the verdicts of sub-agent reports in your notes. Long work that only needs a verdict back (the full gate and its flake triage in `next-task-finish`) runs in a sub-agent.

**Run lock:** `next-task-branch` locks the unit (the epic ID; for `{{cmd}}next-task-beads` the first bead ID) and gives you a token; keep it with `<WT>` in your notes. Release it exactly once when the run ends: `next-task-finish` does so after a successful push, and every stop in steps 1–7 (failed bead check or deps, failed plan, failed verification after the retry, no child committed, any stop in `next-task-finish`) runs `cd "$MAIN" && node .claude/scripts/run-lock.mjs release <unit-id> --token <token>` before reporting. Exception: a stop because the lock is held by another run releases nothing. Waiting for the user's answer is not an end; the lock stays.

**Run state:** `.claude/scripts/run-state.mjs` keeps the run on disk (in the git common dir, shared by every worktree), so it survives a restarted session, a compacted context and a removed worktree. Below, `RS` stands for `cd "$MAIN" && node .claude/scripts/run-state.mjs` (write the main checkout's path out: shell variables don't survive between commands) and `<unit>` for the lock's unit; the steps say when to call it. After a restart, or whenever you are unsure where the run stands, run `RS show <unit>` and continue from what it says, never from memory alone:
- a child `committed` stays committed (re-planning never downgrades it); a child `planned` is handed off as planned
- a child `running` whose implementer is gone (the session restarted) is handed off again with the "earlier attempt" line of `next-task-plan`: its uncommitted files in `<WT>` are that attempt
- a run that stopped (a failed gate, a conflict) keeps its state and worktree: the rerun's `RS start` prints `resumed`

Every end of the run, including a stop before the branch exists, calls `RS end <unit> --result <result> --reason "<one line>"` once, before the report (a pushed run: after the CI step), with the result that says what happens next:
- `ok`: pushed, and no child of this run left blocked or skipped (children beyond the run's limit of {{maxChildren}} may still be open: the reason says how many, and the same command runs them)
- `needs_decision`: a question only the user can answer is open (a parked child, an unclear bead, a held lock to take over)
- `needs_env`: a missing tool, service, credential or network host stopped it
- `already_done`: there was nothing left to implement
- `stopped`: anything else (failed gate or guard, conflict, rejected push, blocked children without a question)

**Questions don't stop the run.** A decision only the user can make (an implementer stopping on unclear or contradicting criteria, a `spec` must-fix, two rules that disagree) parks only that child: `bd update <child> --status blocked --append-notes "question: <the question>"` and `RS child <unit> <child> --status blocked --question "<the question>"`, then handle it like a BLOCKED child (step 6). Never ask in the middle of a run; the report lists every open question with its child, so the user answers them all at once.

**Unattended** (`--unattended`, or `WAVEWORK_UNATTENDED=1` in the environment: check `printenv WAVEWORK_UNATTENDED`): nobody reads or answers, so:
- Never ask. Where a skill says to ask, take the default it names (the option it lists first and calls default); where it names none, stop and end with `needs_decision`.
{{#if codex}}
- Never end your turn while the run is in progress: wait for every sub-agent and command in the foreground. A turn that ends early ends the run.
{{else}}
- Never end your turn while the run is in progress: start sub-agents in the foreground (never `run_in_background`), don't use ScheduleWakeup, Monitor or CronCreate, and wait for every sub-agent's result before your next step. A turn that ends early ends the run.
{{/if}}
- `RS end` writes `<git common dir>/wavework-runs/<unit>.result.json`: the run's answer for whoever started it (result, reason, pushed commit, landed, blocked and skipped beads, open questions).

{{#if dashboard}}
**Recording:** `Record:` lines call `node .claude/wavework/dashboard/record.mjs <event> --run <RUN> ...` from `<WT>` (record from `<WT>` while it exists; record the end of the run before the worktree is removed). `<RUN>` = the branch name with `/` replaced by `.` (e.g. `{{runIdExample}}`). Fire-and-forget: it always exits 0, never wait on or react to it. Fields: `.claude/wavework/dashboard/README.md`.

Record: every stop in steps 1–7 (failed bead check or deps, failed plan, failed verification after the retry, no child committed): `run-end --status blocked`.

{{/if}}
1. **Branch:** `next-task-branch` with prefix `epic`. Creates `{{epicBranch}}` from `origin/{{baseBranch}}` in its own worktree `<WT>`. Every later step, including yours, runs only in `<WT>` (`cd <WT> && ...`, absolute paths under it); never switch branches in the main checkout. Then `RS start <unit> --kind next-task --branch <branch> --worktree <WT> --base origin/{{baseBranch}}`: `resumed` prints what an earlier session of this run recorded; continue from it. If `next-task-branch` reports "pushed, not closed", skip to `next-task-finish` steps 8–9.
   {{#if dashboard}}
   Record: `run-start --kind next-task --units <epic-id> --branch <branch> --worktree <WT>` (under `next-task-batch` add `--parent <BATCH-RUN>`).
   {{/if}}
2. **Check beads:** `next-task-plan`, part 1. Validates the epic and its children.
   {{#if dashboard}}
   Record: `step-start --step plan`.
   {{/if}}
3. **Dependencies:** `next-task-deps`. Installs packages and applies safe updates as their own commit.
   {{#if dashboard}}
   Record: `step-start --step deps` before, `step-end --step deps` after.
   {{/if}}
4. **Plan implementation:** `next-task-plan`, part 2. Orders the children into waves, with the model and file set for each (at most {{maxChildren}} children per run), and records them with `RS child`.
   {{#if dashboard}}
   Record: `step-end --step plan`.
   {{/if}}
5. **Hand off to sub-agents:** for each wave, start one implementer per child. Use {{implementerAgentsOr}} according to the child's `model:` label. Children in the same wave run in parallel; waves run one after another. Give each agent the prompt template from `next-task-plan`, with the worktree path, and run `RS child <unit> <child> --status running` as you start it; `RS step <unit> wave-<n>` when a wave starts.{{#if dashboard}} Record: `step-start --step wave --wave <n>` per wave and `step-end --step wave --wave <n>` when it is done; `child-start --bead <child> --model <{{implementerModelPipe}}> --wave <n>` when starting a child.{{/if}} Each sub-agent then follows `next-task-implement`:
   1. write tests (`next-task-write-tests`)
   2. implement (`next-task-code`)
   3. e2e tests (`next-task-e2e`)
   4. run the focused checks of its area (`next-task-test`)
   5. report back as finished, with out-of-scope findings

   {{#if backupPush}}
   **Backup after each wave:** when every child of the wave is committed or blocked and the wave committed something, push the branch to origin as a backup: `git push --force-with-lease=refs/heads/<branch>:<last backup sha> origin HEAD:refs/heads/<branch>` (`<last backup sha>` from `RS show <unit>`; empty before the first backup, which means "must not exist yet"), then `RS backup <unit> --sha $(git rev-parse HEAD)`. A rejected or failed backup push is reported once and never stops the run; never push without the lease.

   {{/if}}
6. **After each sub-agent reports:** verify the result yourself before accepting it:
   - `cd <WT> && git branch --show-current` still shows the epic branch, and the changed files are in `<WT>`, not in the main checkout
   - re-run `next-task-test` for its area{{#if hasAffected}} (`next-task-test affected` with the child's changed files, for areas that have an **Affected** command){{/if}}, then `RS child <unit> <child> --tests pass|fail`
   - the report has a **Red before green** section (failing test name + assertion line, or an explicit allowed exception); if missing, treat it as a review must-fix and send it back to the implementer
   - **Files:** the child's files are its planned file set plus every file its report lists under `Files:` (an implementer may add a test or touch the code map); record them with `RS child <unit> <child> --files <path>,<path>`, so a later `save-wip` saves all of them
   - **Red-green check:** after re-running `next-task-test` and before the review, run `.claude/scripts/red-green-check.sh <WT> --files <the child's files, comma-separated>` (it runs the child's new/changed tests against the pre-change code in a throwaway worktree, and `--files` keeps the other children's half-written tests out; tests that need external services need them running). Exit 0 = ok, 1 = some test is `GREEN-ON-OLD`, 2 = tool/setup error (fix the cause and rerun; never treat as a pass). Pass its output to the reviewer and record it: `RS child <unit> <child> --red-green ok|exception|green-on-old`. Skip only for a stated exception (pure refactor/docs/config{{#if stack}}, or the `e2e:real` journey bead{{/if}}), where it prints "no tests changed" anyway. In a later review round, rerun it only if the fix changed a test file of the child; otherwise reuse the earlier output
   - check the diff against the acceptance criteria and the {{rulesFile}} rules (architecture, security{{#if uiSkill}}, and `{{uiSkill.name}}` for UI under {{uiPaths}}{{/if}})
   - **Review:** run `next-task-review`: one fresh read-only reviewer per applicable lens, in parallel, merged into one list; `RS child <unit> <child> --review PASS|FIX --round <n>` after each round. `impl` must-fix items go back to the same implementer ({{#if codex}}a follow-up message to it{{else}}SendMessage{{/if}}), then re-verify and review again; at most 3 review rounds per child. A `spec` must-fix item parks the child with its question (**Questions don't stop the run**, above): the bead needs fixing, not the code. Out-of-scope findings go to `next-task-findings`. If round 3 still has must-fix findings, handle the child like a BLOCKED report, with the open findings as its reason
   - after a review PASS, commit only that child's files: `git commit -m "<child title> (<child-id>)"`, then `RS child <unit> <child> --status committed`
   - **Findings:** run `next-task-findings` for the agent's reported findings and whatever your own review of the diff turned up outside the child's scope
   {{#if dashboard}}
   - Record: `child-end --bead <child> --result <committed|blocked> --redBeforeGreen <yes|exception>` after the commit, the BLOCKED handling or a review round 3 that still fails; `finding --bead <finding-id>` per filed finding
   {{/if}}

   If **verification** fails or is incomplete (not review findings, which follow the review loop above), send the agent the concrete findings once ({{#if codex}}a follow-up message to it{{else}}SendMessage{{/if}}). If it still isn't right, stop and report.

   **If the agent reports BLOCKED** (retry cap in `next-task-implement`, a stop on unclear criteria, or a parked question): `bd update <child> --status blocked --append-notes "<reason + failing output tail>"` and `RS child <unit> <child> --status blocked --reason "<one line>"` (with `--question` for a decision). Leave its changes uncommitted, and don't start any child that depends on it, directly or transitively: `RS child <unit> <dependent> --status skipped`. Continue the independent children. Don't start the next wave until every child in the current wave is committed or blocked.
7. **When all sub-agents are finished:**
   - **Nothing committed** (every child of this run blocked or skipped): don't run `next-task-finish`. Stop and report the blocked children, their reasons and questions, and the worktree path; release the lock and `RS end` (`needs_decision` when a question is open, else `stopped`).{{#if dashboard}} Record the stop with `run-end --status blocked`.{{/if}} Rerunning `{{cmd}}next-task <epic-id>` resumes in that worktree.
   - **Some children blocked or skipped, some committed:** land the committed ones; don't let a stuck child hold the others back. For each blocked child, `RS save-wip <unit> <child> --clean`: its uncommitted work goes to `refs/wavework/wip/<child>` in the repository and its files go back to `HEAD`. Then `git status --short` in `<WT>` must be empty (anything left belongs to no child: stop and report it). Run `next-task-finish` as a **partial landing**: it pushes only the committed children, closes only their beads and leaves the blocked and skipped children and the epic open. Rerunning `{{cmd}}next-task <epic-id>` starts a fresh worktree and restores each saved child's work there (`next-task-plan`).
   - **Everything committed:** `next-task-finish` (it includes the branch review). Rebase onto `origin/{{baseBranch}}`, branch review, final full test run, remaining findings, write the documentation, verify the run state, push to `{{baseBranch}}`, then close the beads, remove the worktree and branch and release the lock.
8. **Watch CI:** only after step 7 has pushed `{{baseBranch}}` successfully, and not with `--no-watch-ci`. Run the `watch-ci` skill for `{{baseBranch}}` (branch argument `{{baseBranch}}`) right away; don't ask.
   - A CI failure never reopens beads, reverts or re-merges anything. Report it; `watch-ci` then offers its bug bead (unattended: no bead). Don't fix or re-run anything here.
   - Then end the run: `RS end <unit>` with `stopped` and the failing CI run's URL as the reason when CI failed; otherwise `ok` when no child of this run is left blocked or skipped (name children beyond the run's limit in the reason, if any), else (a partial landing) `needs_decision` when a parked child has a question, else `stopped`, with a reason that names the open children.

## Report

At the end, after `RS end`, keep it short:
- the epic and each child with its commit hash
- the test results
- anything deferred, and the `finding` beads filed (ID, priority, title), plus the **notes not filed** (`next-task-findings`)
- blocked and skipped children with their reasons, and where a blocked child's work is saved (`refs/wavework/wip/<child>`)
- **open questions**, one per line with its child: answer them in the bead (`bd update <child> --append-notes` or `{{cmd}}text-to-task`), then rerun
- the push result
- the CI result from `watch-ci` (run conclusions and URLs), or "CI not watched (`--no-watch-ci`)"

If the run stopped early, say which step stopped it, why, and what state the branch and the worktree (path) are in.

End every report with this block, filled in from facts you checked (`git status`, `git log origin/{{baseBranch}}`, the sub-agents and background commands you started), not from memory:

```
Safe to exit: yes | no (<why>)
Pushed: <sha> to {{baseBranch}} | nothing
Still running: <sub-agents or background commands> | nothing
Kept: <worktree path, run lock, refs/wavework/wip/...> | nothing
```

`yes` only when nothing you started still runs and `RS end` has written the result.
