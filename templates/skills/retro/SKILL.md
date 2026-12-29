---
name: retro
description: Retrospective over recent {{cmd}}next-task* runs. A read-only analyst sub-agent collects what went wrong ({{#if dashboard}}the dashboard's run records, {{/if}}review must-fixes, review rounds, blocked children, red-green exceptions, flaky tests, findings by module, model labels that failed), then you turn patterns that repeat into concrete proposals ({{rulesFile}} rules, review lens checklists, model rules) and apply only the ones the user picks. Use when the user asks for a retro, asks what keeps going wrong in the pipeline, or types {{cmd}}retro.
---

# retro

{{#if codex}}
**Codex:** a skill named here (such as `next-task-test`) is a file: read `{{skillsDir}}/<name>/SKILL.md` and follow it. An `implementer-<model>` sub-agent is the custom agent of that name in `{{agentsDir}}/`; start it by that name.

{{/if}}
The pipeline produces the same evidence every run (review must-fixes, blocked children, red-green exceptions, flakes, findings) and nothing reads it afterwards. This skill reads it and turns what **repeats** into rules, so the next runs avoid it. This is planning work: per the Model Policy in {{rulesFile}} it belongs on the `{{models.planning}}` model. If the session isn't on `{{models.planning}}`, say so and suggest `/model {{models.planning}}` before continuing.

**Input** ({{args}}): `--since <YYYY-MM-DD>` or `--last <n>` (runs); default `--last 10`. Explicit run IDs or epic IDs limit it to those.

## 1. Collect (sub-agent)

`node .claude/scripts/beads-sync.mjs pull` first (stop on any failure). Then start one analyst with {{#if codex}}the default agent role and model `{{models.advisors}}`{{else}}`subagent_type: "general-purpose"` and `model: "{{models.advisors}}"`{{/if}}, so the raw records never enter your context:

```
You are the analyst of a pipeline retrospective in <repository root>. Read-only: no Edit/Write, no `bd` writes, no git changes, no test runs.
Window: <--since/--last/IDs from the input>.
{{#if dashboard}}
Runs: the run store is `$(git rev-parse --git-common-dir)/pipeline-runs/<run-id>/` (`run.json` summary, `events.jsonl` one JSON event per line; fields in .claude/wavework/dashboard/README.md). Pick the runs in the window by `run.json` `started`, newest first. Aggregate with a short `node -e` or `jq` script instead of reading the files whole.
From the events: per run kind, units, status; `review` events (verdict, mustFix, round, lenses); `child-end` (result, redBeforeGreen); `child-start` (model); `tests` with failed > 0; `finding` (bead); `agent` (model, cost) summed per role.
{{else}}
Runs: there are no run records; use the epics and beads closed or blocked in the window (`bd list --status closed`, `bd list --status blocked`, `bd show <id>`) and `git log --since <date> --oneline` on {{baseBranch}}.
{{/if}}
From the beads: `bd show` of every blocked child (its notes hold the reason and failing output), of every bead with more than one review round, and of every `finding` bead created in the window (`bd list --label finding --created-after <window start, YYYY-MM-DD>`): category epic, file, claim, source bead.
Report only this, in at most 600 words:
RUNS: <n runs, n done, n blocked; total cost if recorded>
REVIEW: <per lens: runs, FIX verdicts, must-fix count; children that needed 2 or 3 rounds, with bead IDs>
SPEC MUST-FIX: <bead ID: one line each, the bead itself was wrong>
BLOCKED: <bead ID, model label: root cause, one line each>
RED-GREEN: <children committed with an exception, bead IDs>
FLAKY / FAILED GATES: <test or area: count, bead IDs>
FINDINGS: <per category and per module or file prefix: count, the 3 most common claims>
MODELS: <per model label: children, blocked, extra review rounds>
```

## 2. Find patterns (you)

A **pattern** is something that happened at least twice in the window: the same kind of must-fix (e.g. missing authorization check, untested error path), the same root cause of a block, the same module collecting findings, a model label that blocks or needs extra rounds more than the others, spec must-fixes that point at the same gap in planning. A one-off is not a pattern; leave it out.

Check each pattern against what already exists before proposing anything: {{rulesFile}}, the `review.lenses` checklists and the model rules in `.claude/wavework.json`, and the open beads. A rule that exists but was broken is a review problem (sharpen the checklist), not a missing rule.

## 3. Propose

At most 6 proposals, the most frequent and costly first. Each one:

- **Pattern:** what repeated, how often, with the bead or run IDs as evidence
- **Change:** the exact text to add or replace, and where. Only in files the project owns:
  - `{{rulesFile}}`: working, architecture, security or testing rules (the implementers and reviewers read it)
  - `.claude/wavework.json`: a `review.lenses` checklist or trigger, or a `models.implementers.rules` text (takes effect after `npx wavework update`)
  - a bead: a `chore` for a code-level fix that removes the cause (filed as `next-task-findings` describes)
  - for gaps in planning (repeated spec must-fixes): a {{rulesFile}} rule that `text-to-task` reads, e.g. a required acceptance criterion
- **Expected effect:** which must-fixes, blocks or findings it should prevent

Never edit the files wavework manages (`{{skillsDir}}/`, `{{agentsDir}}/`, `.claude/scripts/`, `.claude/wavework/`): `update` would overwrite or flag them. When a pattern can only be fixed in a skill itself, say so and suggest reporting it to wavework.

Show the proposals, then ask with {{#if codex}}numbered options in chat{{else}}AskUserQuestion{{/if}} ({{#if codex}}several allowed{{else}}multiSelect{{/if}}) which to apply. Apply only those: edit the files, file the chores. Don't commit; say which files changed and that a `.claude/wavework.json` change needs `npx wavework update`.

## Report

Keep it short: the window and run count, the proposals applied and skipped, the files changed, the beads filed. If there were no patterns, say so in one line.
