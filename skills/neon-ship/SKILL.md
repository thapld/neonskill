---
name: neon-ship
description: Filter temporary working files, finalize docs (README, 3-line CHANGELOG, UI strings) on the final diff, commit, push, open a draft PR with pasted test output, and optionally suggest v2 ideas and one workflow improvement.
---

# Neon Ship (Docs + Draft PR)

Deliver a verified diff following `AGENTS.md` (or `NEON.md`) rules. Tier 2 uses **Gemini Helium · LOW/MEDIUM**. On quota exhaustion, use standalone Claude `sonnet` · `low` → Codex (`sol`/latest live) · `medium`. **Never** route Tier 2 to Neon or Carbon. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Pre-flight & clean staging**:
   - Inspect `git status --untracked-files=all` and `git diff <base>...HEAD`.
   - Exclude (never stage) `.scratch/` and temporary working files (`HANDOFF.md`, `REVIEW.md`, legacy root `SPEC.md` unless `AGENTS.md` or the user explicitly keeps it in git, and transient `neon-eval` Autoresearch outputs `results.tsv`, `strategy.md`, `run.log`, `.eval.sha256` unless explicitly opted into git) — only delete non-spec scratch files outside `.scratch/specs/` after confirming — while keeping tracked/intentional `docs/specs/<slug>/{SPEC,MAP,SPEC_AUDIT}.md` when the repo versions specs/discovery maps, and remove or exclude any stray unapproved files outside `Files Touched` / canonical repo paths (such as one-off probes, QA scripts, or debug artifacts) before staging explicit paths. Never commit secrets or `.env*`.
   - Run `neonskill gate ship --spec <SPEC_PATH>` (verifies `gate spec`, `REVIEW.md` has 0 open `Fix now` / Severity 1–2 findings, zero staged/tracked temp files, and a fresh passing `.neonskill/last-gate-diff.json` receipt for current `HEAD`; generates Draft PR body without pushing unless `--execute` is passed). If `gate spec` flags `DECISIONS.md > 20 KB`, run `neonskill gate archive-decisions` (0-token deterministic rotation to `docs/decisions-archive/YYYY-MM.md`, keeping active entries `<= 15 KB`). Run `<TEST_CMD>` in the foreground only if no valid receipt exists.
2. **Final docs on final diff**:
   - **Harvest `LESSON:` / `RATCHET:` from `REVIEW.md` (Ratchet Graduation Rule, zero-plugin loop, BEFORE committing / opening the Draft PR)**: if `REVIEW.md` (from this feature's review rounds) contains any `LESSON:` or `RATCHET:` lines from structural `REJECT`s:
     1. If the entry lacks concrete evidence or is already prevented deterministically by a new test, lint rule, or typecheck added during `neon-fix`, **do not add prose**.
     2. **1st hit** (not yet locked by test/lint): append 1 compact line (`- YYYY-MM-DD: <cue> -> <lesson> (evidence: <file:line or check>)`, `<= 160 chars`) to `docs/LESSONS.md` (create if missing), enforcing a **hard cap of `<= 25 active lines` and `<= 4 KB`** (FIFO rotate oldest lines out when full) so it is PR-reviewed with zero token bloat and zero background hooks.
     3. **2nd hit** (cue/trap repeats an existing line in `docs/LESSONS.md` or `AGENTS.md`, or review emitted `RATCHET:`): **graduate it** into a ~1s automated test/lint/baseline-capped ratchet check and **delete the prose line** once the check is active. Never append duplicate warnings or shout louder in prose. If adding the check falls outside the current PR's `Files Touched`, note a `Follow-up` ratchet item and do not duplicate the prose line.
   - Update `README.md` if user-facing setup, usage, or API changed.
   - Add a **3-line changelog entry** in `CHANGELOG.md` (create if appropriate, or include in the PR body if the repo has no changelog).
   - Check new/changed UI strings for consistency.
3. **Commit, push & open Draft PR**:
   - Stage **explicit file paths** (never blind `git add .` / `git add -A`) and commit cleanly.
   - For multiline commit messages or PR bodies (especially in **Orca**), write to a file and pass `git commit -F <file>` / `gh pr create --body-file <file>` — never use heredocs (`<<`) or here-strings (`<<<`).
   - Push the branch and open a **draft PR** (`pull_request_create` with `draft: true`, or `gh pr create --draft`) including a **Merge-Danger Call** mapped to the 3 Undo-Cost levels (**`One-click undo`** — docs/tests/isolated reversible polish; **`Cleanup undo`** — shared helper/multi-file/non-breaking refactor needing follow-up cleanup; **`No undo`** — DB migration/destructive delete/billing/wallet/auth/security requiring T5 audit + explicit owner sign-off; plus blast radius), a concise **`What I didn't touch & why`** note, the pasted test output, and the 3-line changelog summary.
   - Link the PR to your harness: in **T3 Code**, call `link_pull_request` right away if created via `gh` (`pull_request_create` links automatically); in **Orca**, attach it to the worktree (`orca worktree set --worktree active --pr <number> --workspace-status completed --json` or `orca reference add <pr-url> --worktree active --json`).
   - Never merge or push directly to `main` unless explicitly asked.
4. **Post-PR optional follow-ups** (non-blocking — output after the Draft PR is opened; never modify files or reopen scope without approval):
   - **`IMPROVE`**: name the single step that caused the most friction/retries in this run and classify it first — if **mechanical** (banned API, fixed pattern, import/file-location rule), propose **1 deterministic check** (lint rule, pre-commit hook, or CI check) instead of bloating `AGENTS.md`; reserve **`AGENTS.md`** tweaks strictly for judgment calls (apply only if the user says yes). Mention `team/failures.jsonl` only when the opt-in `neon-eval` harness is active (or run `/learn` for durable cross-project habits).
   - **`ITERATE`** *(for new features)*: briefly list up to **3 high-impact ideas for v2** from a first-time user's perspective, ready if the user chooses to iterate next.
   - **`Next Prompts`** *(once PR/branch checks pass and you are ready to land)*:
     `Use neon-merge to merge this PR/branch into <base>, sync local checkout & tooling, and clean up the temporary worktree.`
