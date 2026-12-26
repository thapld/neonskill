---
name: neon-merge
description: Safely merge an approved PR or verified feature branch into the target base branch, guard against dirty target worktrees, sync local checkout and tooling, and clean up temporary Orca/Git/T3 Code worktrees and branches. Use after neon-ship or when PR/branch checks are ready to land.
---

# Neon Merge (Merge + Local Sync + Worktree Cleanup)

Land a verified PR or feature branch cleanly following `AGENTS.md` (or `NEON.md`) autonomy gates. Tier 2 uses **Gemini Helium · LOW/MEDIUM**. On quota exhaustion, use latest live Codex → Claude `sonnet` · low/medium → Carbon (`gemini-4-carbon`) · low/medium. Never route Tier 2 to Neon. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Pre-flight Safety & Approval Gate** *(treat merge, push, and branch/worktree deletion as high-impact actions)*:
   - Inspect `git worktree list`, current branch, `git status --untracked-files=all`, and target `<base>` branch (default `main`/`master` or user-specified).
   - Check `REVIEW.md` if present: **stop** if unresolved Severity 1–2 findings remain unless the user explicitly overrides.
   - If a GitHub PR exists for the branch, inspect its state, draft status, and checks first:
     `gh pr view --json state,isDraft,mergeStateStatus,statusCheckRollup`
     If `isDraft` is `true`, ask for user confirmation within the Approval Gate below and run `gh pr ready <pr>` before merging.
   - **Dirty target-worktree guard**: inspect `git -C <main_worktree> status --untracked-files=all` **before** merging or pulling into the owner's main checkout:
     - If `<main_worktree>` has uncommitted edits **overlapping** files touched by `<branch>`, **STOP and ask** — never run `git reset --hard` or overwrite uncommitted local edits.
     - If `<main_worktree>` has only non-overlapping local changes (or is clean), use `git merge-tree --write-tree <base> <branch>` (when supported by git) to confirm a conflict-free merge before touching `<main_worktree>`.
   - **Approval gate**: confirm with the user before running remote actions (`gh pr merge`, `git push`) or deleting branches/worktrees, unless the user explicitly asked for the full merge + sync + cleanup in their prompt.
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
4. **Safe Worktree & Branch Cleanup**:
   - Execute cleanup commands from `<main_worktree>` — never stay inside a deleted worktree directory.
   - First verify every commit on `<branch>` is reachable from `<base>` (or confirmed merged via PR squash):
     `git -C <main_worktree> merge-base --is-ancestor <branch> <base>`
     **NEVER** force-delete (`git branch -D` or `--force`) unmerged work unless the user explicitly instructs you to discard it.
   - **In Orca** *(resolve `ORCA` as `${ORCA_CLI_COMMAND:-orca}` or `orca-dev`/`orca-ide`/`orca` per `neon-teamwork`)*:
     - Release any settled worker terminal if applicable: `ORCA orchestration worker-release --dispatch <id>`.
     - Remove the temporary Orca worktree using its explicit selector:
       `ORCA worktree rm --worktree "id:<repoId>::<worktreePath>" --delete-branch --json`
       Pass `--delete-branch` **ONLY** when the worktree holds the feature `<branch>` — **NEVER** when it holds `<base>`/`main` (and omit self-removal if running inside that same active worker session; hand the exact selector to the coordinator to remove after `worker_done`).
   - **In plain Git / T3 Code**:
     - `git -C <main_worktree> worktree remove <worktree_path>`
     - `git -C <main_worktree> branch -d <branch>` (or delete remote branch `git push origin --delete <branch>` only if requested and not already auto-deleted)
     - `git -C <main_worktree> worktree prune`
5. **Return Proof**:
   - Report the merged commit SHA and PR state (if applicable), whether remote `<base>` was pushed, local tooling/sync check output, and `git -C <main_worktree> worktree list` confirming the temporary worktree is removed.
