# Model routing

Choose the tier by task, then intersect live capabilities with the repository's `AGENTS.md` `Allowed Models`. If no eligible combination remains, stop and ask which provider and model to authorize.

| Tier and work | Gemini (`--agent antigravity`) | Codex (`--agent codex`) | Claude (`--agent claude`) |
| --- | --- | --- | --- |
| 1 · Fast Scout and UI click-through (Phase 0, `e2e mcp` trace capture) | `gemini-helium` · `low` | `gpt-6-luna` · `low`–`medium` | `claude-haiku-5-5` (`haiku`) · `low`–`medium` |
| 2 · Light ops (`neon-ship`, `neon-merge`, `neon-init`, `neon-cleanup`, `neon-handoff`) | `gemini-helium` · `low`–`medium` | `gpt-6.2-sol` · `low` or `gpt-6-luna` · `medium` | `claude-sonnet-5-5` (`sonnet`) · `low`–`medium` |
| 3 · Core execution and fixes (`neon-slice`, `neon-fix`, `/swarm` and `neon-teamwork` workers) | `gemini-helium` · `medium`, `high` for hard slices. Same-provider fallback `gemini-4-carbon` · `medium`–`high` (legacy `gemini-4-hydrogen` if available) | `gpt-6.2-sol` · `medium`–`high`, or `gpt-6.1-terra` · `medium`–`high` for visual/UI work | `claude-sonnet-5-5` (`sonnet`) · `medium`–`high`, or `claude-opus-5-5` (`opus`) · `medium` for hard slices |
| 4 · Architecture, coordination and independent review (`neon-plan`, `neon-review`, `@verifier`, `neon-eval`, coordinator) | `gemini-4-neon` · `high`. Same-provider fallback `gemini-4-carbon` · `high` | `gpt-6.2-sol` or `gpt-6.2-astra` · `high` | `claude-opus-5-5` (`opus`) · `high` |
| 5 · Hard escalation (genuine two-strike stuck bugs, `/boost`, final audits of auth, billing, migrations or concurrency) | `gemini-4-neon` · `xhigh` | `gpt-6.2-sol` or `gpt-6.2-astra` · `xhigh` | `claude-fable-5-2` (`fable`) · `high`–`xhigh` or `claude-opus-5-5` (`opus`) · `xhigh` |

> **v2.16.0 model note:** The exact Orca/Antigravity CLI ID is **`gemini-helium`** (NOT `gemini-4-helium`), supporting efforts `low | medium | high | xhigh` (`agy models`: `gemini-helium-low`, `gemini-helium-medium`, `gemini-helium-high`, `gemini-helium-xhigh`). It replaced `gemini-4-hydrogen` (`Gemini Hydrogen`) as the primary Gemini Tier 1–3 model; legacy `gemini-4-hydrogen` may remain behind `gemini-4-carbon` as an optional same-provider fallback.

## Quota-exhausted fallback

- **Tiers 1–2:** Antigravity Helium (`gemini-helium`) → Codex `gpt-6-luna` or `gpt-6.2-sol` (`low` where applicable) → standalone Claude `haiku` or `sonnet` (`low`–`medium`, by tier) → Antigravity Carbon (`low`–`medium`, or legacy `gemini-4-hydrogen` if available). Never route these tiers to Neon.
- **Tier 3:** Antigravity Helium (`gemini-helium`) → Codex `gpt-6.2-sol` → standalone Claude `sonnet` → Antigravity Carbon (or legacy `gemini-4-hydrogen` if available), all at `medium`–`high`. Ordinary slices stay in Tier 3. Promote a stuck execution task to Tier 5 only after two genuine failed attempts. Quota exhaustion alone does not trigger escalation.
- **Tier 4:** Antigravity Neon → standalone Claude `opus` → Codex `gpt-6.2-sol` or `gpt-6.2-astra` → Antigravity Carbon, all at `high`.
- Skip entries whose provider quota is exhausted, including Carbon when Antigravity has no quota left. Never use `flash_lite` for execution, tests, or review.

**Soft Cross-Model Review (v3.0.0).** Prefer a different provider or model than the builder for `neon-review` / `@verifier` (e.g., Helium builder reviewed by Neon, Claude Opus, or Codex; Codex builder reviewed by Neon or Claude Opus; Claude builder reviewed by Neon or Codex). If no alternate provider is available or allowed, fall back cleanly to the current provider in a fresh context (preferring a different model/tier when available, else same model in a fresh context) — **never hard-block** solely because a second provider is unavailable.

## Orca dispatch

- Always pass explicit `--model <id> --effort <level>` with `--agent <id>` on every `worker-start`. Antigravity defaults to `gemini-4-neon` at `high` when the model is omitted.
- Antigravity's `claude-opus-5-5` and `claude-sonnet-5-5` share Antigravity quota. Use standalone `--agent codex` or `--agent claude` when that quota is exhausted.
- Route Gemini through `--agent antigravity`. The separate `--agent gemini` does not accept `--model` at launch.
- Model IDs and Claude aliases in the table were checked with `orca agent models --agent antigravity`, `orca agent models --agent codex`, and `orca agent models --agent claude`. If a launch rejects an ID, check the live list again with `orca agent models --agent <id>` before dispatching.
