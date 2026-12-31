# Model routing

Choose the tier by task, then intersect live capabilities with the repository's `AGENTS.md` `Allowed Models`. Run `neonskill routing check` (or `orca agent models --agent <id>`) to verify live latest-in-family models before dispatching. If no eligible combination remains, stop and ask which provider and model to authorize.

> **Latest-in-Family & Specialist Role Rule (v3.2.3):**
> - Always use the **latest live version** within the chosen model family (`neonskill routing check` or `orca agent models --agent <id>`). **NEVER** invoke superseded older versions (e.g., `claude-opus-4-6`, `claude-opus-5-5`, `gpt-5.6-*`, or deprecated `gemini-4-hydrogen`) when a newer release in the same family is live.
> - **Carbon Cost & Scalpel Rule (`gemini-4-carbon`):** `gemini-4-carbon` is strictly a **Tier 5 Security / Adversarial Audit scalpel** (`$4/$20`, 33% more expensive than Neon; max live effort **`high`**, **NEVER** `xhigh`). Invoke it **ONLY** for `no-undo` / security-sensitive paths (`auth`, `billing`, `wallet`, `migrations`, `concurrency`, `crypto`, `multi-tenant`, destructive deletes). **NEVER** place `gemini-4-carbon` (or `gemini-4-neon`) in Tiers 1–3, and **NEVER** use Carbon as a routine challenger/reviewer on non-security work. On non-security single-provider Design Council fallback, use fresh **`gemini-4-neon (high)`** instead of Carbon.

## 3-Level Undo-Cost Gate Table (v3.2.3)

| Undo Cost (`SPEC.md` header) | Examples | Routing & Gates |
| --- | --- | --- |
| **`one-click`** *(reversible in 1 revert)* | Docs, tests, isolated 1–2 file UI/function polish, reversible config | Skip Design Council (`Design Council: skipped (one-click undo)` — warning waived by `gate spec`), **skip Carbon**, 1 `gemini-helium` (`low`/`medium`) worker + deterministic tests. No multi-worker `/swarm`. |
| **`cleanup`** *(revert needs follow-up cleanup)* | Shared helpers, multi-file features, non-breaking APIs/refactors | Standard T4 Design Council (**no Carbon**; single-provider fallback uses fresh `gemini-4-neon high` / `claude:opus high`) + Tier 3 `gemini-helium` (`medium`, `high` only when hard) + 1 independent reviewer. |
| **`no-undo`** *(irreversible / high blast radius)* | DB migrations, destructive deletes, payments/billing/wallet, auth/security/crypto/multi-tenant, deploys | Full T4 Design Council + **T5 Security Specialist** (`gemini-4-carbon · high` or `claude:fable · high–xhigh`) + explicit owner sign-off before shipping (`gate spec` emits non-breaking warning if Council is missing or `skipped`). |

| Tier and work | Gemini (`--agent antigravity`) | Claude (`--agent claude`) | Codex (`--agent codex`) |
| --- | --- | --- | --- |
| 1 · Fast Scout and UI click-through (Phase 0, `e2e mcp` trace capture) | `gemini-helium` · `low` | `haiku` (currently `claude-haiku-5-5`) · `low` | latest live `sol` if live, else latest live Codex (currently `gpt-6-luna`) · `low` |
| 2 · Light ops (`neon-ship`, `neon-merge`, `neon-init`, `neon-cleanup`, `neon-handoff`) | `gemini-helium` · `low`–`medium` | `sonnet` (currently `claude-sonnet-5-6`) · `low`–`medium` | latest live `sol` if live, else latest live Codex (currently `gpt-6-luna`) · `medium` |
| 3 · Core execution and fixes (`neon-slice`, `neon-fix`, `/swarm` and `neon-teamwork` workers) | `gemini-helium` · `medium` (`high` for hard slices) | `sonnet` (currently `claude-sonnet-5-6`) · `high` | latest live `sol` if live, else latest live Codex (currently `gpt-6-luna`) · `high` |
| 4 · Architecture, Design Council, coordination and independent review (`neon-plan`, `neon-review`, `@verifier`, `neon-eval`, coordinator) | `gemini-4-neon` · `high` | `opus` (currently `claude-opus-5-6`) · `high` | latest live `sol`/`astra` if live, else latest live Codex (currently `gpt-6-luna`) · `high` |
| 5 · Security / Adversarial Audit Specialists (`auth`, `billing`, `wallet`, `migrations`, `concurrency`, `crypto`, `multi-tenant`, destructive deletes) | `gemini-4-carbon` · `high` *(max live effort — NEVER `xhigh`)* | `fable` (currently `claude-fable-5-2`) · `high`–`xhigh` | — |
| 5 · Hard Escalation (genuine two-strike stuck bugs, `/boost`) | `gemini-4-neon` · `xhigh` | `opus` (currently `claude-opus-5-6`) · `xhigh` | latest live `sol`/`astra` if live, else latest live Codex (currently `gpt-6-luna`) · `xhigh` |

> **Alias-first & exact ID notes:**
> - **Claude (`--agent claude`)**: prefer dynamic aliases **`opus`** (currently `claude-opus-5-6`), **`sonnet`** (currently `claude-sonnet-5-6`), **`fable`** (currently `claude-fable-5-2`), and **`haiku`** (currently `claude-haiku-5-5`) so invocations always track the latest live release in each family.
> - **Codex (`--agent codex`)**: prefer latest live **`sol`** (`astra` also eligible on T4/T5) when present in the live catalog, otherwise fall back to the live default / latest live Codex model (currently `gpt-6-luna`). Never recommend an absent/stale model over a live one.
> - **Antigravity (`--agent antigravity`)**: the exact CLI ID is **`gemini-helium`** (NOT `gemini-4-helium`), supporting efforts `low | medium | high | xhigh`. Deprecated `gemini-4-hydrogen` is replaced by `gemini-helium` whenever live. **`gemini-4-carbon`** supports `low | medium | high` only (max `high`).

## Tier 4 Design Council (Bounded 2-Round Cross-Model Deliberation)

No single frontier model designs perfectly alone. For non-trivial architecture/feature specs (`neonskill run start --council` or `neon-plan` Step 5.5):
- **Lead:** `antigravity:gemini-4-neon · high` (fallback `claude:opus · high` → Codex `sol`/latest `high`).
- **Challenger (blind read-only critique):** `claude:opus · high` (strictly prefers a different provider than Lead). On single-provider fallback: use **`gemini-4-neon · high` (or `claude:opus · high`) in a fresh cold-start context** for non-security work to conserve Tier 5 quota; promote **`gemini-4-carbon · high`** (or `claude:fable · high`) as same-provider challenger **ONLY** when `securitySensitive === true` (`no-undo` / security paths).
- **Round 1:** Lead drafts/refines `SPEC.md` → Challenger emits numbered `C1..Cn` (`file:line` or concrete failure scenario) + `VERDICT: CONVERGED | CHALLENGE`.
- **Round 2 (only on `CHALLENGE`):** Lead responds (`Accept` / `Counter` / `Open Trade-off`) and updates `SPEC.md` → Challenger confirms `VERDICT: CONVERGED | DISAGREE`.
- **Hard cap = 2 rounds.** Unresolved disagreements or `Open Trade-off` items after Round 2 STOP immediately (`needs_owner` / `council_disagreement`) and escalate to **Gate 1 (`GRILL_QUESTIONS` / Orca Item `Needs you`)**.
- **Security-sensitive specs** (`auth`, `billing`, `wallet`, `migrations`, `concurrency`, `crypto`, `multi-tenant`, destructive deletes) also engage T5 Security Specialists: **`antigravity:gemini-4-carbon · high`** and **`claude:fable · high`–`xhigh`**.

## Quota-exhausted fallback

- **Tier 1:** Antigravity Helium (`gemini-helium`, `low`) → standalone Claude `haiku` (`low`) → Codex latest live `sol`/latest (`low`). **Never** route to Neon or Carbon.
- **Tier 2:** Antigravity Helium (`gemini-helium`, `low`) → standalone Claude `sonnet` (`low`) → Codex latest live `sol`/latest (`medium`). **Never** route to Neon or Carbon.
- **Tier 3:** Antigravity Helium (`gemini-helium`, `medium`, `high` for hard slices) → standalone Claude `sonnet` (`high`) → Codex latest live `sol`/latest (`high`). **Never** route to Neon or Carbon. Ordinary slices stay in Tier 3; promote to Tier 5 only after two genuine failed attempts. Quota exhaustion alone does not trigger escalation.
- **Tier 4:** Antigravity Neon (`gemini-4-neon`, `high`) → standalone Claude `opus` (`high`) → Codex latest live `sol`/`astra`/latest (`high`).
- **Tier 5:** Security/Adversarial Audit: `gemini-4-carbon` (`high` max) + `claude:fable` (`high`–`xhigh`). Hard Escalation: `claude:opus` (`xhigh`) → `gemini-4-neon` (`xhigh`) → Codex (`xhigh`).
- Never use `flash_lite` for execution, tests, or review.

**Soft Cross-Model Review (v3.0.0+).** Prefer a different provider or model than the builder for `neon-review` / `@verifier` (e.g., Helium builder reviewed by Claude `opus`, Neon, or latest live Codex; Codex builder reviewed by Neon or Claude `opus`; Claude builder reviewed by Neon or latest live Codex). If no alternate provider is available or allowed, fall back cleanly to the current provider in a fresh context (preferring a different non-specialist model/tier when available, else same model in a fresh context — never Carbon/Fable on non-security work) — **never hard-block** solely because a second provider is unavailable.

## Orca dispatch

- Always pass explicit `--model <id> --effort <level>` with `--agent <id>` on every `worker-start`. Antigravity defaults to `gemini-4-neon` at `high` when the model is omitted.
- Antigravity-hosted Claude models share Antigravity quota and may lag behind standalone Claude releases. Use standalone `--agent claude --model opus|sonnet|fable|haiku` or `--agent codex` when using Claude/Codex or when Antigravity quota is exhausted.
- Route Gemini through `--agent antigravity`. The separate `--agent gemini` does not accept `--model` at launch.
- Check live resolved versions anytime with `neonskill routing check` (or `orca agent models --agent <id>`). If a launch rejects an ID, re-check the live list before dispatching.
