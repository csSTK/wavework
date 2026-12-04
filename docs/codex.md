# Codex

wavework is built for Claude Code, and Claude Code stays its main target: a config without `target` renders exactly what it rendered before Codex support existed (`test/claude-output.test.mjs` freezes every file). With `"target": "codex"` in `.claude/wavework.json`, the same pipeline is written for the [OpenAI Codex CLI](https://learn.chatgpt.com/docs/customization/overview) instead.

**Status: experimental.** The Codex output is tested for what it says and where it goes, but wavework's own CI cannot run Codex. Please report what breaks in a real run.

## Setup

Start from [`examples/codex.wavework.json`](../examples/codex.wavework.json): copy it, set `baseBranch` and `checks`, and put your Codex model names in `models` (check them with `/model` in Codex; the example uses names from the Codex docs).

```bash
npm i -D wavework
npx wavework init --config codex.wavework.json
```

Commit `.agents/`, `.codex/agents/` and `.claude/` (the config, the lock and the scripts stay there for both targets).

## What goes where

| | Claude Code | Codex |
|---|---|---|
| Skills | `.claude/skills/<name>/SKILL.md` | `.agents/skills/<name>/SKILL.md` |
| Implementer agents | `.claude/agents/implementer-<model>.md` | `.codex/agents/implementer-<model>.toml` (`name`, `description`, `model`, `developer_instructions`) |
| Scripts, config, lock | `.claude/` | `.claude/` (same) |
| Project rules the skills read | `CLAUDE.md` | `AGENTS.md` |
| Starting a skill | `/next-task <epic>` | `$next-task <epic>` (or `/skills`) |
| Dashboard | yes | no |

## Differences in the skills

The skills are the same files with a few lines that differ per target, so the pipeline (waves, review lenses, red before green, findings) is the same:

- **Asking you:** Claude Code uses its multiple-choice question tool; on Codex the skill asks in chat with numbered options.
- **Sub-agents:** implementers are the custom agents in `.codex/agents/`, started by name; helper sub-agents (council, reproducer, triage checkers, retro analyst) use the default agent role with `models.advisors`. Parallel work says "start all, then wait for all". Codex limits open sub-agents with `agents.max_concurrent_threads_per_session` in its config; raise it if a wave has more children.
- **Skills calling skills:** each Codex skill starts with a note that a skill it names is a file in `.agents/skills/` to read and follow.
- **Long commands:** Codex has no completion notification for background commands, so CI watching (`gh run watch`, `gh pr checks --watch`) runs in the foreground, and a test run longer than the shell timeout is started in the background and checked at most once a minute.
- **Reviewers:** Codex cannot make one sub-agent read-only while others write, so the review lenses rely on their instruction not to edit.

## Your `AGENTS.md`

The skills refer to sections of the project rules file that Claude Code users keep in `CLAUDE.md`. Put them in `AGENTS.md`:

- a **Model Policy** naming the planning and orchestration models (the skills check the session model against it) and when to use which implementer model;
- the architecture and security rules the implementers and reviewers check against;
- commit rules (for example no AI attribution trailers).

## Not available on Codex (yet)

- **Dashboard.** It runs on Claude Code hooks and reads token usage from Claude Code transcripts. Codex has comparable hooks (`SessionStart`, `PreToolUse`, `SubagentStop`, `PostModelRequest` with `token_usage`), so a port is possible later.

## Switching

Change `target` and run `npx wavework update`: the files move to the other target's folders, the old ones are removed (unless you edited them, which `update` reports), and the lock follows.
