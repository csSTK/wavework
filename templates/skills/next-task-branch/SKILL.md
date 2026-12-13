---
name: next-task-branch
description: Step 1 of {{cmd}}next-task, {{cmd}}next-task-beads and {{cmd}}next-task-batch. Creates the working branch in its own git worktree from the latest origin/{{baseBranch}}, so parallel sessions and sub-agents never share a checkout. Normally invoked by those skills, not directly.
---

# next-task-branch

{{#if codex}}
**Codex:** a skill named here (such as `next-task-test`) is a file: read `{{skillsDir}}/<name>/SKILL.md` and follow it. An `implementer-<model>` sub-agent is the custom agent of that name in `{{agentsDir}}/`; start it by that name.

{{/if}}
**Input:** a unit ID (the epic ID, or for `{{cmd}}next-task-beads` the first bead ID), a branch prefix (`epic` or `task`) and a title for the slug.

A branch belongs to a checkout, not to an agent. Every run therefore gets its **own worktree**; the main checkout is never switched, so other sessions working there are not disturbed and nothing lands on the wrong branch.

1. **Find the main repo:** `MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`. The worktree path is `WT={{worktreeExpr}}`, e.g. `{{worktreeExample}}`.
2. **Lock the unit:** `cd "$MAIN" && node .claude/scripts/run-lock.mjs acquire <unit-id> --worktree "$WT"`. It prints `token=<token>`: keep the token with the worktree path for the whole run; the calling skill releases the lock with it when the run ends. Exit 3 means another run holds the unit and prints since when, on which host and in which worktree: **stop** (`RS end <unit-id> --result needs_decision --reason "lock held since <since>" --result-only`, `RS` as in `next-task`, **Run state**: `--result-only` leaves the holder's run state alone). Never run two sessions on one unit. If the user says that run is gone (crashed, closed), ask once with {{#if codex}}numbered options in chat{{else}}AskUserQuestion{{/if}}, "Don't take over" first and default, "Take over" second; only on "Take over" rerun the command with `--force`. If node can't find the script, the main checkout is on a commit from before wavework 0.8.0: stop and say so (run `npx wavework update` and commit `.claude/`).
3. **Fetch {{baseBranch}} and the beads:** `git -C "$MAIN" fetch origin {{baseBranch}}`. Never base the branch on the current branch, `HEAD` or the local `{{baseBranch}}`. Then `cd "$MAIN" && timeout 300 bd dolt pull`, so the run plans against the beads every other clone has pushed (each clone keeps its own database; they only meet through `bd dolt push`/`pull`). A timeout: retry once. If the pull fails or reports a conflict, stop (`RS end <unit-id> --result stopped --reason "beads diverged"`) and report it with these recovery steps for the user, never run them yourself: don't create or close beads on a database that has diverged.
   - Recovery (the user's call): `bd export --all -o <backup>.jsonl` and copy `.beads/embeddeddolt` somewhere safe, move it away, `bd bootstrap -y` (clones the shared state again), export again and diff the two by ID. Beads only this clone had are usually findings both clones created under the same IDs: recreate them under new IDs with a note naming the old one. Re-apply this clone's own status and note changes; on beads nobody here touched, the shared state is newer: keep it. Then `bd dolt push`.
4. **Create branch and worktree in one step:** `git -C "$MAIN" worktree add -b {{branchExpr}} "$WT" origin/{{baseBranch}}`. The slug is 2–5 lowercase words from the title joined by hyphens, e.g. `{{epicBranchExample}}`.
   - **Resume:** if `WT` already exists (`git worktree list`) and has a `{{branchGlob}}` branch checked out, reuse it instead of failing: skip steps 3–4 (but still lock in step 2), don't touch its commits or uncommitted changes, and report "resumed" with `git status --short` and `git log --oneline origin/{{baseBranch}}..HEAD`. A blocked bead's work is still there.
   - **Pushed, not closed:** on a resume, `git -C "$MAIN" fetch origin {{baseBranch}}`. If the last commit in `<WT>` is the run's `Document ... (<unit-id>...)` commit and `git -C <WT> merge-base --is-ancestor HEAD origin/{{baseBranch}}` succeeds, an earlier run pushed but stopped before closing its beads: report "pushed, not closed". The caller then runs `RS pushed <unit> --sha <that commit>` and goes straight to `next-task-finish` step 8.
   - If the path or branch exists in any other way (other branch in the path, branch without worktree), ask the user whether to resume or start fresh. Starting fresh deletes the old worktree and branch, so confirm first, and never remove a worktree with uncommitted changes. Unattended: don't ask; stop with `needs_decision`.
   - Uncommitted changes in the main checkout are not your concern: they stay there and are not carried over.
5. **From now on, work only in `$WT`.** Start every {{#if codex}}shell command{{else}}Bash command{{/if}} with `cd <WT> &&` and use absolute paths under `<WT>` for Read/Edit/Write. Never run `git switch`/`checkout` anywhere.
6. Report the lock token, the branch name, the worktree path and the `origin/{{baseBranch}}` commit it starts from (`git -C "$MAIN" rev-parse --short origin/{{baseBranch}}`).
