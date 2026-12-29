# Unattended runs and the run state

`/next-task`, `/next-task-beads` and `/next-task-batch` usually run in a session someone watches. They can also run where nobody does: a headless `claude -p`, a CI job, a sandbox pod. This page describes the unattended mode and the run state on disk that it relies on. Both also help attended runs: a restarted session continues where it stopped, and a stuck task no longer holds back the others.

## Starting an unattended run

Pass `--unattended`, or set `WAVEWORK_UNATTENDED=1` in the environment of the Claude Code process:

```bash
WAVEWORK_UNATTENDED=1 claude -p "/next-task proj-a1b2"
```

The orchestrator then:

- never asks: where a skill would ask, it takes the default the skill names, and where there is none it stops with `needs_decision`
- never ends its turn while the run is in progress: sub-agents run in the foreground, without ScheduleWakeup, Monitor or CronCreate (a headless session that ends its turn ends the run)
- watches CI after the push as usual (`--no-watch-ci` skips it); a red CI run ends the run `stopped` with the run's URL, without filing a bead

Questions never stop an unattended run (nor an attended one): a task whose criteria are unclear, contradict the rules or need a decision is parked as blocked with its question, and the other tasks go on.

## The result file

Every run ends with `.claude/scripts/run-state.mjs end`, which writes `<git common dir>/wavework-runs/<unit>.result.json` (`<unit>` is the epic ID, or the first bead ID of `/next-task-beads`; for a batch, each epic writes its own). Read it instead of parsing the session's text:

```json
{
  "unit": "proj-a1b2",
  "kind": "next-task",
  "result": "needs_decision",
  "reason": "proj-a1b2.4 asks which currency wins",
  "branch": "epic/proj-a1b2-price-levels",
  "worktree": "/work/proj-proj-a1b2",
  "pushed": "3f9c2e1…",
  "backup": "3f9c2e1…",
  "landed": ["proj-a1b2.1", "proj-a1b2.2", "proj-a1b2.3"],
  "committed": [],
  "blocked": [{ "bead": "proj-a1b2.4", "reason": "spec: criterion 2 contradicts CLAUDE.md", "wip": "refs/wavework/wip/proj-a1b2.4" }],
  "skipped": ["proj-a1b2.5"],
  "questions": [{ "bead": "proj-a1b2.4", "question": "EUR or the user's currency when both are set?" }],
  "ended": "2026-12-14T10:12:03.000Z"
}
```

`result` says what to do next:

| `result` | Meaning | Next |
|---|---|---|
| `ok` | pushed; no task of this run is left blocked or skipped | nothing, or run the same command again when `reason` names tasks left beyond `run.maxChildren` |
| `needs_decision` | a question only a person can answer is open (see `questions`), or a held run lock | answer it in the bead (`bd update <id> --append-notes`), rerun |
| `needs_env` | a missing tool, service, credential or network host stopped it | fix the environment, rerun |
| `already_done` | there was nothing left to implement | nothing |
| `stopped` | anything else: failed gate or guard, conflict, rejected push, blocked tasks without a question, red CI | read `reason`, fix, rerun |

`pushed` is set whenever something reached the base branch, so a `needs_decision` run may still have landed most of its tasks. A run that stops before its branch exists (a held lock, a diverged beads database) still writes a result, with only `unit`, `result` and `reason` filled in.

## The run state

`.claude/scripts/run-state.mjs` keeps each run in `<git common dir>/wavework-runs/<unit>.json`: the branch and worktree, the step, and per task its wave, model, file set, status (`planned`, `running`, `committed`, `blocked`, `skipped`, `landed`) and verification facts (focused tests, red-green result, review verdict and round). It is shared by every worktree and never committed. `node .claude/scripts/run-state.mjs show <unit>` prints it; `list` lists every run.

- **Restarted sessions.** A SessionStart hook (registered in `.claude/settings.json` for Claude Code) prints the unfinished runs. After a restart or a compaction it tells the session to continue its run from the recorded state instead of waiting for "continue".
- **The check before the push.** `run-state.mjs verify <unit>` is deterministic: the worktree is clean and on the run's branch, every committed task has its commit on the branch, focused tests that passed, a red-green result and a review PASS, and no blocked or skipped task's work is on the branch. `next-task-finish` pushes only when it passes.
- **Partial landing.** When some tasks are blocked and others committed, `run-state.mjs save-wip <unit> <bead> --clean` saves each blocked task's uncommitted files as a commit under `refs/wavework/wip/<bead>` (in the repository, not pushed) and resets them, so the finish lands only committed work and closes only those beads. The next run of the same command restores the saved work into its new worktree (`restore-wip`) before the task is handed off again.
- **Backup.** With `run.backupPush` (the default) the run branch is pushed to origin after each wave, so a lost machine or pod loses at most the wave in progress. To recover by hand: `git fetch origin <branch>`, then rerun the command: it starts from the base branch, and the plan closes every task whose commit already reached it; tasks only on the backup branch can be cherry-picked from it.

## Recovering a diverged beads database

Each clone has its own beads database; they meet only through `bd dolt push`/`pull`, which the skills call through `node .claude/scripts/beads-sync.mjs push|pull`. When two clones gave the same ID to different beads, the script gives this clone's bead a new ID and goes on, so running `beads-sync.mjs pull` is the first thing to try on a clone that diverged. It also merges beads that differ only in status and assignee, and stops (exit 3) when text, labels or links of this clone would be lost; a run then stops before it creates or closes any bead (`stopped`, "beads diverged"). Recover by hand, never from a run:

1. `bd export --all -o beads-before.jsonl` and copy `.beads/embeddeddolt` somewhere safe, then move it away.
2. `bd bootstrap -y`: clones the shared state again.
3. `bd export --all -o beads-after.jsonl` and diff the two exports by ID.
4. Beads only the old database had are usually findings two clones created under the same IDs: recreate them under new IDs with a note naming the old one. Re-apply this clone's own status and note changes; on beads nobody here touched, the shared state is newer, keep it.
5. `bd dolt push`.
