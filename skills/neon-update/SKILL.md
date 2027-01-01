---
name: neon-update
description: Check and update neonskill global or project targets together with bundled Antigravity companion accelerators (agy-fast compact profile and ripgrep). Use when the user asks to update neonskill, agy-fast, or ripgrep, or check for tool version drift.
---

# Neon Update (Unified Updater for `neonskill`, `agy-fast`, and `ripgrep`)

Keep `neonskill` targets and Antigravity companion accelerators (`agy-fast`, `ripgrep`) in sync without overwriting user settings or failing offline. Tier 2 uses **Gemini Helium · LOW/MEDIUM**. On quota exhaustion, use standalone Claude `sonnet` · `low` → Codex (`sol`/latest live) · `medium`. **Never** route Tier 2 to Neon or Carbon.

1. **Read-Only Check First (0 mutations):**
   - Run `neonskill update --check --json` (or `neon-update --check --json`).
   - Inspect target drift (`targets[].status`, `bundledVersion`, `upstreamVersion`), `accelerators.agyFast`, and `accelerators.ripgrep` (including `rulesProfile`).
   - Respect `NEONSKILL_NO_ACCELERATORS=1` and opt-out flags (`--no-agy-fast`, `--no-ripgrep`, `--no-accelerators`) when requested.

2. **Early-Exit When Up To Date:**
   - If `upToDate` is `true` across all requested targets and accelerators, stop immediately and report the checked versions (**0 mutations**).

3. **Safe Update Execution:**
   - When unsure or checking a custom target, preview first with `neonskill update --dry-run` (0 spawns/writes).
   - Run `neonskill update` (or `neon-update`; defaults to `--target all` for global targets, or pass `--target <t>` / `--project <dir>`).
   - Always keep safe companion defaults locked: `agy-fast` updates with `--rules-profile compact --swarm-rules off --auto-update off`.
   - Keep `neon-eval` opt-in (`0/1 plugins` unless `--with-eval-plugin` is explicitly requested or already managed).
   - **Safety boundaries:** never mutate dirty `--project` repos without user approval, never force-downgrade newer installs without `--force`, never auto-push git remotes, and treat offline/brew/git accelerator errors as non-fatal warnings with manual hints.

4. **Post-Update Verification:**
   - Paste concise results from:
     - `neonskill --check --target all`
     - `agy-fast doctor` (when `agy-fast` is installed and on `PATH`)
     - `rg --version`
     - `neonskill routing check`
   - Remind the user to open a new session/thread to load updated skills.
