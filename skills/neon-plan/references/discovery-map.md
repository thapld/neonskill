# Discovery Map (`Fog of war`) — Pre-Spec Guide (`neon-plan`)

Optional multi-session pre-spec mode for `neon-plan` when the route to `SPEC.md` is not clear in a single planning session.

> **Fast-path rule:** Keep the standard 1-session `Explore → Adaptive Grill → DECISIONS.md → SPEC.md` flow for 80–90% of tasks. Activate **Discovery Map (`MAP.md`)** only when:
> 1. The user explicitly asks for `Discovery Map`, `Fog of war`, or multi-session discovery, **or**
> 2. `Explore & map` / `Adaptive Grill` reveals the route to `SPEC.md` cannot fit in one session (major interdependent unknowns, missing external docs/data, or UI/UX behavior needing a `prototype` before deciding).

---

## 1. How `deep-research` → `MAP.md` → `SPEC.md` Compose

Keep each layer crisp with **zero duplicated prose**:

| Stage | Artifact | Role |
| :--- | :--- | :--- |
| **Optional external evidence** | Research note / summary (`deep-research` or `research`) | Gathers external primary-source docs, API constraints, or codebase evidence |
| **Multi-session discovery** | `MAP.md` + `DECISIONS.md` | Low-res index of what is known, what is sharp right now (`Frontier`), what is still foggy (`Fog of war`), and locked decisions (`DECISIONS.md`) |
| **Execution blueprint** | `SPEC.md` (`neon-plan` Steps 4–6) | Collapsed, slice-ready implementation plan with `Files Touched`, `Test Plan`, `Execution Mode`, and `Command Runbook` |

- `MAP.md` stores **1-line gists + pointers** to `DECISIONS.md` or research notes — never copy full research reports or decision rationales into `MAP.md`.
- `SPEC.md` stores the final execution contract — never copy `MAP.md`'s resolved fog history into `SPEC.md`.

---

## 2. Mechanism A — Low-Res Index Map (`MAP.md`) & `Fog of war`

Write `MAP.md` alongside the eventual `SPEC.md` path:
- `docs/specs/<YYYY-MM-DD-slug>/MAP.md` (when specs are versioned in git), **or**
- `.scratch/specs/<YYYY-MM-DD-slug>/MAP.md` (when `AGENTS.md` / `.gitignore` keeps specs out of git).

### `MAP.md` Template

```markdown
# Discovery Map: <Epic or Milestone Title>

## Destination
<1–2 lines describing one bounded epic/milestone — NEVER "build entire V1".>

## Notes
- **Lock: Plan, don't do.** Discovery/planning only — do NOT write production code or override this lock without explicit human confirmation.
- <Domain constraints, standing repo rules, or environment notes.>

## Decisions so far
- <1-line gist> — see `DECISIONS.md` (`YYYY-MM-DD`) / `<evidence path>`

## Frontier
- [grilling] <Sharp 1–4 choice decision ready for the user right now>
- [research] <Sharp codebase/API/doc question to investigate right now>
- [prototype] <Cheap throwaway stub/spike to validate UX or behavior before deciding>
- [task] <Manual decision-unblocker ONLY, e.g. sandbox credentials, access, or inspecting real data shape>

## Blocked
- [ ] <Sharp question already known now> *(blocked by: <Frontier item>)*

## Not yet specified (Fog of war)
- <Coarse unsharp area held back until earlier blockers clear — NEVER pre-sliced into speculative tasks>

## Out of scope
- <Closed boundary — items here never graduate into Frontier or SPEC.md>
```

### Sharpness Test ("Fog vs Frontier")

Promote an area into `## Frontier` (or `## Blocked` if waiting on a prerequisite) **ONLY** when it can be phrased sharply *right now*:
- **Sharp (`Frontier` / `Blocked`)**: has a concrete question, a specific `[research]` target, a testable throwaway `[prototype]`, or a specific manual `[task]` unblocker.
- **Foggy (`Not yet specified`)**: depends on unresolved upstream choices such that phrasing subtasks now would require guessing. Keep it as a coarse bullet in `Not yet specified (Fog of war)` and **do NOT pre-slice it into speculative tasks**.
- **Closed (`Out of scope`)**: explicitly cut; **never graduate** into `Frontier` or `SPEC.md` unless the user explicitly reopens scope.

---

## 3. Mechanism B — Multi-Session "Clear the Fog" Loop

Run **1 focused `Frontier` item per session** (or stop cleanly with `neon-handoff` pointing to `<MAP_PATH>`):

1. Read `AGENTS.md` (or `NEON.md`), `DECISIONS.md`, and `MAP.md`.
2. Pick **one** sharp item from `## Frontier`:
   - **`[grilling]`**: ask 1–4 sharp, plain-language choices (`ask_question` with `(Recommended)` first, `orca bot item set --status needs-you` if in Orca bot context, or concise numbered choices in chat).
   - **`[research]`**: gather evidence via read-only inspection or `research` / `deep-research`. *Exception:* independent `[research]` items may fan out in parallel **read-only** or on throwaway research branches **without PRs**, returning concise evidence pointers.
   - **`[prototype]`**: build a cheap **throwaway** stub/spike (via `prototype` skill if available, or an isolated `$TMPDIR` / throwaway spike branch — **never** merged as production code) to verify UX, layout, or feasibility before locking a decision.
   - **`[task]`**: track or request a manual decision-unblocker (e.g., sandbox credentials, access provisioning, inspecting real data shape).
3. Record any locked outcome in `DECISIONS.md` (`- YYYY-MM-DD: <decision> — <why>`) and add a **1-line gist + pointer** under `## Decisions so far` in `MAP.md`.
4. Re-run the **Sharpness Test**: graduate newly unblocked `## Blocked` items and newly sharpened `## Not yet specified (Fog of war)` areas into `## Frontier` (or `## Blocked`). Keep remaining fog coarse.

### Optional Orca Items Integration

When running inside an **Orca** bot chat / `orca` CLI environment with item tracking (otherwise skip and use `ask_question` or plain chat):
- Keep `MAP.md` as the low-res repo index and `DECISIONS.md` as the durable decision log; use Orca Items to track multi-session discovery and surface HITL `[grilling]` / `[task]` gates cleanly to the owner:
  - Create/track the discovery item:
    ```sh
    orca bot item add --title "<epic discovery topic>" --description "<1-2 line Destination>" --done-means "Frontier and Fog of war cleared into SPEC.md" --status in-progress --json
    ```
  - Surface a HITL `[grilling]` gate (`--ask` must be one line under 140 characters ending in `?`; `1–4` crisp choices per turn):
    ```sh
    orca bot item set <id> --expected-version <v> --status needs-you --comment "<brief context from MAP/research>" --ask "<sharp question?>" --option "<Recommended label> | <why>" --option "<Alternative label> | <why>" --recommended 1 --json
    ```
  - Record the owner's reply in `DECISIONS.md` + `MAP.md` `## Decisions so far`, and close the item once `SPEC.md` is collapsed (`orca bot item done <id>`).

---

## 4. Hard Guardrails Against Known Failure Modes

1. **Strict "Plan, don't do" enforcement**:
   - `[task]` is **ONLY** for manual decision-unblockers (sandbox credentials, access provisioning, inspecting real data shape) — **NEVER** for building product features or production slices.
   - The agent **MUST NOT** write execution overrides or *"start implementing"* permissions into `MAP.md` `## Notes` without explicit human confirmation.
2. **Concise plain-language grilling**:
   - Limit each `[grilling]` turn to **1–4 sharp choices** in plain language with `(Recommended)` first — avoid multi-paragraph question walls.
3. **Bounded `Destination` & zero speculative fog-slicing**:
   - Never set `Destination` to *"build entire V1"*, and never pre-slice `Not yet specified (Fog of war)` into speculative subtasks.
4. **Low-res index discipline**:
   - Keep `MAP.md` short (1-line pointers only); store durable decisions in `DECISIONS.md` and full evidence in dedicated research notes.

---

## 5. Exit Gate → Collapse into `SPEC.md`

Trigger the collapse when **`## Frontier`, `## Blocked`, and `## Not yet specified (Fog of war)` are empty** — or when the user explicitly confirms the remaining route is clear enough to plan:

1. Verify all locked decisions are captured in `DECISIONS.md`.
2. Run standard `neon-plan` Steps 4–6 (thinking-level/mode selection + `SPEC.md` + ready-to-paste `Command Runbook`) to write **`SPEC.md` in the same spec folder**:
   - `docs/specs/<YYYY-MM-DD-slug>/SPEC.md` (or `.scratch/specs/<YYYY-MM-DD-slug>/SPEC.md`).
3. Present `<SPEC_PATH>` and **stop for explicit user approval** before writing any implementation code.
4. **Lifecycle hygiene**:
   - If `MAP.md` is in `docs/specs/<slug>/`, keep it alongside `SPEC.md` as the discovery index (or fold/remove if the repo prefers spec-only commits).
   - If `MAP.md` is in `.scratch/specs/<slug>/`, it stays untracked and is cleaned up automatically by `neon-ship` / `neon-merge`.
