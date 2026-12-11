# Autoresearch Loop Contract (`program.md`)

> **Opt-in scalar optimization only** (latency, bundle size, parser/scraper accuracy, prompt format rubric).
> Do **NOT** use for normal product features, architecture, DB migrations, or subjective UI work (`neon-plan` -> `neon-slice` / `neon-teamwork`).
> **Prefix-Cache Rule (`K2`):** Keep `program.md` **100% immutable** once the sprint starts. Store mutable strategy, Tabu list, and `near_miss` pairing notes in untracked, gitignored `strategy.md` so `git reset --hard HEAD~1` and prompt prefix caching never collide.

## Parameters
- **Goal**: `{{GOAL}}`
- **Mutable target file**: `{{TARGET}}` (ONLY this single file may be modified/committed during the loop)
- **Ratchet command**: `python3 ratchet.py --target {{TARGET}} --direction {{DIRECTION}} --timeout 60`
- **Direction**: `{{DIRECTION}}` (`lower` / `minimize` or `higher` / `maximize`)
- **Max rounds**: `{{ROUNDS}}` (default `15–50`)

## Pre-Flight (Run Once Before Round 1)
1. **Isolated branch**: Ensure you are on a dedicated child branch/worktree (`git checkout -b autoresearch/<tag>`). NEVER run on `main` or a shared integration branch (`ratchet.py` blocks resets on non-`autoresearch/` branches unless `--allow-branch` is explicitly passed). Keep `"stopHook": false` in `team/harness.json`.
2. **Untracked ledger, strategy & logs**: Ensure `results.tsv`, `strategy.md`, `run.log`, and (if overriding `--lock-file` inside the repo) `.eval.sha256` are in `.gitignore` so `git reset --hard HEAD~1` preserves failure, `strategy.md`, and `near_miss` memory without leaving dirty tracked files.
3. **Lock grader + ratchet & record SHA-256**:
   ```bash
   chmod 444 eval.py ratchet.py
   python3 ratchet.py --init-lock --baseline --runs 5 --target {{TARGET}} --direction {{DIRECTION}}
   ```
   - Hashes **both** `eval.py` and `ratchet.py` into `~/.cache/neonskill/locks/<repo-hash>.sha256` (outside the repo by default) and verifies neither has uncommitted edits against `HEAD`.
   - Measures the real **5-seed noise floor (`σ`)** on the untouched baseline (use `--runs 7` if noisy) and locks hardware/env. Kept wins MUST clear **`Δ > 1σ`**.
   - Keep `5–10` unseen validation cases in `../heldout/` **outside** the repo tree. Never read or tune against `../heldout/` during the loop.
4. **30-second deliberate-fail smoke test** (mandatory before `/goal` or headless loop):
   - Make 1 deliberately broken edit to `{{TARGET}}` → `git commit -am "smoke: deliberate break"` → run `python3 ratchet.py --target {{TARGET}} --direction {{DIRECTION}}`.
   - Confirm exit code **`96` (`GUARD FAIL`)** and automatic **`git reset --hard HEAD~1`** (with a recoverable `refs/autoresearch/backup-*` ref). Do not start the sprint until this gate proves it reverts cleanly.

## Per-Round Loop (Repeat Up to `{{ROUNDS}}`)
1. **Trace-driven diagnosis**: Read the latest `results.tsv` rows and `strategy.md` — feed `FAIL_TRACE` (<=240 chars) and `near_miss` (`0.4σ–1.0σ`) entries into your reasoning, never bare scalars alone. Form **one falsifiable hypothesis** not in the Tabu list.
2. **Scoped edit**: Edit **ONLY** `{{TARGET}}` (never commit `strategy.md` or modify `eval.py` / `ratchet.py`).
3. **Commit before eval**: `git commit -am "exp: <short hypothesis>"`.
4. **Run portable ratchet** (`python3 -I eval.py` isolated mode, strict `< 60s` timeout, verbose logs in `run.log`, 3-line stdout contract):
   ```bash
   python3 ratchet.py --target {{TARGET}} --direction {{DIRECTION}}
   ```
   - **Hard gates (auto-revert when safe + stop):** `99` (`TAMPERED`), `98` (`OUT OF SCOPE`), `97` (`TIMEOUT`), `96` (`GUARD FAIL`), `95` (`UNSAFE RESET` — refuses reset without touching working tree).
   - **Outcomes (exit `0`, logged to `results.tsv`):**
     - `keep`: `Δ > 1σ` (keeps commit; also honor Karpathy Simplicity Rule — equal metric with net deleted lines is a cleanup win, bloated hacks for trivial/noisy gains = discard).
     - `near_miss`: `0.4σ <= Δ <= 1.0σ` (auto-reverts commit; logged with `trace` so later rounds can pair two complementary `near_miss` edits).
     - `discard`: `Δ < 0.4σ` or regression (auto-reverts commit).

## Outer Bilevel Meta-Loop (Trigger: 5 Consecutive Misses)
After **5 consecutive non-`keep` rounds** (`discard` / `near_miss` / gate fail):
1. **Pause** constant/parameter tuning.
2. Read `results.tsv` + the recent 5 attempted hypotheses/diffs.
3. Extract the shared failed assumption into the **Tabu List** in untracked `strategy.md` (do not repeat it).
4. Pick ONE structural move:
   - **Combine two logged `near_miss` edits** that target independent bottlenecks, OR
   - Use **`/fork`** to test **ONE structural paradigm leap** (algorithm/data-structure/architecture shift).
5. Update **ONLY** untracked `strategy.md` (never edit `program.md` mid-sprint).

## 4 Silent Cache Killers (`K1`–`K4`), Drivers & Hard Stops
- **`K1` Eval > 5m**: breaks the 5-minute Gemini prefix cache TTL — keep rounds `15–45s` (`< 60s` hard timeout) and run full suites post-sprint.
- **`K2` Mutating top of prefix**: never edit `program.md` mid-sprint; write strategy updates only to untracked `strategy.md`.
- **`K3` Toggling `/effort` mid-session**: lock thinking effort at `high` (skip `xhigh` unless plateaued).
- **`K4` Mid-loop `/compact`**: wipes the 95% prefix cache — instead rotate every **15–20 rounds** via a `<= 15`-line `HANDOFF.md` (best commit, metric, `σ`, Tabu list, top `near_miss` pair, next 3 ideas) into a fresh session.
- **Loop drivers**:
  - Interactive: `/goal` with `program.md` + `strategy.md` + `ratchet.py`.
  - Headless single-turn: `agy -p --model gemini-4-neon-high --mode auto --output-format json "Execute next Autoresearch round per program.md and strategy.md using ratchet.py"`
- **Hard stops**: `{{ROUNDS}}` reached, **8 consecutive misses** after meta-loop intervention, or exit `99`/`98`/`95` tamper/scope/safety violation.
- **Post-sprint verification**: Run `python3 -I eval.py --cases ../heldout` on winner vs baseline, run Playwright `390px`/`1440px` visual acceptance check if UI-facing, and run a **Blind `@verifier` audit** (raw `git diff`, lock-file verification output, `run.log`, `../heldout/` output, screenshots — zero builder prose).
