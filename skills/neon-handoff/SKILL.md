---
name: neon-handoff
description: Save concise state, half-done work with file:line, blockers, and the exact next 3 commands into HANDOFF.md before /clear, near the 512K context ceiling, or when hitting 5-hour/weekly quota limits.
---

# Neon Handoff (`HANDOFF.md`)

Preserve momentum across context resets or quota limits following `AGENTS.md` (or `NEON.md`) rules. Use Tier 2 routing. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` routing.

1. **When to use & single-writer rule**:
   - Prefer `/compact` first when a thread grows long (note Antigravity app's **512K** context ceiling and 5-hour/weekly quota windows); pass a targeted instruction when available (e.g., `/compact Preserve goal, owned paths, shared interfaces, test results, and next unfinished action`) — **except** inside fast-turn optimization loops like `neon-eval` Autoresearch (`< 5m` cache TTL), where compacting breaks the 95% prefix cache: rotate cleanly via `HANDOFF.md` every 15–20 rounds instead.
   - If `/compact` is unavailable, context remains crowded, or limits are imminent, run this skill from the **main thread / coordinator only** (parallel slice workers must never write `HANDOFF.md`).
2. **Inspect current state**:
   - Resolve `<SPEC_PATH>` (explicit path passed by the user, else active/most recent `docs/specs/*/SPEC.md` or `.scratch/specs/*/SPEC.md`, falling back to legacy root `SPEC.md`; ask if multiple active specs are ambiguous) — or active `<MAP_PATH>` (`docs/specs/*/MAP.md` or `.scratch/specs/*/MAP.md`) when still in `neon-plan` Discovery Map pre-spec mode — and check if `REVIEW.md` is present.
   - Run `git status`, note current branch/worktree, active wave/slice progress, and the last actual test run result.
3. **Write `HANDOFF.md`** in the main/integration worktree root (keep untracked; never commit to PRs) containing:
   - **Active Artifacts**: active `<SPEC_PATH>` and/or `<MAP_PATH>` (and `REVIEW.md` if present).
   - **Done**: completed items/waves with brief verification status.
   - **Half-done**: in-progress items with exact `file:line` references and what remains.
   - **Blockers & Next Fix** *(if any)*: what failed (command/error summary) and the next concrete fix or `<SPEC_PATH>` / `<MAP_PATH>` assumption to revisit.
   - **Next 3 commands**: exact commands/prompts to resume after `/clear` or quota reset (starting from `AGENTS.md`/`NEON.md` + `DECISIONS.md` + `HANDOFF.md`, plus `<MAP_PATH>` if still in pre-spec discovery).
4. **Keep it concise** so the next session resumes immediately without re-reading full history.
5. **Orca full handoff** *(when transferring ownership completely to another Orca agent/worktree without waiting for results; resolve `ORCA` as `${ORCA_CLI_COMMAND:-orca}` or `orca-dev`/`orca-ide`/`orca` per `neon-teamwork`)*:
   - Follow `orca-cli` Full Handoffs: launch `ORCA worktree create --name <task> --no-parent --agent <id> --prompt "<brief>" --json` (or `ORCA orchestration send --to <handle> --type handoff --subject "<topic>" --body-file <file> --json` for an already-running agent) and stop once delivery is confirmed. Never use `task-create` for one-way handoffs.
