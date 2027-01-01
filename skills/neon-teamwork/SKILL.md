---
name: neon-teamwork
description: Orchestrate parallel SPEC.md execution across 4 engines—Antigravity /teamwork (multi-milestone), native Antigravity swarm (shared board + @verifier), Orca orchestration (worker-start + worktree DAG), or T3 Code delegate_task worktrees—with dynamic capability/cost checks, cross-model review, dependency-ordered merges, and single-writer HANDOFF.md tracking.
---

# Neon Teamwork (Parallel & Multi-Milestone Orchestrator)

Coordinate parallel or large-scale `SPEC.md` execution. Tier 4 uses **Gemini 4 Neon · HIGH**, with quota fallback to Claude `opus` → Codex (`sol`/`astra`/latest live), all at high. **`gemini-4-carbon`** is strictly a final Tier 5 Security sign-off fallback (`claude:fable · high` `< 90%` weekly first; `<= 1` Carbon run/PR after Neon/Helium + `gate diff` green; `<= 15` files/diff & `<= 60` tool calls; never `xhigh`, never Tiers 1–3, never `ci`/`e2e`/`lint`/`ui`/`build`/`tooling`, never R1->R2->R3 loops — fix rounds use **`Helium`** and delta re-verification uses **`gemini-4-neon · HIGH`**). Follow [references/model-routing.md](./references/model-routing.md) for all roles, the 5 hard quotas, and the 3-level Undo-Cost table.

## 1. Engine Selection, Pre-flight & Cost Guard
1. **Smart Read (`AGENTS.md` / `NEON.md` & `DECISIONS.md`)**: Read `AGENTS.md` (only read legacy `NEON.md` if `AGENTS.md` is missing or explicitly delegates to it — never load both redundantly). For `DECISIONS.md`: if `> 15 KB` or `> 60` lines, read ONLY the **last 60 lines** + targeted `rg`/`grep` for this feature's keywords (hard cap is `20 KB`). Resolve `<SPEC_PATH>` (use the path passed by the user, else locate the active/most recent `docs/specs/*/SPEC.md` or `.scratch/specs/*/SPEC.md`, falling back to legacy root `SPEC.md`; if multiple active specs exist and the target is ambiguous, ask which one before proceeding).
   - **Large specs (`> 25 KB`)**: when dispatching slices from a large `<SPEC_PATH>`, pass exact slice heading/line pointers (so workers read only Goal, `Files Touched`, Risks/`What We Will NOT Do`, Test Plan, and their assigned Slice `<N>`) and apply the `DECISIONS.md` smart-read cap (`> 15 KB` or `> 60` lines → last 60 lines + keyword grep) in worker briefs.
   - If no spec exists yet, run `neon-plan` first and stop for user OK. When dispatching `neon-plan` to a background worker for any feature/refactor, surface returned `GRILL_QUESTIONS` to the owner at Gate 1 (`Needs you`) and never answer Grill questions on the owner's behalf unless the owner explicitly opted out.
2. Pick the right execution engine for your runtime and `<SPEC_PATH>` shape:
   - **Undo-Cost fast-track guard (`one-click` / tightly coupled edits)**: do **NOT** spin up multi-worker `/swarm`, parallel worktrees, or multi-audit fan-out for `Undo Cost: one-click` tasks or tightly coupled 1–2 file edits — route straight to 1 `gemini-helium` (`low`/`medium`) worker via `neon-slice` + deterministic tests (no Design Council, no Carbon). Reserve T5 Security Specialists (`claude:fable · high` `< 90%` weekly / fallback `gemini-4-carbon · high`) strictly for `no-undo` / security-sensitive work.
   - **Long multi-milestone project in Antigravity (hours–days)**: Do **not** force into manual `delegate_task` waves. Output a ready-to-paste `/teamwork` command so the user invokes Antigravity's sentinel + orchestrator + critic/challenger/auditor gates:
     `/teamwork <goal> — follow <SPEC_PATH> and AGENTS.md`
   - **Wide parallel work via Antigravity native `swarm`**: Only when the user asks for `/swarm` or swarm mode (or when running natively in Antigravity — never silently fall back from `delegate_task` in T3 Code), follow `native_swarm` rules:
     - Route workers through Tier 3. Prefer a Tier 4 `@verifier` on a different provider or model from the builder (**Soft Cross-Model Review**; if unavailable/disallowed, fall back to the current provider in a fresh context without hard-blocking). The agent frontmatter `model:` field accepts `inherit|flash|pro`.
     - Give editing authors `workspace: "share"` and require them to commit before posting `[done]`; run the bundled read-only `@verifier` (`agents/verifier.md`) on `workspace: "inherit"` in a fresh context to audit test files first and verify every `file:line` + `<TEST_CMD>` before posting `PASS`.
     - Require short, structured worker reports (`file:line`, pasted command proof, blockers) since worker output tokens dominate swarm cost.
     - Coordinator never writes code; remember board tools arrive one turn after the first `swarm add`; **always land/merge a worker's commit BEFORE calling `kill`** (`kill` permanently deletes its workspace).
   - **Orca parallel worktrees & agents (`orca-cli` + `orchestration`)**: When running inside Orca (or the user asks to spawn Orca workers/worktrees), use **Section 2B (Orca Orchestration Mode)** below.
   - **Isolated parallel worktrees in T3 Code (separate branches/ports/DBs or cross-provider Claude/Codex)**: Use **Section 2A (T3 Code Worktree Mode)** below.
3. Check slice boundaries in `<SPEC_PATH>`:
   - Parallel slices **must** touch disjoint files (and use distinct ports/DBs when running services).
   - Serialize overlapping or schema/API-dependent slices into sequential waves.
4. **Phase 0 (Read-only Discovery, optional for large/unfamiliar repos)**:
   - Use a cheap **Scout** (Tier 1, `Helium · LOW`) subagent/worker (or read-only audit `/swarm`) for broad search & file reads that returns only `path:line` + brief excerpts in a **ranked summary** before granting write ownership or spawning write workers.
   - **Subagent I/O Ratio**: spawn a subagent only when its input is large and its returned answer is small (e.g., wide search returning `path:line` or UI trace); avoid delegating a subagent when the output is nearly as large as the input.
5. **Capability Check, Allowlisted Model Routing (`available ∩ allowed`) & Cost Guard**:
   - **Inspect live capabilities first**: call `orchestrator_capabilities` once in T3 Code, run `ORCA agent installed --json` in Orca (`--environment local` when local), or check visible runtime options in Antigravity / Claude Code.
   - **Allowlist-First Intersection (`available ∩ allowed`, fail-closed)**:
     - If `AGENTS.md` defines `Allowed Models` / `Model Routing`, use **only** that explicit allowlist in its priority order (never auto-enable unlisted providers/models).
     - Otherwise apply the tier mapping in [references/model-routing.md](./references/model-routing.md).
     - **Quota-exhausted fallback**: Tier 1: Helium `low` → Claude `haiku` `low` → Codex (`sol`/latest live) `low`. Tier 2: Helium `low` → Claude `sonnet` `low` → Codex (`sol`/latest live) `medium`. Tier 3: Helium `medium`/`high` → Claude `sonnet` `high` → Codex (`sol`/latest live) `high`. **Never** route Tiers 1–3 to Neon or Carbon. Tier 4: Neon `high` → Claude `opus` `high` → Codex (`sol`/`astra`/latest live) `high`. Tier 5 Security Audit (post-review, `no-undo` only): **`claude:fable` `high` (`< 90%` weekly) FIRST** → fallback `gemini-4-carbon` `high` (`<= 1` run/PR, `<= 15` files/diff, `<= 60` tool calls; re-verify fixes on `gemini-4-neon` `high`). If no eligible model remains, stop and ask the user which model/provider to authorize.
   - Warn the user before launching a wide parallel wave (4–5x quota burn) or `XHIGH` fan-out (cost curve: `low` 1x, `medium` 2.5x, `high` 5x, `xhigh` 8.6x — ~72% more than `high`; default coordinator/reviewer to **HIGH** and reserve **XHIGH** for stuck/high-risk gates), keep worker reports short and structured (worker output tokens dominate swarm cost), batch tiny tool results (avoiding `< ~2,050`-token tail re-billing in agent loops), avoid premature history trimming (preserving 95% implicit prompt caching), check `/usage` before spawning new waves, and note that workers paused on quota limits do not auto-resume when quota resets (ping or switch model).
   - Opt-in `neon-eval`: use `neon-eval` only when tracking `team/lessons.md`, `team/failures.jsonl`, or golden A/B eval runs.
   - Collect non-urgent items requiring user approval (paid installs, migrations, pushes, destructive actions) into **one batch list** instead of interrupting repeatedly.
6. **Coordinator vs. Specialist Context & Focused Toolsets**:
   - Keep the coordinator on `<SPEC_PATH>` + concise **3-part worker briefs** (**`owns`**, **`MUST NOT TOUCH`**, **`DONE WHEN`**) + short structured summaries — never paste full raw logs or unrelated files into coordinator or worker prompts.
   - **Lean MCP / Focused Toolsets**: keep only the MCP servers/tools each project or worker role actually needs (enable opt-in `e2e` MCP only when live UI verification is approved; bloated schemas and unused MCPs degrade tool-choice accuracy, latency, and token cost).

## 2A. Spawn Parallel Workers — T3 Code Worktree Mode
For each independent slice in the current wave, launch `delegate_task` with:
- **Isolation**: `isolation: "worktree"` (each slice gets its own worktree and branch).
- **Target**: select Tier 3 from `orchestrator_capabilities ∩ allowed` (e.g., `providerInstanceId: "antigravity"` and `model: "gemini-helium"` at verified `medium` thinking, or `high` for hard slices). Use the Tier 3 quota order for installed, allowed providers.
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
  1. Create a Run (`ORCA orchestration run-create --json`) and Tasks (`task-create`) if tracking a DAG, or launch up to ~4 independent workers in one shell command (`ORCA orchestration worker-start --environment local --spec "<brief>" --worktree new-child --name <slice> --agent <id> --model <id> --effort <level> --json`). Write multiline specs to a file and pass `--spec-file`.
  2. **Always pass explicit `--model` and `--effort`** on every `worker-start`. Omitting the model on `--agent antigravity` defaults to `gemini-4-neon` at `high`. Route Gemini through Antigravity. Claude models inside Antigravity share its quota and may lag behind standalone Claude releases, so use standalone `--agent claude --model opus|sonnet|fable|haiku` or `--agent codex` (latest live model from `neonskill routing check`). If `dispatch_input` rejects an ID, check `ORCA agent models --agent <id>`, release the failed dispatch (`ORCA orchestration worker-release --dispatch <id>`), clean up any residual worktree, and retry once with the next eligible choice.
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
4. Immediately after each slice/wave merges cleanly and `<TEST_CMD>` passes (with a clean working tree and `merge-base --is-ancestor` verified), release the settled worker (`ORCA orchestration worker-release --dispatch <id>`) and remove the merged temporary slice/wave worktree (`ORCA worktree rm --worktree 'id:<repoId>::<worktreePath>' --delete-branch --json` or `git worktree remove` + `git branch -d`) instead of letting merged worktrees pile up across waves.
5. Once the integration merge passes (or when starting review), output the **`Next Prompts`** block below populated with real `<SPEC_PATH>` and `<TEST_CMD>`.

## 5. Combined Diff Review & Fix Gate
1. Run `neon-review` in a **fresh** reviewer/worker on the integration branch against `<SPEC_PATH>` (committed + uncommitted diff, never builder summaries; `neon-review` outputs in chat and writes findings to `REVIEW.md`).
   - **Independent routing (Soft Cross-Model Review)**: Prefer a different provider or model than the builder. If no alternate provider is available or allowed in `orchestrator_capabilities ∩ allowed`, fall back cleanly to the current provider in a fresh context (preferring a different model/tier when available, else same model) — never hard-block solely because a second provider is unavailable.
   - **Deterministic runner**: For automated end-to-end orchestration, use `neonskill run start --goal "<goal>" --driver direct|orca` (with `neonskill gate spec|diff|ship` enforced at each boundary).
   - **Orca**: start a fresh reviewer (`worker-start --worktree current --agent <id> --model <id> --effort <level> --json`) with an eligible Tier 4 choice and apply Section 2B if rejected.
   - **UI/E2E cost guard**: if UI changed and still needs a live walk-through before/alongside review, dispatch a **`Helium · LOW` (Tier 1)** UI runner first to collect `UI / E2E Trace` + promote deterministic tests before `Neon · HIGH` reviews.
2. If `severity 1–2` findings exist in `REVIEW.md`:
   - Fix small ones directly or delegate `neon-fix` (reads `REVIEW.md`), always writing a failing test first without loosening existing tests. Apply **Freeze What Passed** (freeze `PASS` slices/files as read-only `MUST NOT TOUCH` and re-run **only** the failing slice/worker), and before Round 2 or Round 3 retries, rewrite the fix brief per `neon-fix`'s 5-line `FAILED / EXPECTED / SAW / FENCE / DEAD ENDS` format (use `Helium` distillation only for large multi-file failure logs). **NEVER re-invoke `gemini-4-carbon`** for follow-up fix or delta re-review rounds — fixes run on **`gemini-helium`** and delta re-verification runs on **`gemini-4-neon · HIGH`**.
   - Re-verify with a fresh review (overwriting `REVIEW.md`), capped at **3 rounds**. If the same `SAW` repeats twice across rounds, stop patching, re-check `<SPEC_PATH>`, and consider recommending `/boost` for hard bugs. If severity 1–2 issues remain after round 3, log blockers in `HANDOFF.md`, stop, and report to the user.
3. **Ready-to-paste `Next Prompts`** (populated with real `<SPEC_PATH>` and `<TEST_CMD>`):
   - **UI walk-through first** *(if UI changed and needs live verification before/alongside review, on **`Helium · LOW` (Tier 1)**)*:
     `Verify the <feature> UI flow at <URL> via e2e mcp, convert verified steps from test_lines into a deterministic regression test (0 LLM calls in CI), collect UI / E2E Trace, and run <TEST_CMD>.`
   - **Combined diff review** *(fresh Tier 4 thread on a different provider or model from the builder)*:
     `Use neon-review to audit the combined diff against <SPEC_PATH> and DECISIONS.md (verify with <TEST_CMD>).`
   - **If `severity 1–2 > 0` after review** *(**`Gemini Helium · MEDIUM/HIGH`** or allowlisted executor)*:
     `Use neon-fix to resolve severity 1–2 findings from REVIEW.md against <SPEC_PATH> (verify with <TEST_CMD>).`
   - **If `severity 1–2 = 0` after review**:
     `Use neon-ship to clean temp files, finalize docs, and open the draft PR (verify with <TEST_CMD>).`

## 6. Final Delivery
- Once `severity 1–2` count is `0`, run `neon-ship` (using the `neon-ship` prompt above).
- Once PR/branch checks are ready to land, run `neon-merge` to merge into `<base>`, sync local checkout/tooling, and automatically remove clean merged temporary worktrees/branches.
- **Closing gate:** never close the Orca Item (`orca bot item done`) or declare a wave/feature finished while any temporary worktree for that task already merged into `<base>` still exists in `git worktree list` / `orca worktree list --repo <project>` (if a worker emitted `PENDING_WORKTREE_CLEANUP: id:<repoId>::<worktreePath>`, release and remove it immediately first).
