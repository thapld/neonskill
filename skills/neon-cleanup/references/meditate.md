# Meditate Mode — Memory, Lessons & Skill Hygiene Audit

Keep always-on steering, memory, lessons, and local skills lean, accurate, and contradiction-free. Follow the same `neon-cleanup` discipline: **read-only audit → 3-bucket approval gate → checkpointed execution & verification**. **Never** make silent edits.

## When to Run

- Periodically every **2–4 weeks** on active repositories.
- After major milestones, migrations, or refactors that delete/rename files or retire models.
- Whenever the user asks to **"meditate"** or audit `AGENTS.md`, `DECISIONS.md`, `docs/LESSONS.md`, `HANDOFF.md`, `MEMORY.md`, or local `.agents/skills/`.

## Quality Bar — Subtract Before You Add

A rule, note, or lesson earns its tokens **only** if it satisfies at least one criterion:

1. **High-Signal:** Agents reliably get it wrong without this note (not generic advice or obvious repo structure).
2. **High-Frequency:** Applies across many tasks/sessions rather than a single one-off fix.
3. **High-Impact:** Protects against `cleanup` / `no-undo` / security / data-loss blast radius.

If a bullet fails all three, propose pruning or condensing it.

## Step 0 — Zero-Token Pre-Scan (Read-Only)

Run the deterministic, read-only scanner before spending model tokens reading files:

```bash
neonskill gate meditate --repo .
# optional:
neonskill gate meditate --repo . --json
neonskill gate meditate --repo . --strict   # exit 2 on hard budget breaches
```

The scanner checks budgets (`AGENTS.md` `> 60` lines or `> 8 KB` warn / `> 80` lines hard, `DECISIONS.md` `> 15 KB` or `> 60` lines warn / `> 20 KB` hard, `docs/LESSONS.md` `> 25` active bullets or `> 4 KB`, `HANDOFF.md` `> 10 KB` or `> 14` days stale), dead backticked repo paths (`stale_path`), repeated/near-duplicate or recurring lessons (`ratchet_candidate`), legacy pinned models (`stale_model`, skipping prohibitive/deprecation lines and historical `DECISIONS.md`), and duplicate steering (`NEON.md` + `AGENTS.md`).

## Early-Exit Gate

Stop immediately **without editing any files** if **all three** hold:

- `< 3` actionable findings (from pre-scan + quick review), **and**
- `0` contradictions across steering/decisions/skills, **and**
- `0` hard-stop budget breaches (`AGENTS.md > 80` lines or `DECISIONS.md > 20 KB`).

Report `"Clean — early exit"` with the pre-scan summary and exit.

## 4 Audit Lenses

When the Early-Exit Gate does not trigger, evaluate findings through all four lenses:

### (a) Prune
- Remove stale references to deleted files, renamed scripts, or retired CLI commands (`stale_path`).
- Rotate superseded/aged decisions via `neonskill gate archive-decisions` (never delete decision history).
- Archive or remove expired `HANDOFF.md` files (`> 14` days stale or already completed).
- Cut one-off prose, obsolete warnings, and rules that fail the Quality Bar.

### (b) Merge / Condense
- Deduplicate overlapping rules across `AGENTS.md`, `DECISIONS.md`, `docs/LESSONS.md`, `MEMORY.md` / `memory/*.md`, and local `.agents/skills/*/SKILL.md`.
- Merge `NEON.md` unique rules into `AGENTS.md` (single static source of truth, `≤ 60` lines) and propose retiring redundant `NEON.md`.
- Move multi-step procedures out of `AGENTS.md` into on-demand skills or `references/*.md`.

### (c) Contradiction Audit
- Check for conflicting instructions across `AGENTS.md`, `DECISIONS.md`, `docs/LESSONS.md`, and local `.agents/skills/*/SKILL.md` (e.g., conflicting test commands, formatting rules, or autonomy gates).
- Cross-check any pinned model IDs (`stale_model`) against `neonskill routing check` (do **not** flag historical entries in `DECISIONS.md`).
- **Rule:** **NEVER auto-resolve contradictions.** Present both sides with `file:line` citations in the **Ask / Keep** bucket and let the owner decide.

### (d) Ratchet Graduation Check
- Flag lessons hit `>= 2` times (`ratchet_candidate` / duplicate cues) or deterministically enforceable in `<= 1s`.
- Propose graduating each into a real lint rule, unit test, or hook — and **delete the prose line** once the check is active and green.

## Approval Gate, Execution & Verification

1. Present the findings using the `neon-cleanup` 3-bucket table (**Delete**, **Consolidate / Archive**, **Move / Graduate**, plus **Ask / Keep** for contradictions and ambiguous items).
2. Stop and wait for explicit owner approval before editing, archiving, moving, or deleting any file.
3. Create a safety checkpoint (cleanup branch/worktree or clean baseline commit), apply **only** approved actions, and run `<TEST_CMD>` (plus `neonskill gate meditate --repo .` and lint/typecheck if configured) with pasted output.

## Meditate Summary Template

```markdown
### Meditate Summary
- **Pre-Scan Status:** `clean` | `needs_meditate` (<N> findings, <H> hard breaches)
- **Pruned:** <count & paths, or none>
- **Merged / Condensed:** <count & paths, or none>
- **Contradictions Resolved:** <count & owner choices, or 0 (pending owner)>
- **Graduated to Ratchet:** <count & check names/paths, or none>
- **Lines / Bytes Saved:** <-X lines / -Y bytes across touched files>
```
