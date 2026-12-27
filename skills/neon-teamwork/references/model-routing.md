# Model routing

Choose the tier by task, then intersect live capabilities with the repository's `AGENTS.md` `Allowed Models`. Run `neonskill routing check` (or `orca agent models --agent <id>`) to verify live latest-in-family models before dispatching. If no eligible combination remains, stop and ask which provider and model to authorize.

> **Latest-in-Family Rule (v3.1.0):** Always use the **latest live version** within the chosen model family (`neonskill routing check` or `orca agent models --agent <id>`). **NEVER** invoke superseded older versions (e.g., `claude-opus-4-6`, `claude-opus-5-5`, `gpt-5.6-*`, or deprecated `gemini-4-hydrogen`) when a newer release in the same family is live.

| Tier and work | Gemini (`--agent antigravity`) | Codex (`--agent codex`) | Claude (`--agent claude`) |
| --- | --- | --- | --- |
| 1 · Fast Scout and UI click-through (Phase 0, `e2e mcp` trace capture) | `gemini-helium` · `low` | latest live Codex (currently `gpt-6-luna`) · `low`–`medium` | `haiku` (currently `claude-haiku-5-5`) · `low`–`medium` |
| 2 · Light ops (`neon-ship`, `neon-merge`, `neon-init`, `neon-cleanup`, `neon-handoff`) | `gemini-helium` · `low`–`medium` | latest live Codex (currently `gpt-6-luna`; or latest `sol` if live) · `low`–`medium` | `sonnet` (currently `claude-sonnet-5-6`) · `low`–`medium` |
| 3 · Core execution and fixes (`neon-slice`, `neon-fix`, `/swarm` and `neon-teamwork` workers) | `gemini-helium` · `medium`, `high` for hard slices. Same-provider fallback `gemini-4-carbon` · `medium`–`high` | latest live Codex (currently `gpt-6-luna`; or latest `sol`/`terra` if live) · `medium`–`high` | `sonnet` (currently `claude-sonnet-5-6`) · `medium`–`high`, or `opus` (currently `claude-opus-5-6`) · `medium` for hard slices |
| 4 · Architecture, coordination and independent review (`neon-plan`, `neon-review`, `@verifier`, `neon-eval`, coordinator) | `gemini-4-neon` · `high`. Same-provider fallback `gemini-4-carbon` · `high` | latest live Codex (currently `gpt-6-luna`; or latest `sol`/`astra` if live) · `high` | `opus` (currently `claude-opus-5-6`) · `high` |
| 5 · Hard escalation (genuine two-strike stuck bugs, `/boost`, final audits of auth, billing, migrations or concurrency) | `gemini-4-neon` · `xhigh` | latest live Codex (currently `gpt-6-luna`; or latest `sol`/`astra` if live) · `xhigh` | `fable` (currently `claude-fable-5-2`) · `high`–`xhigh` (preferred for cross-model `Fresh-Eyes Spec Audit` on large/high-risk Gemini-authored specs) or `opus` (currently `claude-opus-5-6`) · `xhigh` |

> **Alias-first & exact ID notes:**
> - **Claude (`--agent claude`)**: prefer dynamic aliases **`opus`** (currently `claude-opus-5-6`), **`sonnet`** (currently `claude-sonnet-5-6`), **`fable`** (currently `claude-fable-5-2`), and **`haiku`** (currently `claude-haiku-5-5`) so invocations always track the latest live release in each family.
> - **Codex (`--agent codex`)**: select the live default or latest live version reported by `orca agent models --agent codex` (currently `gpt-6-luna`; use latest `sol`/`astra`/`terra` only when live on the host).
> - **Antigravity (`--agent antigravity`)**: the exact CLI ID is **`gemini-helium`** (NOT `gemini-4-helium`), supporting efforts `low | medium | high | xhigh`. Deprecated `gemini-4-hydrogen` is replaced by `gemini-helium` whenever live.

## Quota-exhausted fallback

- **Tiers 1–2:** Antigravity Helium (`gemini-helium`) → latest live Codex (currently `gpt-6-luna`, `low`–`medium`) → standalone Claude `haiku` or `sonnet` (`low`–`medium`, by tier) → Antigravity Carbon (`gemini-4-carbon`, `low`–`medium`). Never route these tiers to Neon.
- **Tier 3:** Antigravity Helium (`gemini-helium`) → latest live Codex (currently `gpt-6-luna`) → standalone Claude `sonnet` → Antigravity Carbon (`gemini-4-carbon`), all at `medium`–`high`. Ordinary slices stay in Tier 3. Promote a stuck execution task to Tier 5 only after two genuine failed attempts. Quota exhaustion alone does not trigger escalation.
- **Tier 4:** Antigravity Neon (`gemini-4-neon`) → standalone Claude `opus` → latest live Codex (currently `gpt-6-luna`) → Antigravity Carbon (`gemini-4-carbon`), all at `high`.
- Skip entries whose provider quota is exhausted, including Carbon when Antigravity has no quota left. Never use `flash_lite` for execution, tests, or review.

**Soft Cross-Model Review (v3.0.0).** Prefer a different provider or model than the builder for `neon-review` / `@verifier` (e.g., Helium builder reviewed by Neon, Claude `opus`, or latest live Codex; Codex builder reviewed by Neon or Claude `opus`; Claude builder reviewed by Neon or latest live Codex). If no alternate provider is available or allowed, fall back cleanly to the current provider in a fresh context (preferring a different model/tier when available, else same model in a fresh context) — **never hard-block** solely because a second provider is unavailable.

## Orca dispatch

- Always pass explicit `--model <id> --effort <level>` with `--agent <id>` on every `worker-start`. Antigravity defaults to `gemini-4-neon` at `high` when the model is omitted.
- Antigravity-hosted Claude models share Antigravity quota and may lag behind standalone Claude releases. Use standalone `--agent claude --model opus|sonnet|fable|haiku` or `--agent codex` when using Claude/Codex or when Antigravity quota is exhausted.
- Route Gemini through `--agent antigravity`. The separate `--agent gemini` does not accept `--model` at launch.
- Check live resolved versions anytime with `neonskill routing check` (or `orca agent models --agent <id>`). If a launch rejects an ID, re-check the live list before dispatching.
