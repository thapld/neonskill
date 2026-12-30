---
name: neon-merge
description: Safely merge an approved PR or verified feature branch into the target base branch, guard against dirty target worktrees, sync local checkout and tooling, and clean up temporary Orca/Git/T3 Code worktrees and branches. Use after neon-ship or when PR/branch checks are ready to land.
---

# Neon Merge (Merge + Local Sync + Worktree Cleanup)

Land a verified PR or feature branch cleanly following `AGENTS.md` (or `NEON.md`) autonomy gates. Tier 2 uses **Gemini Helium · LOW/MEDIUM**. On quota exhaustion, use standalone Claude `sonnet` · `low` → Codex (`sol`/latest live) · `medium`. **Never** route Tier 2 to Neon or Carbon. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Pre-flight Safety & Approval Gate** *(split high-impact actions from routine zero-data-loss post-merge cleanup)*:
   - Inspect `git worktree list`, current branch, `git status --untracked-files=all`, and target `<base>` branch (default `main`/`master` or user-specified).
   - Check `REVIEW.md` if present: **stop** if unresolved Severity 1–2 findings remain unless the user explicitly overrides.
   - If a GitHub PR exists for the branch, inspect its state, draft status, and checks first:
     `gh pr view --json state,isDraft,mergeStateStatus,statusCheckRollup`
     If `isDraft` is `true`, ask for user confirmation within the Approval Gate below and run `gh pr ready <pr>` before merging.
   - **Dirty target-worktree guard**: inspect `git -C <main_worktree> status --untracked-files=all` **before** merging or pulling into the owner's main checkout:
     - If `<main_worktree>` has uncommitted edits **overlapping** files touched by `<branch>`, **STOP and ask** — never run `git reset --hard` or overwrite uncommitted local edits.
     - If `<main_worktree>` has only non-overlapping local changes (or is clean), use `git merge-tree --write-tree <base> <branch>` (when supported by git) to confirm a conflict-free merge before touching `<main_worktree>`.
   - **Approval gate**:
     - **Require confirmation for:** remote actions (`gh pr merge`, `git push`) and **force-deleting unmerged branches or dirty/user-created worktrees** (`git branch -D` / `--force`), unless explicitly approved in the prompt.
     - **Default AUTOMATIC (no second confirmation needed once merge into `<base>` is approved and green):** removing the temporary feature worktree and its merged local branch as soon as all 4 safety checks pass:
       1. Target is a temporary feature worktree (NOT `<main_worktree>` and NOT a manually created user worktree kept intentionally).
       2. Verified merged: `git -C <main_worktree> merge-base --is-ancestor <branch> <base>` succeeds (or GitHub PR state is `MERGED`).
       3. Clean working tree: `git -C <worktreePath> status --porcelain` is empty.
       4. Active worker terminal settled/released (`worker-release`).
2. **Merge Execution (GitHub PR or Local Git)**:
   - Clean ephemeral untracked workflow state (`REVIEW.md`, `HANDOFF.md`) and exclude (never stage) `.scratch/` — only delete non-spec scratch files outside `.scratch/specs/` after confirming — so no stray files remain.
   - **GitHub PR path** *(merging an approved PR)*:
     - If the PR is still a draft (`isDraft: true`), run `gh pr ready <pr>` first (with user confirmation).
     - Run `gh pr merge <pr> --squash` (or `--merge` / `--rebase` per repo convention). **Omit `--delete-branch`** while another worktree still holds `<branch>` (clean the local branch and worktree cleanly in Step 4).
     - Update local `<base>` in `<main_worktree>` (`git -C <main_worktree> pull --ff-only origin <base>`) if `<main_worktree>` is clean or non-overlapping.
   - **Local git merge path** *(merging without GitHub PR)*:
     - Merge `<branch>` onto `<base>` from `<main_worktree>`: prefer `git -C <main_worktree> merge --ff-only <branch>` when linear; otherwise `git -C <main_worktree> merge --no-edit <branch>`.
     - If a non-fast-forward merge touched code, run `<TEST_CMD>` in `<main_worktree>` and verify it passes before pushing.
     - Push `<base>` (`git -C <main_worktree> push origin <base>`) **only** when requested/approved.
3. **Sync Local Checkout & Tooling**:
   - Confirm `<main_worktree>` is on the merged commit and clean (`git -C <main_worktree> log -n 2 --oneline`, `git -C <main_worktree> status --short`).
   - Run applicable local tooling/skill sync steps:
     - If `AGENTS.md` or the repo defines a local install/sync command (e.g., `neonskill` itself: `node bin/cli.mjs --update --target all && node bin/cli.mjs --check`), run it and verify clean output.
     - If the repo uses project-local `.agents/` (`.agents/skills/.neonskill.json` present) and global `neonskill` is newer or out of sync, offer/run `--update --project .` as appropriate.
     - If dependency manifests or lockfiles changed in the merge, run or note the repo's deterministic dependency/build sync step (e.g., `npm install`, `npm run build`) when covered by `AGENTS.md`.
4. **Safe Worktree & Branch Cleanup** *(automatic once the 4 safety checks in Step 1 pass)*:
   - First verify every commit on `<branch>` is reachable from `<base>` (or confirmed merged via PR squash):
     `git -C <main_worktree> merge-base --is-ancestor <branch> <base>`
     **NEVER** force-delete (`git branch -D` or `--force`) unmerged work or dirty/user-created worktrees unless the user explicitly instructs you to discard them.
   - **Direct path** *(running from `<main_worktree>` or Coordinator — never stay inside a deleted worktree directory)*:
     - **In Orca** *(resolve `ORCA` as `${ORCA_CLI_COMMAND:-orca}` or `orca-dev`/`orca-ide`/`orca` per `neon-teamwork`)*:
       - Release any settled worker terminal if applicable: `ORCA orchestration worker-release --dispatch <id>`.
       - **MUST** remove the temporary Orca worktree using its explicit selector:
         `ORCA worktree rm --worktree 'id:<repoId>::<worktreePath>' --delete-branch --json`
         Pass `--delete-branch` **ONLY** when the worktree holds the feature `<branch>` — **NEVER** when it holds `<base>`/`main`.
     - **In plain Git / T3 Code**:
       - `git -C <main_worktree> worktree remove <worktree_path>`
       - `git -C <main_worktree> branch -d <branch>` (or delete remote branch `git push origin --delete <branch>` only if requested and not already auto-deleted)
       - `git -C <main_worktree> worktree prune`
     - Do **NOT** consider the merge complete while a merged temporary worktree remains.
   - **Self-session worker path** *(running inside the temporary worktree itself, where self-removal is unsafe)*:
     - Omit self-removal and **MUST** emit a structured line in `worker_done`:
       `PENDING_WORKTREE_CLEANUP: id:<repoId>::<worktreePath>`
     - The **Coordinator MUST execute** `ORCA orchestration worker-release --dispatch <id>` followed by `ORCA worktree rm --worktree 'id:<repoId>::<worktreePath>' --delete-branch --json` **immediately upon `worker_done`, before calling `orca bot item done`**.
5. **Return Proof**:
   - Report the merged commit SHA and PR state (if applicable), whether remote `<base>` was pushed, local tooling/sync check output, and:
     - **Direct path:** paste `git -C <main_worktree> worktree list` confirming the temporary worktree is removed.
     - **Self-session worker path:** include `PENDING_WORKTREE_CLEANUP: id:<repoId>::<worktreePath>` so the coordinator executes cleanup immediately.
