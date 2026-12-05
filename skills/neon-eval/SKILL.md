---
name: neon-eval
description: Opt-in harness, lifecycle hooks, reflective memory, tool-trajectory logging, golden A/B evaluation, and Autoresearch git-ratchet scalar optimization loops for AI agent products or measurable optimization tasks. Never install into regular app repos unless explicitly requested.
---

# Neon Eval (Opt-In Harness, Memory & Golden A/B Evals)

Set up and operate an opt-in continuous-improvement harness around `neonskill` (recommended model: **Gemini 4 Neon · HIGH**). Read [references/harness-and-evals-guide.md](./references/harness-and-evals-guide.md) when configuring hooks, reflective memory, or scheduled A/B tuning in detail.

## 0. Built-In Antigravity Plugin vs. Per-Repo Opt-In Gate (Mandatory)

Installing `neonskill` now ships the **`neon-eval` Antigravity Plugin** automatically at `~/.gemini/config/plugins/neon-eval/hooks.json` (and `<project>/.agents/plugins/neon-eval/hooks.json` with `--project`, unless `--no-plugins` is passed).

- **Zero overhead in regular repos**: all 3 plugin hooks inspect the active repo via `stdin` (`workspacePaths[0]` / `cwd`) and emit `{}` immediately without creating any files when `team/` does not exist.
- **Automatic activation on opt-in**:
  - Adding `team/` + `team/lessons.md` activates `SessionStart` (`inject_lessons.py`) and `PostToolUse` (`log_failures.py`).
  - Adding `team/harness.json` with `{"fastTestCmd": "<fast unit cmd>", "stopHook": true}` activates the `Stop` guard (`no_done_while_red.py`). If `team/harness.json` is missing, `stopHook` is `false`/missing, or `fastTestCmd` is empty (and `NEON_TEST_CMD` is unset), `no_done_while_red.py` emits `{}` without running any command.
- **Global toggle**: toggle the plugin anytime with `agy plugin disable neon-eval` / `agy plugin enable neon-eval` (stored in `config.json`, so your choice survives `neonskill` updates).
- **Opt in** when building an **AI agent product**, a repeatable multi-step workflow, or a repo with a **fast local unit suite (`< 15s`)** where you want:
  - `team/` reflective state (`lessons.md`, `harness.json`, `failures.jsonl`, `scoreboard.md`, `changelog.md`),
  - optional repo-local `.agents/hooks.json` (only if the team wants project-checked-in hooks without the global plugin),
  - `evals/golden/` A/B test cases + `evals/run_golden.py` + weekly tuning (`critic`, `scribe`, `grader`),
  - optional **Autoresearch** scalar optimization loop (`program.md`, `eval.py`, `results.tsv`) when optimizing a fast deterministic `< 60s` scalar metric.
- **Skip / do NOT enable** `stopHook` by default on ordinary CRUD/UI repos, and **NEVER enable a blocking `Stop` hook (`no_done_while_red.py`) on slow Docker, database, or full E2E test suites** — keep `Stop` hooks strictly bound to fast unit/smoke checks (`< 15s`) with `"stopHook": false` otherwise.

## 1. Inspect & Ask Approval First

1. Inspect `.agents/`, `.gitignore`, `package.json` / `pyproject.toml` / `Makefile`, and time `<TEST_CMD>` (measure actual runtime before recommending `"stopHook": true`).
2. Present a concise summary of which opt-in components fit this repo (`team/`, `team/harness.json`, `evals/`, optional `autoresearch` templates `program.md` + `eval.py` + `results.tsv`, optional local `.agents/agents/{critic,scribe,grader}.md`, and optional repo-local `.agents/hooks.json`) and **ask for explicit user approval** before writing `team/`, `evals/`, `program.md`/`eval.py`, or `.agents/hooks.json` (note: keep `critic.md`/`scribe.md`/`grader.md` scoped to projects that opt in; global `@verifier` stays clean on non-eval repos).

## 2. Install Approved Templates

Copy only the approved templates from `templates/` into the project:
- **Team state** → `team/{lessons.md,harness.json,scoreboard.md,changelog.md}` (add `team/failures.jsonl` to `.gitignore` if noisy). Since the global `neon-eval` Antigravity plugin is already installed by `neonskill`, creating `team/` is enough to activate `SessionStart` + `PostToolUse` without copying `.agents/hooks.json` manually.
- **Repo-local hooks (optional, for teams committing hooks without the global plugin)** → `.agents/hooks.json` and `.agents/hooks/{inject_lessons.py,log_failures.py,no_done_while_red.py}` (Windows note: change `python3` in `hooks.json` to `python` or `py -3` if `python3` is unavailable, or override/disable via `config.json` / `agy plugin disable neon-eval`).
- **Subagents (optional)** → `.agents/agents/{critic.md,scribe.md,grader.md}`:
  - Keep `commandExecutionPolicy: sandbox` on `critic.md` and `grader.md`.
  - Keep tool names **verbatim** (`read_file`, `edit_file`, `write_file`, `run_command`) or omit `tools:` if the target harness uses different tool names; remember frontmatter `model:` only accepts `inherit|flash|pro`.
- **Golden evals** → `evals/golden/01-sample.md` (from `templates/evals/golden-template.md`) and `evals/run_golden.py`.
- **Autoresearch scalar optimization (optional, when explicitly opted in)** → `program.md`, `eval.py`, and `results.tsv` from `templates/autoresearch/` (plus adding `results.tsv`, `run.log`, and `.eval.sha256` to `.gitignore`, and keeping `"stopHook": false` on `team/harness.json` so disposable experiment commits are not blocked by `Stop` hooks).

## 3. Configure `team/harness.json` (Only If `Stop` Hook Approved)

1. Set `team/harness.json` to the repo's **fast** `<TEST_CMD>` (`< 15s`) and `"stopHook": true`:
   ```json
   {
     "fastTestCmd": "npm run test:unit",
     "stopHook": true
   }
   ```
   *(If using standalone repo-local `.agents/hooks.json` instead of the plugin, also set `"enabled": true` on `neon-eval-stop-guard`, or set `NEON_TEST_CMD` / `DEFAULT_TEST_CMD`.)*
2. Keep all safety guards intact in `no_done_while_red.py`:
   - **Opt-in guard**: emit `{}` immediately if `team/harness.json` is missing, `stopHook` is not `true`, or `fastTestCmd` is empty (unless `NEON_TEST_CMD` / `DEFAULT_TEST_CMD` is set).
   - **Clean-tree guard**: skip test execution when `git status --porcelain` shows no edits.
   - **Termination guard**: run only when `terminationReason == "NO_TOOL_CALL"` (never trap `USER_CANCELED`, `ERROR`, or `MAX_INVOCATIONS`).
   - **3-attempt cap + 45s timeout**: stop blocking after 3 consecutive failed `Stop` checks per `conversationId` so the agent can surface blockers instead of looping forever.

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

## 6. Opt-In Web/Mobile UI Verification Harnesses (`verify-<app>`)

For web or mobile (Android/iOS) apps opting into a structured UI verification harness without coupling `neonskill` to a single runner:
- **Per-project `verify-<app>` skill**: store app-specific dev-server boot, seed commands, test-fixture login (env/fixtures only, never plaintext secrets), and critical-path checklists in `.agents/skills/verify-<app>/SKILL.md`.
- **Deterministic UI E2E + `--strict-cache` replay**: use interactive tools (`e2e mcp`, Playwright, `chrome-devtools`, `orca-cli`) to discover/verify flows, then promote them into committed deterministic tests or `--strict-cache` replays (**zero LLM calls in CI**), emitting a structured `UI / E2E Trace` (`trace.md`) on failure while keeping `"stopHook": false` for slow E2E suites.

## 7. Opt-In Autoresearch Git Ratchet Loop (Scalar Optimization Mode)

Strictly **opt-in** for measurable scalar optimization tasks only (never pollute regular app repos, and never replace normal feature development):
- **Use ONLY when** you have a fast (`10s–45s`, strict `< 60s` timeout) deterministic grader (`eval.py`) outputting `metric: <float>` (latency, bundle size, parser/scraper extraction accuracy, prompt format rubric).
- **Do NOT use** for normal product features, architecture, DB migrations, or subjective visual taste (`neon-plan` → `neon-slice` / `neon-teamwork` stays the default path).
- **Templates**: copy from `templates/autoresearch/` (`program.md`, `eval.py`, `results.tsv`) after explicit user approval, keep `"stopHook": false`, and enforce all **5 Core Rules**:
  1. **Isolated Experiment Branch (`autoresearch/<tag>`)**: ALWAYS run in a dedicated child branch/worktree (`git checkout -b autoresearch/<tag>`) — NEVER on `main` or shared branches so `git reset --hard HEAD~1` only ever touches disposable experiment commits.
  2. **Anti-Cheat Grader Lock & Hidden Held-out**:
     - Lock grader read-only + checksum before Round 1: `chmod 444 eval.py && shasum -a 256 eval.py > .eval.sha256`.
     - Before keeping any win, verify `shasum -a 256 -c .eval.sha256` passes and `git diff --name-only HEAD~1` touches ONLY mutable `target.*` files (if unauthorized files changed or grader was unlocked/edited, `git reset --hard HEAD~1` and stop).
     - Keep `5–10` unseen validation cases in `../heldout/` **outside** the repo tree (never inspect during the loop; run only on the final winner to detect overfitting).
  3. **Git Ratchet + Untracked Ledger (`results.tsv`)**:
     - One falsifiable hypothesis per round → edit ONLY `target.*` → `git commit -am "exp: <short hypothesis>"` → run eval redirected to log (`> run.log 2>&1`, strict timeout `< 60s`) → `grep "^metric:\|^secondary:" run.log` (never flood context with full logs).
     - Keep commit if `metric` improves strictly beyond the noise floor; otherwise `git reset --hard HEAD~1`.
     - Log every run (`commit`, `metric`, `sec`, `status` = `keep|discard|crash`, `description`) in **untracked** tab-separated `results.tsv` (keep `results.tsv`, `run.log`, `.eval.sha256` untracked via `.gitignore` so resets preserve failure memory and prevent repeating dead ends).
  4. **Karpathy Simplicity Rule**: equal `metric` with deleted lines = keep (cleanup win); bloated complexity/hacks for trivial/noisy gains = discard.
  5. **5-Minute Cache TTL & Session Rotation**:
     - Keep `program.md` + `eval.py` prefix and thinking effort fixed during a run (`HIGH`; skip `xhigh` unless plateaued).
     - **Do NOT run `/compact` mid-loop** (compaction wipes the 95% prefix cache). Rotate instead every **15–20 rounds** with a 15-line `HANDOFF.md` (best commit, dead ends, next ideas) and open a fresh session.
     - Hard stop on `ROUNDS` cap (default `15–50`), **8 consecutive discards**, or unlocked/modified grader.
