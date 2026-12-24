export const MODEL_ALIASES = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-2",
};

export const ROLE_TO_TIER = {
  scout: 1,
  ui: 1,
  ship: 2,
  merge: 2,
  init: 2,
  cleanup: 2,
  handoff: 2,
  slice: 3,
  fix: 3,
  worker: 3,
  plan: 4,
  review: 4,
  verifier: 4,
  eval: 4,
  coordinator: 4,
  escalate: 5,
  audit: 5,
};

export const ROUTING_TABLE = {
  1: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-helium", effort: "low" },
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "low" },
    { agent: "claude", provider: "claude", model: "claude-haiku-5-5", effort: "low" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "low" },
  ],
  2: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-helium", effort: "low" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-sol", effort: "low" },
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "medium" },
    { agent: "claude", provider: "claude", model: "claude-sonnet-5-5", effort: "low" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "low" },
  ],
  3: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-helium", effort: "medium" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-sol", effort: "medium" },
    { agent: "claude", provider: "claude", model: "claude-sonnet-5-5", effort: "medium" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "medium" },
  ],
  4: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "high" },
    { agent: "claude", provider: "claude", model: "claude-opus-5-5", effort: "high" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-sol", effort: "high" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-astra", effort: "high" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "high" },
  ],
  5: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "xhigh" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-sol", effort: "xhigh" },
    { agent: "codex", provider: "codex", model: "gpt-6.2-astra", effort: "xhigh" },
    { agent: "claude", provider: "claude", model: "claude-fable-5-2", effort: "high" },
    { agent: "claude", provider: "claude", model: "claude-opus-5-5", effort: "xhigh" },
  ],
};

function normalizeModelId(model) {
  if (!model || typeof model !== "string") return "";
  const m = model.trim().toLowerCase();
  return MODEL_ALIASES[m] || m;
}

function normalizeAllowedSet(allowedModels) {
  if (!Array.isArray(allowedModels) || allowedModels.length === 0) return null;
  const set = new Set();
  for (const raw of allowedModels) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.includes(":")) {
      const [prov, mod] = trimmed.split(":");
      set.add(`${prov.trim()}:${normalizeModelId(mod)}`);
    } else {
      set.add(normalizeModelId(trimmed));
    }
  }
  return set.size > 0 ? set : null;
}

function isCandidateAllowed(candidate, targetTier, providerSet, allowedSet) {
  if (!providerSet.has(candidate.provider)) return false;
  if (candidate.model === "flash_lite" || candidate.model.includes("flash_lite")) {
    return false;
  }
  if (targetTier <= 3 && candidate.model === "gemini-4-neon") {
    return false;
  }
  if (!allowedSet) return true;
  return (
    allowedSet.has(candidate.model) ||
    allowedSet.has(`${candidate.provider}:${candidate.model}`)
  );
}

/**
 * Select the best model for a workflow role across 5 tiers x 3 providers.
 * Enforces:
 *   - Tiers 1-3 NEVER select gemini-4-neon or flash_lite.
 *   - Tier 4 review/@verifier uses Soft Cross-Model Review: prefers a different
 *     provider from the builder, else falls back cleanly to a different model on
 *     the same provider, else same model in a fresh context (never hard-blocks
 *     solely because a second provider is unavailable).
 */
export function selectModelForRole({
  role = "worker",
  tier = null,
  builder = null,
  availableProviders = ["antigravity", "codex", "claude"],
  allowedModels = null,
  hardSlice = false,
} = {}) {
  const normRole = String(role || "worker").trim().toLowerCase();
  const targetTier = Number.isInteger(tier) ? tier : (ROLE_TO_TIER[normRole] || 3);
  const candidates = ROUTING_TABLE[targetTier];
  if (!candidates) {
    throw new Error(`Unsupported routing tier: ${targetTier}`);
  }

  const providerSet = new Set(
    availableProviders.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
  );
  const allowedSet = normalizeAllowedSet(allowedModels);
  const eligible = candidates.filter((c) =>
    isCandidateAllowed(c, targetTier, providerSet, allowedSet)
  );

  const isReviewRole = normRole === "review" || normRole === "verifier";
  const hasBuilder =
    builder && typeof builder.provider === "string" && builder.provider.trim().length > 0;
  const builderProvider = hasBuilder ? builder.provider.trim().toLowerCase() : null;
  const builderModel = hasBuilder ? normalizeModelId(builder.model) : null;

  if (isReviewRole && hasBuilder) {
    const diffProvider = eligible.find((c) => c.provider !== builderProvider);
    if (diffProvider) {
      return {
        agent: diffProvider.agent,
        provider: diffProvider.provider,
        model: diffProvider.model,
        effort: diffProvider.effort,
        tier: targetTier,
        crossModel: true,
        freshContext: true,
        fallbackReason: null,
      };
    }

    const sameProviderDiffModel = eligible.find(
      (c) => c.provider === builderProvider && c.model !== builderModel
    );
    if (sameProviderDiffModel) {
      return {
        agent: sameProviderDiffModel.agent,
        provider: sameProviderDiffModel.provider,
        model: sameProviderDiffModel.model,
        effort: sameProviderDiffModel.effort,
        tier: targetTier,
        crossModel: false,
        freshContext: true,
        fallbackReason: `No alternate provider available for ${builderProvider}; using ${sameProviderDiffModel.model} on the same provider in a fresh context.`,
      };
    }

    const sameProviderAny = eligible.find((c) => c.provider === builderProvider);
    if (sameProviderAny) {
      return {
        agent: sameProviderAny.agent,
        provider: sameProviderAny.provider,
        model: sameProviderAny.model,
        effort: sameProviderAny.effort,
        tier: targetTier,
        crossModel: false,
        freshContext: true,
        fallbackReason:
          "No alternate provider or model available; falling back to same provider/model in a fresh context.",
      };
    }

    // Fall back to builder model in a fresh context if provider itself is available
    // (even if Tier 4 list didn't include builder's exact model ID).
    // F17: Never allow gemini-4-neon on Tiers 1-3 regardless of role.
    if (
      providerSet.has(builderProvider) &&
      builderModel &&
      builderModel !== "flash_lite" &&
      !(targetTier <= 3 && builderModel === "gemini-4-neon")
    ) {
      const builderAllowed =
        !allowedSet ||
        allowedSet.has(builderModel) ||
        allowedSet.has(`${builderProvider}:${builderModel}`);
      if (builderAllowed) {
        return {
          agent: builderProvider,
          provider: builderProvider,
          model: builderModel,
          effort: "high",
          tier: targetTier,
          crossModel: false,
          freshContext: true,
          fallbackReason:
            "No alternate provider or Tier 4 model available; falling back to builder model in a fresh context.",
        };
      }
    }
  }

  if (eligible.length === 0) {
    throw new Error(
      `No eligible model available for role=${normRole} tier=${targetTier} (available ∩ allowed is empty).`
    );
  }

  const chosen = eligible[0];
  if (targetTier <= 3 && chosen.model === "gemini-4-neon") {
    throw new Error(
      `Routing invariant violated: tier ${targetTier} must never select gemini-4-neon.`
    );
  }
  const effort = targetTier === 3 && hardSlice ? "high" : chosen.effort;
  return {
    agent: chosen.agent,
    provider: chosen.provider,
    model: chosen.model,
    effort,
    tier: targetTier,
    crossModel: isReviewRole && hasBuilder ? chosen.provider !== builderProvider : false,
    freshContext: isReviewRole,
    fallbackReason: null,
  };
}
