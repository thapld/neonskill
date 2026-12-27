# Fresh-Eyes Spec Audit (`SPEC_AUDIT.md`) — Reference (`neon-plan` Step 5.5)

*Inspired by [Google's Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) (Apache-2.0).*

Pre-implementation cold-read check that catches ambiguity, hidden design gaps, and stale repo references in `<SPEC_PATH>` before workers write code.

## 1. Trigger Policy

- **Default ON**: when `<SPEC_PATH>` schedules `neon-teamwork` / `/swarm` parallel execution OR touches high-risk domains (`auth`, `billing`, `migrations`, `concurrency`).
- **Opt-in**: for all other specs, run only when requested by the user so the 80–90% fast path remains single-pass.

## 2. Fresh-Context Subagent Isolation & Fallback

Spawn **1 read-only fresh-context subagent** (never 2 separate goldfish auditors):
- **Allowed inputs (worker baseline ONLY)**: `AGENTS.md` (only read legacy `NEON.md` if `AGENTS.md` is missing or explicitly delegates to it — never load both redundantly), `DECISIONS.md` (if `> 15 KB` or `> 60` lines, read ONLY the **last 60 lines** + targeted `rg`/`grep` for this feature's keywords), `<SPEC_PATH>`, existing `Modify` / `Delete` paths listed in `Files Touched`, and relevant test/build configuration files.
- **Zero planner history**: pass **no** planner conversation history, rationale, grilled Q&A transcripts, or prose summary of intent.
- **Host-instruction boundary note**: harnesses such as Codex CLI or `agy` automatically load repository/global instruction files (`AGENTS.md`, `GEMINI.md`) into fresh subagents. This is acceptable because implementing workers receive the same baseline; the isolation boundary is **planner-conversation isolation**, not absolute zero-context.
- **Runtime fallback**: if the host environment lacks a fresh-context subagent tool (for example, standalone Antigravity IDE chat without subagent spawning), skip the audit cleanly and report `Spec audit: NOT RUN (no fresh-context subagent)` at Step 6. **Never** run the audit inside the same planner thread and label it Fresh-Eyes.
- **Cross-model auditor routing**: for large (`> 15 KB` / multi-slice) or high-risk (`auth`, `billing`, `migrations`, `concurrency`) specs authored by Gemini, **prefer `Claude Fable` (`--agent claude --model fable --effort high`, currently `claude-fable-5-2`)** as the Fresh-Eyes auditor (falling back to `Claude Opus` / latest Codex / same-provider fresh context under Soft Cross-Model Review).

## 3. Six Audit Checks (`No chitchat`)

Instruct the subagent to stay terse and evaluate only these 6 checks:
1. **Paraphrase First**: Write 3–5 plain sentences explaining what `<SPEC_PATH>` builds and how its parts connect. If any section is too vague or contradictory to paraphrase, flag it as **Blocker**. Always surface this paraphrase to the user at Step 6 so the author can spot intent drift early.
2. **Zero-Decision Rule**: Verify each slice's 3-part brief (`owns`, `MUST NOT TOUCH`, `DONE WHEN`) gives an implementing worker everything needed without inventing architecture, API shapes, schemas, or error-handling choices.
3. **Codebase Grounding**: Confirm existing files, symbol names, and current behaviors referenced for `Modify` or `Delete` entries match the repository. Never flag proposed `Create` paths as missing-reference defects.
4. **Build & Test Coverage**: Confirm `<TEST_CMD>` and any build commands actually compile, bundle, or test the modules touched by the spec.
5. **Spec Size Budget (`≤ 25 KB` recommended / `≤ 40 KB` hard cap)**: Verify `<SPEC_PATH>` byte size (`wc -c <SPEC_PATH>`). Flag `> 40 KB` as a **Major** finding requiring splitting bulky code blocks, mock payloads, SQL/schema dumps, or per-slice reference matrices into sibling `<spec_dir>/` files before approval (and note `> 25 KB` as a Minor recommendation if easily trimmable).
6. **Grill Status**: Verify a 1-line `Grill Status:` field is present and valid near the top of `<SPEC_PATH>` (`Completed (<N> questions answered)` or `Skipped (<explicit user opt-out | trivial mechanical chore>)`). If a non-trivial feature/refactor spec skipped Grill without explicit user opt-out, flag as **Blocker** / **Major** (`ESCALATE` to the user at Step 6).

## 4. Output Format & Citation Rule

Instruct the read-only auditor to **return** this exact Markdown in its reply (the **planner** writes **`<spec_dir>/SPEC_AUDIT.md`**, already inside the spec directory allowlisted by `neon-review`, so the auditor remains strictly read-only):
```markdown
# Spec Audit: <SPEC_PATH>
## Grill Status
<Completed (<N> questions answered) | Skipped (<reason>) | MISSING/INVALID>
## Paraphrase
<3-5 plain sentences>
## Findings
1. [Blocker|Major|Minor] <issue> — Citation: <SPEC_PATH heading/quote or file:line | unverified>
```
Every **Blocker** or **Major** MUST carry a verifiable citation (`<SPEC_PATH>` heading/quote or `file:line`). Any claim without one must be tagged `unverified`, and the planner must verify it directly before accepting or rejecting.

## 5. Planner Triage & Hard Cap

- Triage each finding as: **`PROPOSE FIX`** (edit `<SPEC_PATH>`), **`CONTEST`** (supply checkable repo/spec evidence; never contest a comprehension gap without clarifying `<SPEC_PATH>`), or **`ESCALATE`** (surface architectural trade-offs to the user at Step 6).
- **Hard cap: max 1 re-audit** after applying fixes. If any **Blocker** remains after the 1 re-audit cap, it MUST be **`ESCALATE`**d to the user at Step 6 instead of proceeding silently.
