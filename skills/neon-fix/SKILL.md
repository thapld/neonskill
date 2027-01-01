---
name: neon-fix
description: Fix severity 1-2 review findings using test-first discipline without loosening tests, with a 2-strike plan-check & /boost escalation circuit breaker and a 3-round hard cap.
---

# Neon Review Fixer

Fix review findings following `AGENTS.md` (or `NEON.md`) rules. Tier 3 uses **Gemini Helium · MEDIUM/HIGH**. On quota exhaustion, use standalone Claude `sonnet` · `high` → Codex (`sol`/latest live) · `high`. **Never** use `flash_lite`, `gemini-4-neon`, or `gemini-4-carbon` on Tier 3. **Follow-up fix & delta re-review rounds after a T5 Carbon security pass MUST use `gemini-helium` (fix) + `gemini-4-neon · HIGH` (delta re-verification) — NEVER re-invoke `gemini-4-carbon` (`<= 1` Carbon run/PR, no `R1 -> R2 -> R3` loops).** Escalate to Tier 5 or `/boost` only after two genuine failed attempts. Tier 5 Security Audit prefers `claude:fable` · `high` (`< 90%` weekly) first, then `gemini-4-carbon` · `high` (max); Hard Escalation uses `opus` · `xhigh`, Neon · `xhigh`, or Codex · `xhigh`. See `neon-teamwork` (`references/model-routing.md`) for `available ∩ allowed` latest-in-family routing.

1. **Scope**:
   - **Smart Read (`AGENTS.md` / `NEON.md` & `DECISIONS.md`)**: Read `AGENTS.md` (only read legacy `NEON.md` if `AGENTS.md` is missing or explicitly delegates to it — never load both redundantly). For `DECISIONS.md`: if `> 15 KB` or `> 60` lines, read ONLY the **last 60 lines** + targeted `rg`/`grep` for this feature/slice's keywords (never burn tokens re-reading stale historical entries; hard cap is `20 KB` — never touch unrelated archive files in `neon-fix` unless requested).
   - Read findings from **`REVIEW.md`** at the current worktree root when findings are not pasted directly in chat, and resolve `<SPEC_PATH>` from `REVIEW.md` (or standard spec paths: explicit path, else active/most recent `docs/specs/*/SPEC.md` or `.scratch/specs/*/SPEC.md`, falling back to legacy root `SPEC.md`; ask if ambiguous) for the 2-strike spec check.
   - Fix **open `Fix now` / Severity 1–2** findings only (`F1..Fn` IDs kept stable). Respect **`Follow-up`** and **`Not a problem`** locks — never reopen them during fix rounds. Ignore severity 3 unless explicitly requested.
2. **Test-first fix loop**:
   - For each severity 1–2 finding:
     1. Write a failing test that reproduces `repro`.
     2. Implement the minimal, complete fix (no `TODO`s, no stubs).
     3. **Never loosen, skip, or delete an existing valid test** to make `<TEST_CMD>` pass.
     4. Re-run `<TEST_CMD>` in the worktree and verify all tests pass.
   - **Sibling-bug sweep**: after fixing a Severity 1–2 root cause, run a targeted `rg`/`grep` across sibling modules for the same defect pattern. Fix matches inside `Files Touched` / owned paths (test-first) in the same round; for matches **outside** `Files Touched` (or touching Never-Touch / Autonomy Gates), never edit silently — either report their exact `file:line` as follow-up findings in Return, or sync `Files Touched` + `DECISIONS.md` (Step 4) only when required to prevent regression of this feature.
   - **Ratchet graduation (`RATCHET:` / 2nd hit)**: when fixing a `RATCHET:` or repeated-lesson finding (2nd hit), add a fast (~1s) deterministic test, lint rule, or baseline-capped ratchet check (caps existing legacy debt so old code does not block while any new violation fails immediately), and **delete the now-redundant prose line** from `docs/LESSONS.md` or `AGENTS.md`.
3. **Brief Rewrite, Plan-Check, `/boost` Escalation & Hard Cap**:
   - **Brief Rewrite ("Prompt Enhancer" before Round 2 or Round 3)**: *"Rewrite the brief between rounds — rerunning the same prompt pays twice for the same mistake."* Before starting Round 2 or Round 3 (after a failed test or remaining Severity 1–2 findings in `REVIEW.md`), synthesize a tighter, narrower fix brief around this crisp 5-line feedback block:
     - `FAILED`: failing test / `REVIEW.md` finding # + exact `file:line`
     - `EXPECTED`: target behavior from `<SPEC_PATH>` / test
     - `SAW`: exact observed error / wrong behavior
     - `FENCE`: `owns` + strict `MUST NOT TOUCH` (including any frozen green slices) & `DONE WHEN`
     - `DEAD ENDS`: ruled-out prior hypothesis / failed attempt
     *(Keep it lightweight: tighten inline as coordinator/fixer; optionally delegate brief distillation to `Helium` only for large multi-file failure logs — never add ceremony for trivial fixes.)*
   - **Deep Debugging ("Measure before you theorize")**: For stubborn performance or environment-specific findings, measure and table each stage's timing (including OS, disk, mount, DNS, and CPU layers) before theorizing or patching (*"if you did not measure it, say 'not measured'"*).
   - **2-strike circuit breaker**: If the **same `SAW` repeats twice** (the loop stopped learning), a finding oscillates between 2 approaches, or it involves a hard bug (race condition, algorithmic flaw, deep state bug), **stop patching lines** (never adjust `temperature`):
     1. Step back and check whether `<SPEC_PATH>` or the slice design has a broken assumption.
     2. Output a ready-to-paste Antigravity `/boost` command so the user can trigger the deep implement → challenge → fix → re-verify loop:
        `/boost Fix finding #<id> at <file:line>; repro: <repro>; verify with <TEST_CMD>`
   - **Hard cap**: Maximum **3 review/fix rounds**. If severity 1–2 issues remain after round 3 (or require a `<SPEC_PATH>` redesign), stop, report `what failed` + `next fix` to the user (and let the main thread/coordinator log it in `HANDOFF.md`).
4. **Allowlist sync (every round, before Return)**: fixes often need a file the slice never listed — that drift alone can fail the next review round.
   - Run `neonskill gate diff --spec <SPEC_PATH>` (or `node scripts/check-allowlist.mjs --spec <SPEC_PATH>` when shipped by the repo); otherwise compare the union of `git diff --name-only <base>...HEAD`, `git diff --name-only`, `git diff --name-only --cached`, and `git ls-files --others --exclude-standard` against `<SPEC_PATH>` `Files Touched`.
   - For each path a fix legitimately needed: add it to `Files Touched` under the owning slice with its explicit `Create` / `Modify` / `Delete` tag in canonical format (`` - `path/to/file` — Create|Modify|Delete ``, keeping the path as the first backtick token) **and** append one `DECISIONS.md` line (`- YYYY-MM-DD: Approved allowlist widening for <path> — <finding #, why>`) in the **same round**. Revert anything the fix did not need.
   - If the path is a Never-Touch path or crosses an `AGENTS.md` Autonomy Gate (schema/migrations, secrets/auth/payment/DRM keys, lockfiles unless scoped), **stop and ask** instead of widening.
   - Re-run until clean.
5. **Return**:
   - Map each `REVIEW.md` finding # → fix (`file:line` + test added) and paste **actual test output** (at least the last 20 lines), plus the allowlist check output from step 4.
   - Always include a concise **`Next Prompts`** block populated with real `<SPEC_PATH>` and `<TEST_CMD>`:
     - **Re-verify fixes** *(in a **fresh `Gemini 4 Neon · HIGH`** thread, or allowlisted fallback **`Claude Opus`** / Codex `sol`/`astra`/latest · **`HIGH`**; overwrites `REVIEW.md` — **NEVER** a 2nd `gemini-4-carbon` run)*:
       `Use neon-review to re-verify fixes against REVIEW.md, <SPEC_PATH>, and DECISIONS.md (verify with <TEST_CMD>).`
     - **If 2-strike circuit breaker hit**: output `/boost Fix finding #<id> at <file:line>; repro: <repro>; verify with <TEST_CMD>`.
     - **If round 3 ends with remaining severity 1–2 issues**: recommend `Use neon-handoff to save state and blockers into HANDOFF.md, then revisit <SPEC_PATH> with neon-plan.`
