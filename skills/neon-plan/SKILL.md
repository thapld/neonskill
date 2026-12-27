---
name: neon-plan
description: Explore the repo, run an Adaptive Grill interview to lock design decisions into DECISIONS.md, pick the right execution mode, and write SPEC.md before any implementation code (with optional Fresh-Eyes Spec Audit and Discovery Map / Fog of war mode). Use at the start of any new feature or complex task.
---

# Neon Plan (`Grill` → `SPEC.md`)

Plan before coding following `AGENTS.md` (or `NEON.md`) rules. Tier 4 uses **Gemini 4 Neon · HIGH**, with quota fallback to Claude `opus` → latest live Codex → Carbon (`gemini-4-carbon`), all at high. Tier 5 options include Neon · xhigh, Claude `fable`/`opus` · xhigh, or latest live Codex · xhigh. Reserve Tier 5 for hard escalation or high-risk final audits. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Check mode**:
   - If file-edit or terminal tools are unavailable, state `CHAT MODE` and deliver the plan in chat.
2. **Explore & map first** (never ask what the repo already answers):
   - **Smart Read (`AGENTS.md` / `NEON.md`, `DECISIONS.md` & `docs/LESSONS.md`)**: Read `AGENTS.md` (only read legacy `NEON.md` if `AGENTS.md` is missing or explicitly delegates to it — never load both redundantly). For `DECISIONS.md`: if `> 15 KB` or `> 60` lines, read ONLY the **last 60 lines** plus targeted `rg`/`grep` for this feature's keywords instead of loading the entire file. If `docs/LESSONS.md` exists, read it once (capped `≤ 4 KB / 25 lines`) and fold relevant traps into `Risks Ranked`, `MUST NOT TOUCH`, and `Test Plan` of `<SPEC_PATH>`. Read relevant source files and test config.
   - Use a cheap **Scout** (Tier 1, `Helium · LOW`) subagent/worker for broad search & file reads that returns only `path:line` + brief excerpts (saving `Neon · HIGH` quota before writing `SPEC.md`).
   - **Subagent I/O Ratio**: spawn a subagent only when its input is large and its returned answer is small (e.g., wide search returning `path:line` or UI trace); avoid delegating a subagent when the output is nearly as large as the input.
   - On large or unfamiliar repos, run a read-only `/swarm` audit (or read-only `research` subagents) first to map boundaries and risks before granting any write ownership.
   - Draft a **10-line Codebase Map** and **Top 3 Riskiest Files** (`path:line`, 1-based).
3. **Adaptive Grill Gate — Mandatory by Default (BEFORE writing `SPEC.md`)**:
   - **Mandatory by default** for every new feature, refactor, or behavior change: MUST run at least 1 Quick Grill round (3–5 sharp questions with `(Recommended)` first across the 5 axes below) **before** writing `SPEC.md`.
   - **Skip ONLY when**:
     1. The user explicitly opted out (*"decide everything, don't ask / skip grill"*), **OR**
     2. The task is a trivial mechanical chore or single-point bugfix with zero architecture, UX, schema, scope, or acceptance-criteria choices.
   - Interview the user on unresolved decisions across 5 axes:
     1. Architecture / UX tradeoffs
     2. Day-1 scope & non-goals (*what to cut for v1*)
     3. Edge cases & failure behavior
     4. `MUST NOT TOUCH` boundaries
     5. Acceptance criteria (`DONE WHEN` — for UI features, explicitly ask whether live browser verification is required)
   - Use `ask_question` with `(Recommended)` first (1–4 sharp questions per round; fall back to concise numbered questions in plain text if `ask_question` is unavailable).
   - **Headless / Background Worker Protocol (Orca / T3 Code / subagent)**: when `neon-plan` runs in a background worker without direct interactive `ask_question` access to the user, the worker **MUST STOP before Step 5** (do NOT write `SPEC.md` yet) and return a structured **`GRILL_QUESTIONS`** block (3–5 concise questions, each with 2–3 options and `(Recommended)` first). The Coordinator MUST surface those questions to the user (e.g. via `orca bot item set --status needs-you --ask ... --option ...`) instead of answering on the user's behalf, then resume the worker with the user's answers before locking `DECISIONS.md` and writing `SPEC.md`.
   - **Quick Grill**: 1 round (3–5 sharp questions) for well-scoped features.
   - **Deep Grill**: multiple decision-tree rounds for large/ambiguous work (or recommend `/grill-me` when deep interactive alignment is needed).
   - **Multi-session / high-fog check**: if the user asks for `Discovery Map` / `Fog of war`, or if exploration/grilling shows the route to `SPEC.md` cannot fit in one session (major interdependent unknowns, missing external docs/data, or UI/UX needing a `prototype` first), switch to **Optional Pre-Spec Mode: Discovery Map** below instead of forcing a premature `SPEC.md`.
4. **Lock decisions & pick execution mode**:
   - After user answers arrive, append locked decisions to `DECISIONS.md` (create if missing; in `CHAT MODE`, output the entries in chat instead of writing files) using **1 concise line per decision (`- YYYY-MM-DD: <decision> — <why>`, ≤ 200 chars)** — never paste multi-sentence summaries. If `DECISIONS.md` exceeds the **recommended `15 KB`** / `60` lines, warn and recommend archiving older completed entries to `docs/decisions-archive/YYYY-MM.md`; if it exceeds the **hard cap `20 KB`**, explicitly flag that archival to `docs/decisions-archive/YYYY-MM.md` (via `neon-cleanup` or a dedicated chore) is required before growing it further.
   - **Thinking-level cost curve**: `low` 1x · `medium` 2.5x · `high` 5x · `xhigh` 8.6x (~72% more than `high` for marginal gain on most tasks). Default planner/reviewer to **HIGH** and reserve **XHIGH** strictly for genuinely stuck or high-risk work.
   - **Antigravity App Quirks**:
     - Antigravity app's default Neon thinking level can be `medium` (unlike API default `high`) — deliberately select **HIGH** for planning and review.
     - In single-agent Orchestrator mode, `Executor Model` often runs on `Helium` (including verify subagents); when final accuracy matters without a separate `@verifier`, include *"Verify the final result yourself before reporting done."*
     - Check `/usage` budget thresholds before starting large multi-wave runs.
   - Match the mode to the problem shape (note: agent cannot execute slash commands directly — recommend them for the user to invoke):
     - *One focused side task* (research, test run) → `invoke_subagent`.
     - *Single cohesive feature / sequential work* → `neon-slice`.
     - *One hard bug, race condition, or deep refactor* → recommend `/boost <task>`.
     - *Wide work across disjoint files (same repo)* → recommend `/swarm <task>`, or run `neon-teamwork` when isolated worktrees/ports/DBs are needed (via T3 Code `delegate_task` or Orca `orchestration`).
     - *High-stakes architecture or UI without automated tests (optional)* → recommend a read-only **Council of Models** `/swarm` (2–3 independent models propose designs, fresh judges score anonymized proposals, merge winning elements into `SPEC.md`).
     - *Multi-milestone project (hours–days)* → recommend `/teamwork <goal>` (in Antigravity) or `neon-teamwork` Orca Orchestration mode (in Orca).
     - *Measurable scalar optimization with a deterministic `< 60s` metric (SQL latency, bundle KB, memory, LCP/FPS, prompt/eval accuracy)* → route to **`neon-eval` Autoresearch Loop** (`eval.py` + `ratchet.py`, opt-in hooks still OFF by default) instead of ordinary `neon-slice`.
     - *Opt-in hooks, `team/` harness, or golden A/B evals for AI agent products* → remain opt-in via `neon-eval`.
5. **Write `SPEC.md`** at **`docs/specs/<YYYY-MM-DD-slug>/SPEC.md`** (or **`.scratch/specs/<YYYY-MM-DD-slug>/SPEC.md`** when `AGENTS.md` / `.gitignore` keeps specs out of git — never write a single colliding `SPEC.md` at the repo root; in `CHAT MODE`, output the spec in chat) respecting the **`SPEC.md` 2-Tier Size Budget (Recommended `≤ 25 KB`, Hard Cap `40 KB`)** — specify Goal, contracts/interfaces, `path:line` pointers, `Files Touched`, ranked risks, Test Plan, and 3-part slice briefs, and **NEVER paste large full-file code blocks, exhaustive mock payloads, SQL/schema dumps, or raw logs** into `SPEC.md` (split detailed schemas, payloads, or per-slice reference matrices into sibling files inside `<spec_dir>/` referenced only by the slice that needs them):
   - **Goal**: 1–2 sentences describing the exact outcome.
   - **Grill Status** *(required 1-line field near the top of `<SPEC_PATH>`)*: `Grill Status: Completed (<N> questions answered)` or `Skipped (<explicit user opt-out | trivial mechanical chore>)`.
   - **Codebase Map (≤10 lines) & Top 3 Riskiest Files (`path:line`)**.
   - **Files Touched**: explicit list tagging every entry as `Create`, `Modify`, or `Delete` in canonical format `` - `path/to/file` — Create|Modify|Delete `` (keep the path as the first backtick token on the bullet so downstream allowlist parsers using regex like `` `([^`]+)` `` never break; never write `- Modify: path`; use globs ONLY for generated/derived outputs; proposed `Create` files are planned outputs, not missing-reference findings).
   - **Risks Ranked**: ordered high → low with mitigation.
   - **Test Plan & Focused Toolsets**: exact `<TEST_CMD>`, new tests to add, and explicit opt-in if live browser verification is approved (keep MCPs lean — enable `e2e` MCP only when live UI checks are needed; if designing custom/MCP tools, scope focused toolsets with lean schemas, e.g., `< 5` params per tool).
   - **What We Will NOT Do**: explicit out-of-scope boundaries.
   - **Execution Mode & Slices/Phases**: disjoint files per parallel slice, dependencies, port/DB isolation if needed, and a concise **3-part brief** (`owns`, `MUST NOT TOUCH`, `DONE WHEN`) per slice so the coordinator stays on plan + briefs + summaries (no raw log dumps) and workers receive only the tools their role needs. Apply the **Early-Start Dependency Test** before making Slice B wait on Slice A: ask *"What would break if B started before A finished?"* — if nothing breaks (interface already fixed or files disjoint), run B in parallel instead of serializing by habit. Default to vertical slices (`schema → API → UI → tests`), **except** for wide mechanical refactors with repo-wide blast radius where vertical slicing would break builds mid-wave — sequence those as **Expand → Migrate batches → Contract** (add new alongside old → migrate by directory/package keeping CI green → delete old once no callers remain). Include a **ready-to-paste Command Runbook** populated with the exact `<SPEC_PATH>`, real `<TEST_CMD>`, and slice numbers (note: `/goal`, `/swarm`, `/boost`, `/teamwork` must be pasted into chat by the user to trigger UI slash modes):
     - **Per Slice / Wave**:
       - Scalar optimization (if selected in Step 4): `Use neon-eval Autoresearch to set up eval.py + ratchet.py on autoresearch/<slug> and iterate against <METRIC_CMD>.`
       - Sequential slice: `Use neon-slice to execute Slice <N> from <SPEC_PATH>.` or strict `/goal`: `/goal Execute Slice <N> from <SPEC_PATH> with neon-slice: <TEST_CMD> passes and a new test covers the change.`
       - Parallel disjoint wave: `Use neon-teamwork to execute <SPEC_PATH>.` (or `/swarm Execute disjoint slices in <SPEC_PATH> (workers on Gemini Helium, @verifier on an eligible Tier 4 model different from the builder); verify with <TEST_CMD>.` for native `/swarm`).
     - **Review (fresh thread, `Gemini 4 Neon · HIGH`, or allowlisted fallback `Claude Opus` / `Codex` / `Carbon · HIGH`)**: `Use neon-review to audit the combined diff against <SPEC_PATH> and DECISIONS.md (verify with <TEST_CMD>).`
     - **Fix (if Severity 1–2 > 0, `Gemini Helium · MEDIUM/HIGH` or allowlisted executor, then re-run `neon-review` in a fresh thread)**: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against <SPEC_PATH> (test-first, verify with <TEST_CMD>).`
     - **Escalate if fixes keep failing**:
       - *2 consecutive identical failures / oscillation on one hard bug* → stop patching, re-check `<SPEC_PATH>` assumptions, and run `/boost Fix <bug summary> at <file:line>; repro: <repro>; verify with <TEST_CMD>`.
       - *After 3 review/fix rounds* (Severity 1–2 still > 0 or design assumption broken) → stop looping, run `neon-handoff` if needed, and revisit `<SPEC_PATH>` / `DECISIONS.md` with the user via `neon-plan`.
     - **Ship (when Severity 1–2 = 0)**: `Use neon-ship to filter temporary files, update docs, and open a Draft PR.`
     - **Merge & Cleanup (after `neon-ship` / PR ready)**: `Use neon-merge to merge into <base>, sync local, and clean up the worktree.`
5.5. **Optional Fresh-Eyes Spec Audit (`SPEC_AUDIT.md`)**:
   - **Trigger**: Default **ON** for specs using `neon-teamwork` / `/swarm` or touching high-risk domains (`auth`, `billing`, `migrations`, `concurrency`); **opt-in** for all other specs so the 80–90% fast path stays fast.
   - Spawn **1 read-only fresh-context subagent** passing **only** the worker baseline (`AGENTS.md` — only read legacy `NEON.md` if `AGENTS.md` is missing or explicitly delegates to it; `DECISIONS.md` — last 60 lines + keyword grep if `> 15 KB` or `> 60` lines; `<SPEC_PATH>`, existing `Modify`/`Delete` files in `Files Touched`, and test/build config files — **zero** planner conversation history, rationale, or prose summary). If the host runtime lacks a fresh-context subagent tool, skip cleanly and record `Spec audit: NOT RUN (no fresh-context subagent)` at Step 6 (never self-audit inside the planner thread).
   - **Cross-model routing**: for large (`> 15 KB` / multi-slice) or high-risk (`auth`, `billing`, `migrations`, `concurrency`) specs authored by Gemini, **prefer `Claude Fable` (`--agent claude --model fable --effort high`, currently `claude-fable-5-2`)** as the Fresh-Eyes auditor (falling back to `Claude Opus` / latest Codex / same-provider fresh context under Soft Cross-Model Review).
   - The read-only auditor **returns** its terse audit report markdown to the planner evaluating the checks in [references/spec-audit.md](./references/spec-audit.md) (`No chitchat`), and the **planner** writes **`<spec_dir>/SPEC_AUDIT.md`** (never require the read-only auditor to write files): (1) **Paraphrase First** (3–5 plain sentences; flag unparaphrasable sections as Blocker), (2) **Zero-Decision Rule** (each slice's 3-part brief `owns`, `MUST NOT TOUCH`, `DONE WHEN` requires no invented design/API/schema/error decisions), (3) **Codebase Grounding** (`Modify`/`Delete` references match the repo; proposed `Create` files are not missing-reference findings), (4) **Build & Test Coverage** (`<TEST_CMD>` and build commands compile/bundle/test modified modules), (5) **Spec Size Budget** (`≤ 25 KB` / `40 KB` hard cap), and (6) **Grill Status** (valid `Completed` or `Skipped` line). Every Blocker/Major requires a checkable citation (`<SPEC_PATH>` heading/quote or `file:line`) or must be tagged `unverified`.
   - Planner triages each finding as `PROPOSE FIX` (update `<SPEC_PATH>`), `CONTEST` (with checkable repo/spec evidence; never contest a comprehension gap without clarifying `<SPEC_PATH>`), or `ESCALATE` (for the user at Step 6). **Hard cap: max 1 re-audit** after fixes; if any Blocker remains after the 1 re-audit cap, it MUST be `ESCALATE`d to the user at Step 6.
   - Read [references/spec-audit.md](./references/spec-audit.md) for the full protocol, host-instruction boundary note, and `SPEC_AUDIT.md` template.
6. **Stop for approval**:
   - **Deterministic spec gate (`neonskill gate spec`)**: before presenting `<SPEC_PATH>` (skip in `CHAT MODE`), run `neonskill gate spec --spec <SPEC_PATH>` (verifies `SPEC.md` `≤ 25 KB / 40 KB`, `DECISIONS.md` `≤ 15 KB / 20 KB`, `docs/LESSONS.md` `≤ 4 KB / 25` active lines, required headings, `Grill Status:`, and canonical `Files Touched`). If it fails (e.g. `> 40 KB` hard cap or invalid `Grill Status:`), **HARD STOP — fix or split into sibling files** until it passes.
   - Present `<SPEC_PATH>` (plus the 3–5 sentence Fresh-Eyes Paraphrase and any escalated findings, or `Spec audit: NOT RUN (no fresh-context subagent)` when skipped due to host limits) and wait for explicit user OK before writing any implementation code.

## Optional Pre-Spec Mode: Discovery Map (`Fog of war`)

Use **only** when explicitly requested (`Discovery Map` / `Fog of war` / multi-session discovery) or when `Explore & map` / `Adaptive Grill` reveals major interdependent unknowns, missing external docs/data, or UI/UX needing a `prototype` before `SPEC.md` can be written. Do not slow down the 80–90% single-session fast path above.

- **Clean composition (`deep-research` → `MAP.md` → `SPEC.md`)**:
  - `deep-research` *(optional)* gathers external primary-source evidence; `MAP.md` keeps only a **1-line gist + pointer** (never copies full reports).
  - **Discovery Map** (`docs/specs/<YYYY-MM-DD-slug>/MAP.md` or `.scratch/specs/<YYYY-MM-DD-slug>/MAP.md`) tracks sharp `Frontier` items (`[grilling]`, `[research]`, `[prototype]`, `[task]`), `Blocked`, and coarse `Not yet specified (Fog of war)` under a hard **"Plan, don't do"** lock (`[task]` = manual decision-unblockers only, never product code). Clear **1 focused Frontier item per session** (parallel read-only `[research]` or throwaway `[prototype]` spikes allowed; optional `orca bot item` for HITL gates) and log locked choices in `DECISIONS.md`.
  - **Exit to `SPEC.md`**: when `Frontier`, `Blocked`, and `Not yet specified` are clear (or user confirms readiness), collapse `MAP.md` + `DECISIONS.md` into `SPEC.md` via Steps 4–6 above.
- Read [references/discovery-map.md](./references/discovery-map.md) for the `MAP.md` template, Sharpness Test, multi-session loop, optional Orca Items commands, and guardrails.
