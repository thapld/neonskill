# Autoresearch Loop Contract (`program.md`)

> **Opt-in scalar optimization only** (latency, bundle size, parser/scraper accuracy, prompt format rubric).
> Do **NOT** use for normal product features, architecture, DB migrations, or subjective UI work (`neon-plan` -> `neon-slice` / `neon-teamwork`).

## Parameters
- **Goal**: `{{GOAL}}`
- **Mutable target file(s)**: `{{TARGET}}` (ONLY these files may be modified during the loop)
- **Eval command**: `{{EVAL_CMD}}` (strict `< 60s` timeout; outputs `metric: <float>`)
- **Direction**: `{{DIRECTION}}` (`minimize` or `maximize`)
- **Max rounds**: `{{ROUNDS}}` (default `15–50`)

## Pre-Flight (Run Once Before Round 1)
1. **Isolated branch**: Ensure you are on a dedicated child branch/worktree (`git checkout -b autoresearch/<tag>`). NEVER run on `main` or a shared integration branch.
2. **Untracked ledger & logs**: Ensure `results.tsv`, `run.log`, and `.eval.sha256` are ignored in `.gitignore` (or kept untracked) so `git reset --hard HEAD~1` never erases experiment history.
3. **Anti-cheat grader lock**:
   ```bash
   chmod 444 eval.py && shasum -a 256 eval.py > .eval.sha256
   ```
   Keep `5–10` unseen held-out cases in `../heldout/` outside the repo tree. Do NOT read or tune against `../heldout/` during the loop.
4. **Baseline**: Run `{{EVAL_CMD}} > run.log 2>&1` and `grep "^metric:\|^secondary:" run.log`. Record `baseline` as row 1 in `results.tsv`.

## Per-Round Loop (Repeat Up to `{{ROUNDS}}`)
1. Form **one falsifiable hypothesis** from `results.tsv` and prior kept code.
2. Edit **ONLY** `{{TARGET}}`.
3. Commit before running: `git commit -am "exp: <short hypothesis>"`.
4. Run eval with strict `< 60s` timeout and log redirection (never flood context with full logs):
   ```bash
   {{EVAL_CMD}} > run.log 2>&1
   grep "^metric:\|^secondary:" run.log
   ```
5. **Anti-cheat verification before keeping**:
   - Run `shasum -a 256 -c .eval.sha256` (must pass).
   - Run `git diff --name-only HEAD~1` (must touch ONLY `{{TARGET}}`).
   - If grader was unlocked/modified or unauthorized files changed: `git reset --hard HEAD~1` and **STOP immediately**.
6. **Ratchet & Karpathy Simplicity Rule**:
   - **Keep** if `metric` improves strictly beyond the noise floor in `{{DIRECTION}}`, OR if `metric` is equal while deleting net lines / simplifying `{{TARGET}}`.
   - **Discard** (`git reset --hard HEAD~1`) if `metric` regresses, stays flat/noisy with added complexity, or crashes.
7. Append one tab-separated row to `results.tsv`:
   `<7-char-sha>\t<metric>\t<sec>\t<keep|discard|crash>\t<short hypothesis>`

## Cache TTL, Session Rotation & Hard Stops
- **5-minute cache TTL discipline**: Keep `program.md`, `eval.py`, and thinking level (`HIGH`; skip `xhigh` unless plateaued) fixed during a run.
- **Do NOT run `/compact` mid-loop** — compaction wipes the 95% prefix cache. Instead, rotate cleanly every **15–20 rounds**: write a `<= 15`-line `HANDOFF.md` (best commit, current metric, ruled-out dead ends, next 3 ideas) and start a fresh session.
- **Hard Stop** when ANY condition triggers:
  - `{{ROUNDS}}` reached,
  - **8 consecutive `discard`/`crash` rounds**,
  - Grader checksum fails or unauthorized files changed.
- **Final Held-out Check**: Once stopped, run `eval.py` against `../heldout/` on the winning commit (and baseline) to verify zero overfitting before proposing merge/PR.
