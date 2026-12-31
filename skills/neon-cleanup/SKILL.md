---
name: neon-cleanup
description: Read-only audit of repo clutter (agent debris, scattered plans/docs, overlapping steering files, misplaced tests, stray logs/reports), 3-bucket cleanup plan with approval gate, safe checkpointed execution + verification, and handoff to neon-init.
---

# Neon Cleanup (Audit → Plan → Safe Clean → Standardize)

Declutter an existing or messy repository before standardizing it with `neon-init`. Tier 2 uses **Gemini Helium · MEDIUM**. On quota exhaustion, use standalone Claude `sonnet` · `low` → Codex (`sol`/latest live) · `medium`. **Never** route Tier 2 to Neon or Carbon. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Read-only Audit — touch nothing first**:
   - Run this skill's bundled read-only script `scripts/audit-clutter.sh` against the repo root (if the script is unavailable in the current environment, run equivalent read-only `git status --untracked-files=all --short` and `find` scans). Make **zero** file edits or deletions during this step.
   - Cross-check every candidate against `package.json` scripts/config, CI workflows (`.github/workflows/`), `Makefile`, and codebase imports/references (`rg` or `grep`) before recommending deletion.
   - Check `DECISIONS.md` size/line count: flag `DECISIONS.md > 15 KB` or `> 60` lines (warning) and **`> 20 KB` (hard cap breach)** for rolling-window archival. Check `AGENTS.md` target (**`≤ 60 lines`** covering only the 4 always-on essentials: repo map, exact verify commands, model routing/allowlist, hard safety rules — push detailed procedures to on-demand skills or scripts; `> 80 lines` / `> 8 KB` warns in `gate spec`). Keep `docs/LESSONS.md` (`≤ 4 KB / 25 active lines`) as a valid lightweight guardrail file (never delete as clutter; FIFO rotate oldest lines out if over cap).
   - Identify the repo's canonical test directory (e.g., `tests/`, `test/`, `__tests__/`, `spec/`, `e2e/`, or configured test root) and exact `<TEST_CMD>`.
2. **3-Bucket Cleanup Plan & Approval Gate**:
   - Present a concise table with columns **`path` | `tracked/untracked` | `reference check` | `action`** organized into 3 buckets (plus an explicit **Ask / Keep** bucket for anything ambiguous, referenced by CI/scripts, or intentionally kept — including active `docs/specs/*/{SPEC,MAP,SPEC_AUDIT}.md`, active `.scratch/specs/*/{SPEC,MAP,SPEC_AUDIT}.md`, tool config directories `.claude/`, `.cursor/`, `.windsurf/` holding `settings.json`/hooks/commands/agents, or an explicitly opted-in `neon-eval` Autoresearch `program.md` / `eval.py` / `ratchet.py`):
     - **Delete**: unreferenced debris (one-off `*probe*`, `*qa_*`, `*tmp_*`, `*debug*`, `*repro*`, `*scratch*` files, stray `*.log`, transient `neon-eval` Autoresearch outputs `results.tsv` / `strategy.md` / `run.log` / `.eval.sha256` outside active loops, screenshots, or standalone HTML reports outside `public/`/`assets/`/`docs/`/`src/`).
     - **Consolidate / Archive**: scattered docs/plans (`PLAN*.md`, `SPEC*.md`, `MAP*.md`, `TODO*.md`, `NOTES*.md`, `SUMMARY*.md`, `REPORT*.md`, `HANDOFF*.md`, etc. outside active `docs/specs/*/`) → distill durable architectural decisions into `DECISIONS.md` and archive stale docs to `docs/archive/` (or delete if obsolete); bloated `DECISIONS.md` (`> 15 KB` / `> 60` lines warning, **`> 20 KB` hard cap breach**) → run `neonskill gate archive-decisions` (0-token deterministic rotation into `docs/decisions-archive/YYYY-MM.md`, keeping active `≤ 15 KB / ≤ 40` entries; preview with `--dry-run`, never delete decision history); merge only overlapping prose steering files (`GEMINI.md`, `NEON.md`, `.cursorrules`, standalone rule `.md`) into a single concise static `AGENTS.md` (no YAML frontmatter) — retire redundant `NEON.md` once its unique rules are merged into `AGENTS.md` — while keeping `CLAUDE.md` as a 1-line `@AGENTS.md` pointer (matching `neon-init`) and leaving `.claude/`, `.cursor/`, `.windsurf/` config directories untouched in **Ask / Keep**.
     - **Move & Re-verify**: misplaced legitimate tests found outside the canonical test root → move into the canonical test directory and update imports/test config if needed.
   - **Approval Gate**: Stop and wait for explicit user approval before editing, moving, or deleting any file.
3. **Execute Safely & Verify**:
   - Create a safety checkpoint first: a dedicated cleanup branch/worktree, or a clean baseline commit/stash for tracked state. **Never touch `.env*` or secrets.**
   - Apply **only** the user-approved actions (delete, consolidate/archive, move + update imports).
   - Run `<TEST_CMD>` (plus lint, typecheck, and build if configured) and paste **actual output (≥ 20 lines, or full output with explicit note if shorter)** — never claim a pass without pasted command proof.
4. **Standardize & Lock Hygiene**:
   - Hand off to `neon-init` to finalize a concise static `AGENTS.md` (including **Test & Scratch Hygiene**), `DECISIONS.md`, `.gitignore` (`HANDOFF.md`, `SPEC.md` if unversioned, log/scratch patterns, plus `results.tsv` / `strategy.md` / `run.log` / `.eval.sha256` when `neon-eval` Autoresearch is opted in), and a deterministic pre-commit or CI directory-allowlist check so clutter does not return.
   - Optionally note `improve-codebase-architecture` if deeper code/module refactoring beyond workspace, doc, and steering hygiene is also desired.

## Meditate Mode (Memory, Lessons & Skill Hygiene)

Run periodically (every 2–4 weeks), after major milestones, or when asked to **"meditate"** / audit steering, memory, lessons, and local skills — follow [references/meditate.md](references/meditate.md) for the full procedure.

- **Pre-Scan first (0 tokens, read-only):** Run `neonskill gate meditate --repo .` (optional `--json` / `--strict`).
- **Early-Exit Gate:** If `< 3` actionable findings, `0` contradictions, and `0` hard-stop budget breaches, report clean and stop without editing files.
- **4 Lenses:** (a) **Prune** stale refs/expired `HANDOFF.md`/superseded decisions, (b) **Merge/Condense** duplicates across `AGENTS.md`, `DECISIONS.md`, `docs/LESSONS.md`, `MEMORY.md`, and `.agents/skills/`, (c) **Contradiction Audit** (escalate to owner — never auto-resolve), (d) **Ratchet Graduation** (turn repeated or `≤ 1s`-enforceable lessons into tests/lint/hooks and delete prose).
- **Same Safety Discipline:** Keep **read-only audit → 3-bucket approval gate → checkpointed execution & verification** — **never** apply silent edits.
- **Report:** End with the Meditate Summary (`Pruned`, `Merged/Condensed`, `Contradictions Resolved`, `Graduated to Ratchet`, `Lines/Bytes Saved`).
