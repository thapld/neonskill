# SPEC — neonskill v3.0.0

**Grill Status:** Completed (4 questions answered)

## Goal

Ship `neonskill v3.0.0` with a zero-dependency Node.js (`>= 18` ESM) deterministic verification layer (`neonskill gate spec|diff|ship|install-hooks`), a resumable hybrid dual-driver orchestration engine (`neonskill run start|resume|status`), Soft Cross-Model Review routing, and persistent `F1..Fn` finding IDs with scope triage (`Fix now` / `Follow-up` / `Not a problem`).

## Codebase Map

- `bin/cli.mjs` — CLI entrypoint, target installer/updater/checker, doc printer, trust-harness
- `package.json` — package manifest, version, `files`, `scripts.test`
- `skills/neon-teamwork/references/model-routing.md` — 5-tier x 3-provider routing table
- `skills/neon-{plan,slice,review,fix,ship,init,teamwork}/SKILL.md` — workflow skills
- `agents/verifier.md` — read-only verifier agent definition
- `tests/{cli.test.mjs,skill-lint.mjs,test_eval_scripts.py}` — existing test suite
- `README.md`, `docs/{GUIDE,CHEATSHEET}.md` — user docs

Top 3 riskiest files:
1. `bin/cli.mjs:1` — legacy flag parsing must remain 100% backward-compatible when adding `gate` and `run`
2. `lib/gate.mjs` — shell execution boundary for repo commands and secret redaction (never print raw secrets)
3. `lib/runner.mjs` — atomic state persistence, finding ID stability, and 2-strike / maxRounds termination

## Locked Decisions

1. **Hybrid Dual-Driver**: `--driver direct|orca`, default `direct` (`agy`/`claude`/`codex` CLIs via `spawnSync` argv arrays), plus `--driver orca` (`orca orchestration worker-start` with `--worktree new-top-level` + `orca bot item set --status needs-you`).
2. **`gate ship` Default**: verify and print Draft PR Markdown body only; only run `git push` + `gh pr create --draft` when `--execute` is explicitly passed.
3. **Gate Config Precedence**: CLI flags > `.neonskill/gates.json` > `AGENTS.md` (`Commands` / `<TEST_CMD>`) > stack auto-detection (`package.json`, `Cargo.toml`, `go.mod`, `pom.xml`, `pyproject.toml`).
4. **Enforcement**: enforced by `neonskill run` + skills/coordinator, plus opt-in `neonskill gate install-hooks [--force]` (never clobber existing non-neonskill hooks without `--force`; back up to `.pre-neonskill.bak`).
5. **Soft Cross-Model Review**: prefer a different provider than the builder for `neon-review` / `@verifier`; if unavailable/disallowed, fall back cleanly to the current provider in a fresh context (preferring a different model/tier when available, else same model). Never hard-block solely because a second provider is unavailable.

## Files Touched

- `docs/specs/2026-12-24-neonskill-v30/SPEC.md` — Create
- `package.json` — Modify
- `lib/config.mjs` — Create
- `lib/spec-parser.mjs` — Create
- `lib/review-parser.mjs` — Create
- `lib/gate.mjs` — Create
- `lib/routing.mjs` — Create
- `lib/drivers.mjs` — Create
- `lib/runner.mjs` — Create
- `bin/cli.mjs` — Modify
- `skills/neon-teamwork/references/model-routing.md` — Modify
- `skills/neon-review/SKILL.md` — Modify
- `agents/verifier.md` — Modify
- `skills/neon-plan/SKILL.md` — Modify
- `skills/neon-slice/SKILL.md` — Modify
- `skills/neon-fix/SKILL.md` — Modify
- `skills/neon-ship/SKILL.md` — Modify
- `skills/neon-init/SKILL.md` — Modify
- `skills/neon-teamwork/SKILL.md` — Modify
- `README.md` — Modify
- `docs/GUIDE.md` — Modify
- `docs/CHEATSHEET.md` — Modify
- `tests/cli.test.mjs` — Modify
- `tests/gate.test.mjs` — Create
- `tests/runner.test.mjs` — Create

## Risks Ranked

1. **Secret leakage in scan output** — Mitigation: report `{ type, file, line }` only; never log matched secret substrings.
2. **Command injection via user paths/args** — Mitigation: use `execFileSync`/`spawnSync` argv arrays everywhere except explicit configured repo `formatCmd`/`lintCmd`/`testCmd`.
3. **Hook clobbering** — Mitigation: check `# neonskill-managed-hook` marker; refuse overwrite without `--force`; back up to `.pre-neonskill.bak`.
4. **Infinite fix loop / finding ID churn** — Mitigation: `nextFindingSeq` monotonic counter in run state, `maxRounds` cap (default 3), 2-strike identical-failure circuit breaker.
5. **Backward-compatibility break in `bin/cli.mjs`** — Mitigation: early dispatch on `args[0] === "gate" || args[0] === "run"` before legacy flag loop; keep all `cli.test.mjs` checks passing.

## Test Plan

Command: `npm test` (runs `tests/cli.test.mjs`, `tests/gate.test.mjs`, `tests/runner.test.mjs`, `tests/skill-lint.mjs`, `tests/test_eval_scripts.py`).

New tests:
- `tests/gate.test.mjs`: real temp git repos covering `config`, `spec-parser`, `review-parser`, `gate spec`, `gate diff` (allowlist, deletions, secret redaction, foreground test receipt, `--format`), `gate ship` (default dry PR body, stale/missing receipt re-check, open findings block, staged temp file block, follow-ups), `install-hooks` (refuse overwrite, `--force` backup, idempotent reinstall).
- `tests/runner.test.mjs`: `routing` (5-tier table, no Neon in Tiers 1–3, Soft Cross-Model fallback), `drivers` (`direct` argv construction + `orca` `new-top-level` + `needs-you`), `runner` (full lifecycle with Gate 1 & Gate 2 pause/resume, atomic 0600 state, persistent `F1..Fn` IDs, `follow_up` lockout, 2-strike circuit breaker, `maxRounds` cap).

## What We Will NOT Do

- Zero runtime npm dependencies (pure Node.js `>= 18` built-ins only).
- No merge to `main`, no push to `origin`, no global install/sync in this task.
- No live browser checks required (CLI/library only).
- Do not change existing `neon-eval` plugin hooks or `install.sh` behavior.

## Slices

- **Core Library (`lib/`)** — owns `lib/*.mjs`; MUST NOT TOUCH `plugins/`; DONE WHEN all modules export clean APIs with zero deps.
- **CLI & Packaging** — owns `bin/cli.mjs`, `package.json`; MUST NOT TOUCH existing install behavior; DONE WHEN `neonskill gate|run` work and legacy tests pass.
- **Skills & Docs** — owns listed `SKILL.md`, `agents/verifier.md`, `model-routing.md`, `README.md`, `docs/{GUIDE,CHEATSHEET}.md`; DONE WHEN `skill-lint.mjs` passes with 0 broken links.
- **Tests & Verification** — owns `tests/gate.test.mjs`, `tests/runner.test.mjs`; DONE WHEN `npm test` and `npm pack --dry-run` pass cleanly.
