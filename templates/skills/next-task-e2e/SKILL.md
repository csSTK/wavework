---
name: next-task-e2e
description: Add or extend browser e2e tests for the user-visible flow of a beads task and run them. Used by implementer sub-agents in {{cmd}}next-task; also usable on its own.
---

# next-task-e2e

{{#if codex}}
**Codex:** a skill named here (such as `next-task-test`) is a file: read `{{skillsDir}}/<name>/SKILL.md` and follow it. An `implementer-<model>` sub-agent is the custom agent of that name in `{{agentsDir}}/`; start it by that name.

{{/if}}
**Applies when** the task changes something a user can see or do in the UI. Backend-only and tooling tasks report `e2e: n/a (<reason>)`.

{{#if hasE2e}}
**If the e2e setup doesn't exist yet** (the area's e2e command can't run because the framework isn't set up), report `e2e: n/a (no e2e setup)`. Never set up the framework as part of another task.

## Conventions

The project's e2e conventions (fixtures, API mocking helper, ports) are in {{rulesFile}}; follow them.

- **Tool:** the e2e framework the area already uses (see the commands below). Specs live next to the existing ones, one spec per feature flow: `<feature>.spec.ts`, e.g. `containers.spec.ts`.
- **Target:** the frontend with the backend API mocked at the network level, using the project's shared fixtures. An API call without a mock fails the test.
- **Scope:** test the user journey (open the page, act, see the result), including at least one error path. Leave edge cases to unit tests.
- **Selectors:** use roles, labels and text (`getByRole`, `getByLabel`). Use `data-testid` only when nothing semantic exists. Never use CSS or XPath structure.
- **No sleeps.** Rely on the framework's auto-waiting and web-first assertions (`await expect(...)`).

## Run

Commands per area (full run as listed; for a focused run, append the spec file):

{{e2eList}}

Report the spec files added or changed and the pass/fail counts.
{{else}}
No area configures an e2e command, so there is no e2e setup. Report `e2e: n/a (no e2e setup)`. Never set up a framework as part of another task.
{{/if}}
{{#if stack}}

## Real-stack journey test (beads labelled `e2e:real`)

A bead labelled `e2e:real` is its epic's real-stack journey test. It runs in the last wave, so the features it covers are already committed. Only this bead writes real-stack specs; every other bead follows the sections above.

- **What:** one spec (or a few) for the epic's main user journey plus one error path that the backend produces: log in as the stack's test user, act through the UI, and check the result the backend stored (reload or navigate, then read it in the UI).
- **No faking** of the project's own API. Services outside it are faked by the backend's test mode; never call a real external service, and never add fakes in the spec.
- **Where:** where `{{stack.e2e}}` picks specs up ({{rulesFile}} names the folder; otherwise next to the existing real-stack specs).
- **Run** it as `next-task-test` says under **Real stack**, with the spec file appended to the e2e command.
- **Red before green:** report `exception: real-stack (features committed in earlier waves)`. `red-green-check.sh` cannot run real-stack specs.
{{/if}}
