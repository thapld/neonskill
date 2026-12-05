---
name: neon-teamwork
description: Orchestrate parallel SPEC.md execution across 4 engines—Antigravity /teamwork (multi-milestone), native Antigravity swarm (shared board + @verifier), Orca orchestration (worker-start + worktree DAG), or T3 Code delegate_task worktrees—with dynamic capability/cost checks, cross-model review, dependency-ordered merges, and single-writer HANDOFF.md tracking.
---

# Neon Teamwork (Parallel & Multi-Milestone Orchestrator)

Coordinate parallel or large-scale `SPEC.md` execution (recommended coordinator: **Gemini 4 Neon · HIGH**, or allowlisted fallback **Claude Opus** / **Codex** / **Carbon · HIGH** / **Hydrogen · HIGH** via `available ∩ allowed` in Step 5).

## 1. Engine Selection, Pre-flight & Cost Guard
1. Read `AGENTS.md` (and `NEON.md` if present), `DECISIONS.md`, and resolve `<SPEC_PATH>` (use the path passed by the user, else locate the active/most recent `docs/specs/*/SPEC.md` or `.scratch/specs/*/SPEC.md`, falling back to legacy root `SPEC.md`; if multiple active specs exist and the target is ambiguous, ask which one before proceeding).
   - If no spec exists yet, run `neon-plan` first and stop for user OK.
2. Pick the right execution engine for your runtime and `<SPEC_PATH>` shape:
   - **Long multi-milestone project in Antigravity (hours–days)**: Do **not** force into manual `delegate_task` waves. Output a ready-to-paste `/teamwork` command so the user invokes Antigravity's sentinel + orchestrator + critic/challenger/auditor gates:
     `/teamwork <goal> — follow <SPEC_PATH> and AGENTS.md`
   - **Wide parallel work via Antigravity native `swarm`**: Only when the user asks for `/swarm` or swarm mode (or when running natively in Antigravity — never silently fall back from `delegate_task` in T3 Code), follow `native_swarm` rules:
     - Keep workers on unset/`inherit` (or an explicit allowlisted worker model from Step 5) so `Hydrogen`-only accounts do not break. Because `.agents/agents/<name>.md` frontmatter `model:` only accepts `inherit|flash|pro`, pin `@verifier` to the highest-priority **different** model in `available ∩ allowed` (`Opus` / `Codex` / `Carbon` / `Neon`) through the coordinator prompt or Members tab, falling back to `Hydrogen · HIGH` (`inherit` fresh context) only if no other allowed model exists.
     - Give editing authors `workspace: "share"` and require them to commit before posting `[done]`; run the bundled read-only `@verifier` (`agents/verifier.md`) on `workspace: "inherit"` in a fresh context (ideally on a different model) to audit test files first and verify every `file:line` + `<TEST_CMD>` before posting `PASS`.
     - Require short, structured worker reports (`file:line`, pasted command proof, blockers) since worker output tokens dominate swarm cost.
     - Coordinator never writes code; remember board tools arrive one turn after the first `swarm add`; **always land/merge a worker's commit BEFORE calling `kill`** (`kill` permanently deletes its workspace).
   - **Orca parallel worktrees & agents (`orca-cli` + `orchestration`)**: When running inside Orca (or the user asks to spawn Orca workers/worktrees), use **Section 2B (Orca Orchestration Mode)** below.
   - **Isolated parallel worktrees in T3 Code (separate branches/ports/DBs or cross-provider Claude/Codex)**: Use **Section 2A (T3 Code Worktree Mode)** below.
3. Check slice boundaries in `<SPEC_PATH>`:
   - Parallel slices **must** touch disjoint files (and use distinct ports/DBs when running services).
   - Serialize overlapping or schema/API-dependent slices into sequential waves.
4. **Phase 0 (Read-only Discovery, optional for large/unfamiliar repos)**:
   - Use a cheap **Scout** (`Hydrogen · low` or `flash`) subagent/worker (or read-only audit `/swarm`) for broad search & file reads that returns only `path:line` + brief excerpts in a **ranked summary** before granting write ownership or spawning write workers.
5. **Capability Check, Allowlisted Model Routing (`available ∩ allowed`) & Cost Guard**:
   - **Inspect live capabilities first**: call `orchestrator_capabilities` once in T3 Code, run `ORCA agent installed --json` in Orca (`--environment local` when local), or check visible runtime options in Antigravity / Claude Code.
   - **Allowlist-First Intersection (`available ∩ allowed`, fail-closed)**:
     - If `AGENTS.md` defines `Allowed Models` / `Model Routing`, use **only** that explicit allowlist in its priority order (never auto-enable unlisted providers/models).
     - Otherwise apply the **Default Role Allowlist**:
       - *Planner / Coordinator / Reviewer / `@verifier` (`high-reasoning` seat)*: ONLY `Gemini 4 Neon · HIGH`, `Claude Opus` / `Codex` *(preferred cross-model fallbacks when `Neon` is absent and `claude`/`claudeAgent` or `codex` is allowed — high reasoning)*, `Gemini 4 Carbon · HIGH`, or `Gemini 4 Hydrogen · HIGH` *(last-resort reasoning fallback on `Hydrogen`-only Gemini accounts)*. **Never** downgrade planning, review, or verification to `flash_lite`, `flash`, `low`-tier, or unapproved models.
       - *Executors / Workers / Slice / Fix / Ship / Merge*: ONLY `Gemini 4 Hydrogen` (`MEDIUM`/`HIGH` for slice/fix, `LOW`/`MEDIUM` for ship/merge/Scout), `Claude Sonnet` / `Opus` / `Codex` (when installed and allowed), or `Gemini 4 Carbon`. *(Optional Scout / `e2e` UI runner may also use `flash`; **never** use `flash_lite` for coding, tests, or review.)*
     - **Hard Stop on Empty Intersection (`available ∩ allowed = ∅`)**: STOP and ask the user which model/provider to authorize rather than silently picking an unapproved or weak model.
   - Warn the user before launching a wide parallel wave (4–5x quota burn) or `XHIGH` fan-out (cost curve: `low` 1x, `medium` 2.5x, `high` 5x, `xhigh` 8.6x — ~72% more than `high`; default coordinator/reviewer to **HIGH** and reserve **XHIGH** for stuck/high-risk gates), keep worker reports short and structured (worker output tokens dominate swarm cost), batch tiny tool results (avoiding `< ~2,050`-token tail re-billing in agent loops), avoid premature history trimming (preserving 95% implicit prompt caching), check `/usage` before spawning new waves, and note that workers paused on quota limits do not auto-resume when quota resets (ping or switch model).
   - Opt-in `neon-eval`: use `neon-eval` only when tracking `team/lessons.md`, `team/failures.jsonl`, or golden A/B eval runs.
   - Collect non-urgent items requiring user approval (paid installs, migrations, pushes, destructive actions) into **one batch list** instead of interrupting repeatedly.
6. **Coordinator vs. Specialist Context & Focused Toolsets**:
   - Keep the coordinator on `<SPEC_PATH>` + concise **3-part worker briefs** (**`owns`**, **`MUST NOT TOUCH`**, **`DONE WHEN`**) + short structured summaries — never paste full raw logs or unrelated files into coordinator or worker prompts.
   - **Lean MCP / Focused Toolsets**: keep only the MCP servers/tools each project or worker role actually needs (enable opt-in `e2e` MCP only when live UI verification is approved; bloated schemas and unused MCPs degrade tool-choice accuracy, latency, and token cost).

## 2A. Spawn Parallel Workers — T3 Code Worktree Mode
For each independent slice in the current wave, launch `delegate_task` with:
- **Isolation**: `isolation: "worktree"` (each slice gets its own worktree and branch).
- **Target**: pick the highest-priority worker model/options from `available ∩ allowed` via `orchestrator_capabilities` (default `providerInstanceId: "antigravity"`, `model: "gemini-4-hydrogen"` at verified `medium` thinking, or `codex` / `claudeAgent` when selected in `available ∩ allowed`; elevate to `high` or the next allowed reasoning model only for unusually complex slices — never hardcode `gemini-4-neon` if missing from `orchestrator_capabilities`, and never auto-enable unlisted providers).
- **Brief** (include all fields in `task`):
  - **GOAL**: one sentence for this slice (`<TEST_CMD>` passes + new test, matching `/goal` discipline).
  - **CONTEXT**: `AGENTS.md`/`NEON.md`, `DECISIONS.md`, `<SPEC_PATH>` section, and exact `owns` file boundaries (summary-only — omit full raw logs or unrelated files).
  - **DONE WHEN**: `<TEST_CMD>` passes and a new test covers the change.
  - **DO NOT** (`MUST NOT TOUCH`): explicitly list off-limits files/directories, plus: *"Do the work yourself; do not start subagents; do not edit `HANDOFF.md`; no TODOs/stubs; never loosen or skip tests; run one-off probes/repros inline or in `$TMPDIR` (never inside the repo) and confirm `git status --untracked-files=all` leaves zero stray files outside owned paths."*
  - **RETURN**: changed files (`file:line`), **pasted test output** (at least last 20 lines, not summarized), branch/worktree info, and blockers/open doubts.

## 2B. Spawn Parallel Workers — Orca Orchestration Mode
Load Orca's `orchestration` guide (`ORCA skills get orchestration`) and resolve the CLI (`ORCA_CLI_COMMAND` / `orca-dev` / `orca-ide` / `orca` — never bare `orca` on Linux outside an Orca terminal). Inspect `ORCA agent installed --json` (with `--environment local` locally) and `AGENTS.md` `Allowed Models` before spawning workers:
- **Fire-and-forget handoff** (no result expected back): run `ORCA worktree create --name <slice> --no-parent --agent <id> --prompt "<brief>" --json` and stop (`task-create` is forbidden for full handoffs).
- **Supervised parallel slices**:
  1. Create a Run (`ORCA orchestration run-create --json`) and Tasks (`task-create`) if tracking a DAG, or launch up to ~4 independent workers in one shell command (`ORCA orchestration worker-start --environment local --spec "<brief>" --worktree new-child --name <slice> --agent <id> --json`; write multiline specs to a file and pass `--spec-file`, never heredocs `<<` / `<<<`; select `--agent` and optional `--model` strictly from `available ∩ allowed` — only pass `--model` when needed by `available ∩ allowed` or named by the user).
  2. **Explicit `--model` & `Unknown model ID` Recovery Guard**: when spawning `antigravity` workers on accounts without `gemini-4-neon` (or if `worker-start` fails at `dispatch_input` with `providerRejected` / `Unknown model ID: ...`), release the failed dispatch (`ORCA orchestration worker-release --dispatch <id>`) and clean up any residual worktree, then retry **once** using the next `available ∩ allowed` choice (e.g., `--agent antigravity --model gemini-4-hydrogen --effort high` for execution, or `--agent claude` / `--agent codex` for Opus/Codex review or planning when installed and allowed). If `available ∩ allowed = ∅`, stop and report to the user.
  3. Include the same `GOAL / CONTEXT / DONE WHEN / DO NOT / RETURN` brief in `--spec`.
  4. **End your turn** to wait — Orca wakes you on `worker_done` or `escalation`. **Never poll** (`check` loops) and never steer or read via `terminal send` (`orchestration send --to dispatch:<id>` and `worker-read` only).
  5. When settled, release finished worker terminals (`ORCA orchestration worker-release --dispatch <id>`) or `--keep-open` if the user wants to inspect them.

## 3. Verify Every Worker & Track State (Single-Writer `HANDOFF.md`)
- Wait for all workers in the wave to complete (follow `next`; never poll).
- Never trust an idle batch alone: inspect each worker's output individually (`worker-read` in Orca) for real passing `<TEST_CMD>`, new tests, and zero stub/test-loosening violations.
- Verify `git status --untracked-files=all` in each worker's workspace contains zero stray files outside owned paths and canonical test directories before marking done or merging.
- **Single-writer rule**: only the coordinator updates `HANDOFF.md` (kept untracked) after each wave with completed slices and any blockers (`what failed` + `next fix`). In Orca, also update the parent worktree card (`ORCA worktree set --worktree active --comment "<wave status>" --json`).
- **Freeze What Passed**: once a slice/worker passes verification/review (`PASS`), freeze its owned files as **read-only (`MUST NOT TOUCH`)** for subsequent fix rounds; re-run **only** the failing worker/slice on its exact feedback so fixes never break already-green work.
- Before retrying any failed worker (Round 2+), apply `neon-fix`'s 5-line **Brief Rewrite** (`FAILED / EXPECTED / SAW / FENCE / DEAD ENDS` — never resend the same prompt, and include any frozen green slices in `FENCE` `MUST NOT TOUCH`). If the same `SAW` repeats twice, stop patching and check whether `<SPEC_PATH>` is flawed (or escalate a hard isolated bug to `/boost`) before retrying.

## 4. Integration Merge (In Dependency Order)
1. Create or checkout the integration branch (e.g., `feat/<feature>` from default base).
2. Merge each slice branch one by one in dependency order.
3. Run the full `<TEST_CMD>` after **each** merge; resolve integration issues immediately before merging the next slice.
4. Once the integration merge passes (or when starting review), output the **`Next Prompts`** block below populated with real `<SPEC_PATH>` and `<TEST_CMD>`.

## 5. Combined Diff Review & Fix Gate
1. Run `neon-review` in a **fresh** reviewer/worker on the integration branch against `<SPEC_PATH>` (committed + uncommitted diff, never builder summaries; `neon-review` outputs in chat and writes findings to `REVIEW.md`).
   - **T3 Code cross-model routing (`available ∩ allowed`)**: workers on `gemini-4-hydrogen` (or next allowed worker, including `codex` / `claudeAgent` if in `available ∩ allowed`); pick the highest-priority reviewer from `orchestrator_capabilities ∩ allowed` (`gemini-4-neon` → `claudeAgent` Opus / `codex` → `carbon` → `gemini-4-hydrogen` · `high`; never hardcode `gemini-4-neon` if missing from `orchestrator_capabilities`, and never auto-enable unlisted providers). Default `high`; escalate to `xhigh` only if `high` fails, on high-risk domains like auth/billing/migrations/concurrency, or final re-review.
   - **Orca**: start a fresh reviewer worker (`worker-start --worktree current --agent <id> --json`) selected from `available ∩ allowed` (`ORCA agent installed --json` ∩ `AGENTS.md` `Allowed Models` — e.g. `Neon`, `--agent claude` for Opus, `--agent codex`, `Carbon`, or `--agent antigravity --model gemini-4-hydrogen --effort high`), applying the Section 2B `Unknown model ID` release-and-retry guard if rejected (stop if `available ∩ allowed = ∅`).
   - **UI/E2E cost guard**: if UI changed and still needs a live walk-through before/alongside review, dispatch a **`Hydrogen · medium` / `flash`** UI runner first to collect `UI / E2E Trace` + promote deterministic tests before `Neon · HIGH` reviews.
2. If `severity 1–2` findings exist in `REVIEW.md`:
   - Fix small ones directly or delegate `neon-fix` (reads `REVIEW.md`), always writing a failing test first without loosening existing tests. Apply **Freeze What Passed** (freeze `PASS` slices/files as read-only `MUST NOT TOUCH` and re-run **only** the failing slice/worker), and before Round 2 or Round 3 retries, rewrite the fix brief per `neon-fix`'s 5-line `FAILED / EXPECTED / SAW / FENCE / DEAD ENDS` format (use `Hydrogen` distillation only for large multi-file failure logs).
   - Re-verify with a fresh review (overwriting `REVIEW.md`), capped at **3 rounds**. If the same `SAW` repeats twice across rounds, stop patching, re-check `<SPEC_PATH>`, and consider recommending `/boost` for hard bugs. If severity 1–2 issues remain after round 3, log blockers in `HANDOFF.md`, stop, and report to the user.
3. **Ready-to-paste `Next Prompts`** (populated with real `<SPEC_PATH>` and `<TEST_CMD>`):
   - **UI walk-through first** *(if UI changed and needs live verification before/alongside review, on **`Hydrogen · medium` / `flash`**)*:
     `Verify the <feature> UI flow at <URL> via e2e mcp, convert verified steps from test_lines into a deterministic regression test (0 LLM calls in CI), collect UI / E2E Trace, and run <TEST_CMD>.`
   - **Combined diff review** *(fresh **`Gemini 4 Neon · HIGH`** thread, or allowlisted fallback **`Claude Opus`** / **`Codex`** / **`Carbon · HIGH`** / **`Hydrogen · HIGH`**)*:
     `Use neon-review to audit the combined diff against <SPEC_PATH> and DECISIONS.md (verify with <TEST_CMD>).`
   - **If `severity 1–2 > 0` after review** *(**`Gemini 4 Hydrogen · MEDIUM/HIGH`** or allowlisted executor)*:
     `Use neon-fix to resolve severity 1–2 findings from REVIEW.md against <SPEC_PATH> (verify with <TEST_CMD>).`
   - **If `severity 1–2 = 0` after review**:
     `Use neon-ship to clean temp files, finalize docs, and open the draft PR (verify with <TEST_CMD>).`

## 6. Final Delivery
- Once `severity 1–2` count is `0`, run `neon-ship` (using the `neon-ship` prompt above).
- Once PR/branch checks are ready to land, run `neon-merge` to merge into `<base>`, sync local checkout/tooling, and cleanly remove temporary worktrees/branches.
