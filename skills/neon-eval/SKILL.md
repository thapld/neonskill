---
name: neon-eval
description: Opt-in harness, lifecycle hooks, reflective memory, tool-trajectory logging, golden A/B evaluation, and Autoresearch git-ratchet scalar optimization loops for AI agent products or measurable optimization tasks. Never install into regular app repos unless explicitly requested.
---

# Neon Eval (Opt-In Harness, Memory & Golden A/B Evals)

Set up and operate an opt-in continuous-improvement harness around `neonskill`. Regular repos use the zero-plugin `docs/LESSONS.md` bridge (`neon-review` → `neon-ship` → `neon-plan`) and `neon-plan`'s scalar-optimization routing to Autoresearch; full `team/` harness, hooks, and golden A/B evals remain opt-in here. Tier 4 uses **Gemini 4 Neon · HIGH**, with quota fallback to Claude `opus` → Codex (`sol`/`astra`/latest live), all at high. Tier 5 **Security/Adversarial Audit** prefers `claude:fable` · `high` (`< 90%` weekly) first, then `gemini-4-carbon` · `high` (`<= 1` run/PR, max `high`, never `xhigh`); Hard Escalation uses `opus` · `xhigh`, Neon · `xhigh`, or Codex · `xhigh`. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing. Read [references/harness-and-evals-guide.md](./references/harness-and-evals-guide.md) when configuring hooks, reflective memory, or scheduled A/B tuning in detail.

## 0. Built-In Antigravity Plugin vs. Per-Repo Opt-In Gate (Mandatory)

The **`neon-eval` Antigravity Plugin** (`plugins/neon-eval/hooks.json`, with `neon-eval-stop-guard` disabled by default) is strictly **opt-in**: pass **`--with-eval-plugin`** when installing into `~/.gemini/config/plugins/neon-eval/` (or `<project>/.agents/plugins/neon-eval/` with `--project`). On `--update`, `neon-eval` is updated only if `--with-eval-plugin` is passed or `neon-eval` is already recorded in `.neonskill.json` (pass `--without-eval-plugin` to remove it).

- **Zero overhead in regular repos**: all 3 plugin hooks inspect the active repo via `stdin` (`workspacePaths[0]` / `cwd`) and emit `{}` immediately without creating any files unless `<repo>/team/harness.json` explicitly sets `"neonEval": true`.
- **Automatic activation on opt-in**:
  - Adding `team/harness.json` with `"neonEval": true` + `team/lessons.md` activates `SessionStart` (`inject_lessons.py`, returning `<untrusted_project_lessons>` via `additionalContext`) and `PostToolUse` (`log_failures.py`, redacting secrets and capping `failures.jsonl` at ~2 MB).
  - Adding `"stopHook": true` and `"fastTestCmd": "<fast unit cmd>"` to `team/harness.json` **AND** trusting its SHA-256 via `neonskill --trust-harness <repo>` (or `python3 no_done_while_red.py --trust <repo>`) activates the `Stop` guard (`no_done_while_red.py`). If `team/harness.json` is missing, `"neonEval"` or `"stopHook"` is not `true`, `fastTestCmd` is empty, or the repo hash is untrusted/mismatched, `no_done_while_red.py` emits `{}` without running any command (including `NEON_TEST_CMD`).
- **Global toggle**: toggle the plugin anytime with `agy plugin disable neon-eval` / `agy plugin enable neon-eval` (stored in `config.json`, so your choice survives `neonskill` updates).
- **Opt in** when building an **AI agent product**, a repeatable multi-step workflow, or a repo with a **fast local unit suite (`< 15s`)** where you want:
  - `team/` reflective state (`lessons.md`, `harness.json`, `failures.jsonl`, `scoreboard.md`, `changelog.md`),
  - optional repo-local `.agents/hooks.json` (only if the team wants project-checked-in hooks without the global plugin),
  - `evals/golden/` A/B test cases + `evals/run_golden.py` + weekly tuning (`critic`, `scribe`, `grader`),
  - optional **Autoresearch** scalar optimization loop (`program.md`, `strategy.md`, `eval.py`, `ratchet.py`, `results.tsv`) when optimizing a fast deterministic `< 60s` scalar metric.
- **Skip / do NOT enable** `stopHook` by default on ordinary CRUD/UI repos, and **NEVER enable a blocking `Stop` hook (`no_done_while_red.py`) on slow Docker, database, or full E2E test suites** — keep `Stop` hooks strictly bound to fast unit/smoke checks (`< 15s`) with `"stopHook": false` otherwise.

## 1. Inspect & Ask Approval First

1. Inspect `.agents/`, `.gitignore`, `package.json` / `pyproject.toml` / `Makefile`, and time `<TEST_CMD>` (measure actual runtime before recommending `"stopHook": true`).
2. Present a concise summary of which opt-in components fit this repo (`team/`, `team/harness.json`, `evals/`, optional `autoresearch` templates `program.md` + `eval.py` + `ratchet.py` + `results.tsv`, optional local `.agents/agents/{critic,scribe,grader}.md`, and optional repo-local `.agents/hooks.json`) and **ask for explicit user approval** before writing `team/`, `evals/`, `program.md`/`eval.py`/`ratchet.py`, or `.agents/hooks.json` (note: keep `critic.md`/`scribe.md`/`grader.md` scoped to projects that opt in; global `@verifier` stays clean on non-eval repos).

## 2. Install Approved Templates

Copy only the approved templates from `templates/` into the project:
- **Team state** → `team/{lessons.md,harness.json,scoreboard.md,changelog.md}` (keep `"neonEval": true` in `team/harness.json`; add `team/failures.jsonl` to `.gitignore` if noisy). If you installed the global plugin with `--with-eval-plugin`, creating `team/harness.json` with `"neonEval": true` is enough to activate `SessionStart` + `PostToolUse` without copying `.agents/hooks.json` manually.
- **Repo-local hooks (optional, for teams committing hooks without the global plugin)** → `.agents/hooks.json` and `.agents/hooks/{inject_lessons.py,log_failures.py,no_done_while_red.py}` (Windows note: change `python3` in `hooks.json` to `python` or `py -3` if `python3` is unavailable, or override/disable via `config.json` / `agy plugin disable neon-eval`).
- **Subagents (optional)** → `.agents/agents/{critic.md,scribe.md,grader.md}`:
  - Keep `commandExecutionPolicy: sandbox` on `critic.md` and `grader.md`.
  - Keep tool names **verbatim** (`read_file`, `edit_file`, `write_file`, `run_command`) or omit `tools:` if the target harness uses different tool names; remember frontmatter `model:` only accepts `inherit|flash|pro`.
- **Golden evals** → `evals/golden/01-sample.md` (from `templates/evals/golden-template.md`) and `evals/run_golden.py`.
- **Autoresearch scalar optimization (optional, when explicitly opted in)** → `program.md`, `strategy.md`, `eval.py`, `ratchet.py`, and `results.tsv` from `templates/autoresearch/` (plus adding `results.tsv`, `strategy.md`, `run.log`, and `.eval.sha256` to `.gitignore`, and keeping `"stopHook": false` on `team/harness.json` so disposable experiment commits are not blocked by `Stop` hooks).

## 3. Configure `team/harness.json` (Only If `Stop` Hook Approved)

1. Set `team/harness.json` to include `"neonEval": true`, the repo's **fast** `<TEST_CMD>` (`< 15s`), and `"stopHook": true`, then explicitly record its SHA-256 in your user trust store:
   ```json
   {
     "neonEval": true,
     "fastTestCmd": "npm run test:unit",
     "stopHook": true
   }
   ```
   ```bash
   npx github:thapld/neonskill --trust-harness .
   # or: python3 ~/.gemini/config/plugins/neon-eval/hooks/no_done_while_red.py --trust .
   ```
   *(If using standalone repo-local `.agents/hooks.json` instead of the plugin, also set `"enabled": true` on `neon-eval-stop-guard`.)*
2. Keep all safety guards intact in `no_done_while_red.py`:
   - **Opt-in + Trust-on-first-use guard**: emit `{}` immediately if `team/harness.json` is missing, `"neonEval"` or `"stopHook"` is not `true`, `fastTestCmd` is empty, or the SHA-256 of `team/harness.json` is missing/mismatched in `~/.config/neonskill/trusted.json` (`NEON_EVAL_TRUST_FILE`).
   - **Clean-tree guard**: skip test execution when `git status --porcelain` shows no edits.
   - **Termination guard**: run only when `terminationReason == "NO_TOOL_CALL"` (never trap `USER_CANCELED`, `ERROR`, or `MAX_INVOCATIONS`).
   - **3-attempt exhaustion + process-group timeout**: store `exhausted: true` per `conversationId` in `~/.cache/neonskill/stop-guard/` after 3 blocks (no infinite 3-block loop) and kill the full process group cleanly on timeout (`45s`).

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
- **Use ONLY when** you have a fast (`15s–45s`, strict `< 60s` timeout) deterministic grader (`eval.py`) outputting the 3-line contract (`METRIC: <float>`, `GUARD: PASS|FAIL`, `FAIL_TRACE: <≤240 chars>`) with all verbose logs redirected to `run.log` (latency, bundle size, parser/scraper extraction accuracy, prompt format rubric).
- **Do NOT use** for normal product features, architecture, DB migrations, or subjective visual taste (`neon-plan` → `neon-slice` / `neon-teamwork` stays the default path).
- **Templates**: copy from `templates/autoresearch/` (`program.md`, `strategy.md`, `eval.py`, `ratchet.py`, `results.tsv`) after explicit user approval, keep `"stopHook": false`, and add `results.tsv`, `strategy.md`, `run.log`, and `.eval.sha256` to `.gitignore`.
- **Pre-Flight (Mandatory Before Round 1)**:
  1. **Isolated Experiment Branch (`autoresearch/<tag>`)**: ALWAYS run in a dedicated child branch/worktree (`git checkout -b autoresearch/<tag>`) — NEVER on `main` or shared branches (`ratchet.py` refuses resets on non-`autoresearch/` branches unless `--allow-branch` is passed, on dirty tracked trees, or when `HEAD~1` does not match the last kept/baseline commit in `results.tsv`, and saves a `refs/autoresearch/backup-*` ref before resetting).
  2. **Lock Grader + Portable `ratchet.py` & Measure 5-Seed Noise Floor (`σ`)**:
     - Lock both read-only and hash **both `eval.py` and `ratchet.py`** into `~/.cache/neonskill/locks/<repo-hash>.sha256` (outside the repo; `--init-lock` refuses overwrite once `results.tsv` has a baseline unless `--force-relock` is passed):
       `chmod 444 eval.py ratchet.py && python3 ratchet.py --init-lock --baseline --runs 5 --target <target> --direction <lower|higher>` (use `--runs 7` if noisy).
     - Lock hardware/env before Round 1; require kept wins to clear **`Δ > 1σ`**. Enforce explicit `EXPECTED_CHECKS` inside `eval.py` (running `target.py` in an isolated subprocess), and keep `5–10` unseen cases in `../heldout/` **outside** the repo tree (never inspect during the loop).
  3. **30-Second Deliberate-Fail Smoke Test**: make 1 deliberately broken edit to `<target>` → commit → run `python3 ratchet.py --target <target>` → confirm exit **`96` (`GUARD FAIL`)** and automatic **`git reset --hard HEAD~1`** before starting `/goal` or headless loop.
- **Per-Round Portable Ratchet, Trace-Driven Diagnosis & `near_miss`**:
  - Feed `FAIL_TRACE` (≤240 chars) + `near_miss` rows from `results.tsv` + `strategy.md` into each round (never bare scalars alone) → edit ONLY `<target>` → `git commit -am "exp: <short hypothesis>"` → run `python3 ratchet.py --target <target> --direction <lower|higher>` (executes `python3 -I eval.py` isolated mode to block `PYTHONPATH`/`sitecustomize` monkey-patching and verifies `eval.py`/`ratchet.py` are clean relative to `HEAD`).
  - **Hard Gates**: `99` (`TAMPERED` SHA-256 mismatch or uncommitted lock-file edit), `98` (`OUT OF SCOPE` empty or out-of-target diff), `97` (`TIMEOUT`), `96` (`GUARD FAIL`), `95` (`UNSAFE RESET` — refuses reset without touching working tree).
  - **Outcomes (logged to untracked `results.tsv` with `round/commit/metric/delta/sigma/status/description/trace`)**:
    - `keep`: `Δ > 1σ` (keeps commit; also honor **Karpathy Simplicity Rule** — equal metric with deleted lines = keep; bloated complexity/hacks for noisy gains = discard).
    - `near_miss`: `0.4σ <= Δ <= 1.0σ` (auto-reverts commit; logged with `trace` so later rounds can combine pairs of complementary `near_miss` edits).
    - `discard`: `Δ < 0.4σ` or regression (auto-reverts commit).
- **Outer Bilevel Meta-Loop (At 5 Consecutive Misses)**:
  - Pause constant tuning; read `results.tsv` + recent 5 diffs.
  - Extract the shared failed assumption into the **Tabu list** in untracked `strategy.md` (do not repeat).
  - Either test pairing two logged `near_miss` edits OR use `/fork` for **ONE structural paradigm leap**.
  - Update **ONLY** untracked `strategy.md` (keep tracked `program.md` 100% immutable mid-sprint).
- **4 Silent Cache Killers (`K1`–`K4`) & Loop Drivers**:
  - `K1` Eval > 5m (keep rounds `15–45s`, run full suite post-sprint); `K2` Mutating top of prefix (never edit `program.md` mid-sprint; put mutable strategy in `strategy.md`); `K3` Toggling `/effort` mid-session (lock at `high`; skip `xhigh` unless plateaued); `K4` Mid-loop `/compact` (rotate every `15–20` rounds via `<= 15`-line `HANDOFF.md` into a fresh session instead).
  - Drivers: interactive `/goal` OR headless single-turn `agy -p --model gemini-4-neon-high --mode auto --output-format json "..."`.
  - Hard stop on `ROUNDS` cap (default `15–50`), **8 consecutive misses**, or exit `99`/`98`/`95` tamper/scope/safety violation.
- **Post-Sprint Verification & Blind `@verifier` Audit**:
  - Run `python3 -I eval.py --cases ../heldout` on winner vs baseline (plus Playwright `390px`/`1440px` visual acceptance check if UI-facing).
  - Every `R5–15` checkpoint or sprint end, invoke **Blind `@verifier`** (`agents/verifier.md`): strip ALL builder prose/explanations and pass **ONLY** raw `git diff`, lock verification output, `run.log`, `../heldout/` result, and screenshots (if UI). Default verdict is **`REJECT`** unless SHA-256, diff scope, `GUARD: PASS`, `Δ > 1σ`, and `../heldout/` all pass.
