---
name: neon-eval
description: Opt-in harness, lifecycle hooks, reflective memory, tool-trajectory logging, and golden A/B evaluation setup for AI agent products or teams wanting automated regression checks and weekly prompt/harness tuning. Never install into regular app repos unless explicitly requested.
---

# Neon Eval (Opt-In Harness, Memory & Golden A/B Evals)

Set up and operate an opt-in continuous-improvement harness around `neonskill` (recommended model: **Gemini 4 Neon · HIGH**). Read [references/harness-and-evals-guide.md](./references/harness-and-evals-guide.md) when configuring hooks, reflective memory, or scheduled A/B tuning in detail.

## 0. Opt-In vs. Skip Gate (Mandatory)

- **Opt in** when building an **AI agent product**, a repeatable multi-step workflow, or a repo with a **fast local unit suite (`< 15s`)** where you want:
  - `.agents/hooks.json` (`SessionStart` lesson injection, `PostToolUse` failure logging, fast `Stop` verification guard),
  - `team/` reflective state (`lessons.md`, `failures.jsonl`, `scoreboard.md`, `changelog.md`),
  - `evals/golden/` A/B test cases + `evals/run_golden.py` + weekly tuning (`critic`, `scribe`, `grader`).
- **Skip / do NOT enable** by default on ordinary CRUD/UI repos, and **NEVER enable a blocking `Stop` hook (`no_done_while_red.py`) on slow Docker, database, or full E2E test suites** — keep `Stop` hooks strictly bound to fast unit/smoke checks (`< 15s`) or omit the `Stop` entry in `.agents/hooks.json`.

## 1. Inspect & Ask Approval First

1. Inspect `.agents/`, `.gitignore`, `package.json` / `pyproject.toml` / `Makefile`, and time `<TEST_CMD>` (measure actual runtime before recommending a `Stop` hook).
2. Present a concise summary of which opt-in components fit this repo (`hooks/`, `team/`, `evals/`, optional local `.agents/agents/{critic,scribe,grader}.md`) and **ask for explicit user approval** before writing `.agents/hooks.json`, `team/`, or `evals/` (note: keep `critic.md`/`scribe.md`/`grader.md` scoped to projects that opt in; global `@verifier` stays clean on non-eval repos).

## 2. Install Approved Templates

Copy only the approved templates from `templates/` into the project:
- **Hooks** → `.agents/hooks.json` and `.agents/hooks/{inject_lessons.py,log_failures.py,no_done_while_red.py}` (Windows note: change `python3` in `hooks.json` to `python` or `py -3` if `python3` is unavailable).
- **Subagents (optional)** → `.agents/agents/{critic.md,scribe.md,grader.md}`:
  - Keep `commandExecutionPolicy: sandbox` on `critic.md` and `grader.md`.
  - Keep tool names **verbatim** (`read_file`, `edit_file`, `write_file`, `run_command`) or omit `tools:` if the target harness uses different tool names; remember frontmatter `model:` only accepts `inherit|flash|pro`.
- **Team state** → `team/{lessons.md,scoreboard.md,changelog.md}` (add `team/failures.jsonl` to `.gitignore` if noisy).
- **Golden evals** → `evals/golden/01-sample.md` (from `templates/evals/golden-template.md`) and `evals/run_golden.py`.

## 3. Customize `no_done_while_red.py` (Only If `Stop` Hook Approved)

1. Set `TEST_CMD` in `.agents/hooks/no_done_while_red.py` to the repo's **fast** `<TEST_CMD>` (e.g. `pytest -q tests/unit` or `npm run test:unit`).
2. Keep all three safety guards intact:
   - **Clean-tree guard**: skip test execution when `git status --porcelain` shows no edits.
   - **Termination guard**: run only when `terminationReason == "NO_TOOL_CALL"` (never trap `USER_CANCELED`, `ERROR`, or `MAX_INVOCATIONS`).
   - **3-attempt cap**: stop blocking after 3 consecutive failed `Stop` checks per `conversationId` so the agent can surface blockers instead of looping forever.

## 4. Configure Reflective Memory & Tool Trajectory Rules

When building or tuning an AI agent product, enforce these rules in `AGENTS.md` / agent prompts:
- **Split memory types**: separate durable **User/Repo facts** (`AGENTS.md`, `DECISIONS.md`) from scoped **Job procedures** (`team/lessons.md` tagged by task/scope).
- **Scoped recall before model context**: filter retrieved memories/lessons by task scope, workspace, and caller permissions at the tool boundary **before** injecting into context — *"similar does not mean allowed."*
- **Tool trajectory logging**: record trajectory path length (step count + repeated-tool retries), outcome (`pass`/`fail`), root cause, and cost/tokens; review `team/failures.jsonl` + `LESSON:` lines via `scribe` to promote only repeatable patterns into `team/lessons.md`.
- **Crash-safe state checkpoints**: persist workflow checkpoints idempotently after each completed stage so interrupted evals or long agent runs resume without duplicating side effects.

## 5. Weekly A/B Tuning Loop (4 Anti-Reward-Hacking Rules)

Run `grader` / `critic` / `scribe` (via `/run-workflow` or weekly `/automation` with `model: "pro"`, after running one manual test execution to approve tool permissions):
1. **`Never-Touch` eval integrity**: `evals/` and `team/scoreboard.md` are **strictly read-only** during any tuning proposal (`critic` / prompt editor cannot modify tests or baselines to pass).
2. **Max 1 change per proposal**: isolate one prompt, rule, or harness tweak per A/B trial (`A = baseline`, `B = 1 change`).
3. **Revert entry required**: every accepted or tested change logs a corresponding entry + revert note in `team/changelog.md`.
4. **Human approval gate**: keep a proposed change **only** if golden score improves **and** cost/task increases by `<= +10%`, and only after explicit human approval before merge.
