import { execFileSync } from "node:child_process";

export const MODEL_ALIASES = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
  opus: "claude-opus-5-6",
  fable: "claude-fable-5-2",
};

export const KNOWN_FAMILIES = [
  "opus",
  "sonnet",
  "fable",
  "haiku",
  "sol",
  "astra",
  "terra",
  "luna",
  "neon",
  "helium",
  "carbon",
  "hydrogen",
];

const GEMINI_FAMILIES = new Set(["neon", "helium", "carbon", "hydrogen"]);
const CLAUDE_FAMILIES = new Set(["opus", "sonnet", "fable", "haiku"]);
const FAMILY_TOKEN_RE = new RegExp(
  `(?:^|[-_.\\s/])(${KNOWN_FAMILIES.join("|")})(?:$|[-_.\\s/])`,
  "i"
);

export const DEFAULT_PROVIDERS = ["antigravity", "claude", "codex"];

const CODEX_PREFERRED_FAMILIES = {
  1: ["luna"],
  2: ["sol", "luna"],
  3: ["sol", "terra", "luna"],
  4: ["sol", "astra", "luna"],
  5: ["sol", "astra", "luna"],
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
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "medium" },
    { agent: "claude", provider: "claude", model: "claude-sonnet-5-6", effort: "low" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "low" },
  ],
  3: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-helium", effort: "medium" },
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "medium" },
    { agent: "claude", provider: "claude", model: "claude-sonnet-5-6", effort: "medium" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "medium" },
  ],
  4: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "high" },
    { agent: "claude", provider: "claude", model: "claude-opus-5-6", effort: "high" },
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "high" },
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "high" },
  ],
  5: [
    { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "xhigh" },
    { agent: "codex", provider: "codex", model: "gpt-6-luna", effort: "xhigh" },
    { agent: "claude", provider: "claude", model: "claude-fable-5-2", effort: "high" },
    { agent: "claude", provider: "claude", model: "claude-opus-5-6", effort: "xhigh" },
  ],
};

/**
 * Strip chained model ID suffixes in a loop: bracketed context tags (e.g. [1m]),
 * @ tags (e.g. @20260101, @latest, @default), Bedrock version suffixes (e.g. -v1:0),
 * and trailing date suffixes (e.g. -20251001 or -2025-10-01).
 */
function stripModelSuffixes(modelId) {
  let cleaned = modelId.trim().toLowerCase();
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned
      .replace(/\[[^\]]*\]$/, "")
      .replace(/@[^@\s/]+$/, "")
      .replace(/-v\d+:\d+$/, "")
      .replace(/[-_](?:19|20)\d{2}-?\d{2}-?\d{2}$/, "");
  } while (cleaned !== prev);
  return cleaned;
}

/**
 * Parse a numeric version tuple from a model ID, stripping bracketed context tags
 * (e.g. [1m]), @ tags (e.g. @20260101, @latest), Bedrock version suffixes (e.g. -v1:0),
 * and trailing date suffixes (e.g. -20251001 or -2025-10-01) so suffixes never break
 * or outrank version numbers.
 */
export function parseVersionTuple(modelId) {
  if (!modelId || typeof modelId !== "string") return [0, 0];
  const cleaned = stripModelSuffixes(modelId);

  // Prefer explicit dotted version (e.g. gpt-6.2-sol, gpt-5.6-luna).
  const dotted = cleaned.match(/(?:^|[-_a-z])(\d+)\.(\d+)(?:\.(\d+))?(?:$|[-_a-z])/);
  if (dotted) {
    const tuple = [Number.parseInt(dotted[1], 10), Number.parseInt(dotted[2], 10)];
    if (dotted[3] !== undefined) tuple.push(Number.parseInt(dotted[3], 10));
    return tuple;
  }

  // Next, dashed numeric pair/triple (e.g. claude-opus-5-6, claude-haiku-4-5).
  const dashed = cleaned.match(/(?:^|[-_a-z])(\d+)-(\d+)(?:-(\d+))?(?:$|[-_a-z])/);
  if (dashed) {
    const tuple = [Number.parseInt(dashed[1], 10), Number.parseInt(dashed[2], 10)];
    if (dashed[3] !== undefined) tuple.push(Number.parseInt(dashed[3], 10));
    return tuple;
  }

  // Finally, single major version segment (e.g. gpt-6-luna, claude-opus-5, gemini-4-neon).
  const single = cleaned.match(/(?:^|[-_])(\d+)(?:$|[-_])/);
  if (single) {
    return [Number.parseInt(single[1], 10), 0];
  }

  return [0, 0];
}

export function compareVersionTuples(a, b) {
  const ta = Array.isArray(a) ? a : [0, 0];
  const tb = Array.isArray(b) ? b : [0, 0];
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const va = ta[i] ?? 0;
    const vb = tb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/**
 * Detect canonical model family name, excluding orchestrator wrapper IDs.
 */
export function detectModelFamily(modelId) {
  if (!modelId || typeof modelId !== "string") return null;
  const cleaned = stripModelSuffixes(modelId);
  if (!cleaned || /(?:^|[-_.\s/])orchestrator(?:$|[-_.\s/])/.test(cleaned)) {
    return null;
  }
  const match = cleaned.match(FAMILY_TOKEN_RE);
  return match ? match[1].toLowerCase() : null;
}

function normalizeLiveEntry(entry) {
  if (typeof entry === "string") {
    const id = entry.trim().toLowerCase();
    return id ? { id, resolvedModel: id, isDefault: false } : null;
  }
  if (!entry || typeof entry !== "object") return null;
  const id = typeof entry.id === "string" ? entry.id.trim().toLowerCase() : "";
  const resolvedModel =
    typeof entry.resolvedModel === "string" && entry.resolvedModel.trim()
      ? entry.resolvedModel.trim().toLowerCase()
      : id;
  if (!id && !resolvedModel) return null;
  return {
    ...entry,
    id: id || resolvedModel,
    resolvedModel: resolvedModel || id,
    isDefault: Boolean(entry.isDefault),
  };
}

function isDisallowedLiveEntry(entry) {
  const id = entry.id || "";
  const resolved = entry.resolvedModel || "";
  return (
    id.includes("flash_lite") ||
    resolved.includes("flash_lite") ||
    /(?:^|[-_.\s/])orchestrator(?:$|[-_.\s/])/.test(id) ||
    /(?:^|[-_.\s/])orchestrator(?:$|[-_.\s/])/.test(resolved)
  );
}

function pickBestLiveEntry(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const sorted = [...entries].sort((a, b) => {
    const idA = a.resolvedModel || a.id;
    const idB = b.resolvedModel || b.id;
    const cmp = compareVersionTuples(parseVersionTuple(idB), parseVersionTuple(idA));
    if (cmp !== 0) return cmp;
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
    const concreteA = a.id === idA ? 1 : 0;
    const concreteB = b.id === idB ? 1 : 0;
    if (concreteA !== concreteB) return concreteB - concreteA;
    return idA.localeCompare(idB);
  });
  return sorted[0];
}

/**
 * Probe live models for a provider via `orca agent models --agent <provider> --json`.
 * Fails gracefully when `orca` is unavailable or offline.
 */
export function discoverLiveModels(provider, opts = {}) {
  const normProvider = String(provider || "").trim().toLowerCase();
  if (!normProvider) {
    return { ok: false, provider: "", models: [], error: "Provider name is required." };
  }
  const orcaBin = opts.orcaBin || process.env.ORCA_CLI_COMMAND || "orca";
  const timeoutMs = Number.isInteger(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 5000;
  const execFn =
    typeof opts.execFn === "function"
      ? opts.execFn
      : (cmd, args, options) => execFileSync(cmd, args, options);

  try {
    const rawOut = execFn(orcaBin, ["agent", "models", "--agent", normProvider, "--json"], {
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    if (typeof rawOut === "string") {
      stdout = rawOut;
    } else if (rawOut && typeof rawOut === "object") {
      if (typeof rawOut.status === "number" && rawOut.status !== 0) {
        return {
          ok: false,
          provider: normProvider,
          models: [],
          error: String(rawOut.stderr || `orca exited with status ${rawOut.status}`).trim(),
        };
      }
      stdout = String(rawOut.stdout || "");
    }

    const parsed = JSON.parse(stdout.trim());
    if (parsed && parsed.ok === false) {
      const errMsg =
        typeof parsed.error === "string"
          ? parsed.error
          : typeof parsed.error?.message === "string"
            ? parsed.error.message
            : parsed.error != null
              ? JSON.stringify(parsed.error)
              : "orca returned ok: false";
      return {
        ok: false,
        provider: normProvider,
        models: [],
        error: errMsg,
      };
    }
    const rawModels = Array.isArray(parsed?.result?.models)
      ? parsed.result.models
      : Array.isArray(parsed?.models)
        ? parsed.models
        : null;
    if (!rawModels) {
      return {
        ok: false,
        provider: normProvider,
        models: [],
        error: "Unexpected orca agent models JSON envelope (missing result.models).",
      };
    }
    const models = rawModels.map(normalizeLiveEntry).filter(Boolean);
    return {
      ok: true,
      provider: normProvider,
      models,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      provider: normProvider,
      models: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Resolve a requested model ID or family alias to the latest live model in that family.
 * Returns { model, upgradedFrom, staleReplaced, family }.
 */
export function resolveLatestInFamily(requestedIdOrFamily, liveModels, provider = null) {
  const rawReq = String(requestedIdOrFamily || "").trim().toLowerCase();
  const normProvider = provider ? String(provider).trim().toLowerCase() : "";
  const reqFamily = detectModelFamily(rawReq);
  const isPureAlias = Boolean(reqFamily && rawReq === reqFamily);

  const normalizedLive = Array.isArray(liveModels)
    ? liveModels.map(normalizeLiveEntry).filter((e) => e && !isDisallowedLiveEntry(e))
    : [];

  if (normalizedLive.length === 0) {
    const fallbackModel = MODEL_ALIASES[rawReq] || rawReq;
    return {
      model: fallbackModel,
      upgradedFrom: null,
      staleReplaced: false,
      family: reqFamily || detectModelFamily(fallbackModel),
    };
  }

  // Antigravity: map deprecated gemini-4-hydrogen -> gemini-helium whenever live,
  // and exclude Antigravity-hosted claude-* when resolving Gemini requests.
  if (normProvider === "antigravity") {
    const isGeminiRequest =
      GEMINI_FAMILIES.has(reqFamily) || rawReq.startsWith("gemini-");
    const geminiEntries = normalizedLive.filter((e) => {
      const id = e.resolvedModel || e.id;
      return /^gemini-/i.test(id) || GEMINI_FAMILIES.has(detectModelFamily(id));
    });
    const pool = isGeminiRequest ? geminiEntries : normalizedLive;

    if (rawReq === "gemini-4-hydrogen" || reqFamily === "hydrogen") {
      const heliumEntries = geminiEntries.filter(
        (e) => detectModelFamily(e.resolvedModel || e.id) === "helium"
      );
      if (heliumEntries.length > 0) {
        const bestHelium = pickBestLiveEntry(heliumEntries);
        const winner = bestHelium.resolvedModel || bestHelium.id;
        return {
          model: winner,
          upgradedFrom: rawReq,
          staleReplaced: true,
          family: "helium",
        };
      }
    }

    if (reqFamily) {
      const sameFamily = pool.filter(
        (e) => detectModelFamily(e.resolvedModel || e.id) === reqFamily
      );
      if (sameFamily.length > 0) {
        const best = pickBestLiveEntry(sameFamily);
        const winner = best.resolvedModel || best.id;
        const staleReplaced = winner !== rawReq && !isPureAlias;
        return {
          model: winner,
          upgradedFrom: staleReplaced ? rawReq : null,
          staleReplaced,
          family: reqFamily,
        };
      }
    }

    const exact = pool.find(
      (e) => e.id === rawReq || e.resolvedModel === rawReq
    );
    if (exact) {
      const winner = exact.resolvedModel || exact.id;
      return {
        model: winner,
        upgradedFrom: null,
        staleReplaced: false,
        family: detectModelFamily(winner),
      };
    }

    // F5: Never fall through Gemini requests to Antigravity-hosted Claude models.
    const defaultEntry =
      pool.find((e) => e.isDefault) || pickBestLiveEntry(pool);
    if (!defaultEntry) {
      return {
        model: null,
        upgradedFrom: rawReq,
        staleReplaced: true,
        family: reqFamily,
        unavailable: true,
      };
    }
    const winner = defaultEntry.resolvedModel || defaultEntry.id;
    return {
      model: winner,
      upgradedFrom: winner !== rawReq ? rawReq : null,
      staleReplaced: winner !== rawReq,
      family: detectModelFamily(winner),
    };
  }

  // Claude: combine live alias entry (e.g. opus -> claude-opus-5-6) and all same-family
  // versioned IDs, ALWAYS selecting the highest version.
  if (normProvider === "claude" || CLAUDE_FAMILIES.has(reqFamily)) {
    if (reqFamily) {
      const matches = normalizedLive.filter((e) => {
        if (e.id === reqFamily && e.resolvedModel) return true;
        return detectModelFamily(e.resolvedModel || e.id) === reqFamily;
      });
      if (matches.length > 0) {
        const best = pickBestLiveEntry(matches);
        const winner = best.resolvedModel || best.id;
        const staleReplaced = winner !== rawReq && !isPureAlias;
        return {
          model: winner,
          upgradedFrom: staleReplaced ? rawReq : null,
          staleReplaced,
          family: reqFamily,
        };
      }
    }

    const exact = normalizedLive.find(
      (e) => e.id === rawReq || e.resolvedModel === rawReq
    );
    if (exact) {
      const winner = exact.resolvedModel || exact.id;
      return {
        model: winner,
        upgradedFrom: null,
        staleReplaced: false,
        family: detectModelFamily(winner),
      };
    }

    const fallback =
      normalizedLive.find((e) => e.isDefault) || pickBestLiveEntry(normalizedLive);
    const winner = fallback.resolvedModel || fallback.id;
    return {
      model: winner,
      upgradedFrom: winner !== rawReq ? rawReq : null,
      staleReplaced: winner !== rawReq,
      family: detectModelFamily(winner),
    };
  }

  // Codex & generic providers: pick highest version in requested family if present;
  // otherwise fall back to live isDefault or highest-version available model (never a stale sibling).
  if (reqFamily) {
    const matches = normalizedLive.filter(
      (e) => detectModelFamily(e.resolvedModel || e.id) === reqFamily
    );
    if (matches.length > 0) {
      const best = pickBestLiveEntry(matches);
      const winner = best.resolvedModel || best.id;
      const staleReplaced = winner !== rawReq && !isPureAlias;
      return {
        model: winner,
        upgradedFrom: staleReplaced ? rawReq : null,
        staleReplaced,
        family: reqFamily,
      };
    }
  }

  const exact = normalizedLive.find(
    (e) => e.id === rawReq || e.resolvedModel === rawReq
  );
  if (exact) {
    const winner = exact.resolvedModel || exact.id;
    return {
      model: winner,
      upgradedFrom: null,
      staleReplaced: false,
      family: detectModelFamily(winner),
    };
  }

  const fallback =
    normalizedLive.find((e) => e.isDefault) || pickBestLiveEntry(normalizedLive);
  const winner = fallback.resolvedModel || fallback.id;
  return {
    model: winner,
    upgradedFrom: winner !== rawReq ? rawReq : null,
    staleReplaced: winner !== rawReq,
    family: detectModelFamily(winner),
  };
}

/**
 * Audit whether a configured model ID is stale, deprecated, or absent vs live catalog.
 */
export function auditModelStaleness(configuredId, liveModels, provider = null) {
  const rawReq = String(configuredId || "").trim().toLowerCase();
  const normProvider = provider ? String(provider).trim().toLowerCase() : "";
  const normalizedLive = Array.isArray(liveModels)
    ? liveModels.map(normalizeLiveEntry).filter((e) => e && !isDisallowedLiveEntry(e))
    : [];

  if (normalizedLive.length === 0) {
    return {
      stale: false,
      configuredId: rawReq,
      latestId: null,
      reason: "No live models available to audit.",
    };
  }

  const reqFamily = detectModelFamily(rawReq);
  const isPureAlias = Boolean(reqFamily && rawReq === reqFamily);
  const resolved = resolveLatestInFamily(rawReq, normalizedLive, normProvider);
  const liveIds = new Set();
  for (const entry of normalizedLive) {
    liveIds.add(entry.id);
    if (entry.resolvedModel) liveIds.add(entry.resolvedModel);
  }

  if (!resolved.model) {
    return {
      stale: true,
      configuredId: rawReq,
      latestId: null,
      reason: `No live Gemini model available on ${normProvider || "provider"} for ${rawReq}.`,
    };
  }

  if (!resolved.staleReplaced) {
    return {
      stale: false,
      configuredId: rawReq,
      latestId: resolved.model,
      reason: isPureAlias
        ? `Dynamic alias resolves to live latest ${resolved.model}.`
        : "Model is current.",
    };
  }

  if (rawReq === "gemini-4-hydrogen" && resolved.family === "helium") {
    return {
      stale: true,
      configuredId: rawReq,
      latestId: resolved.model,
      reason: `Deprecated model ${rawReq} replaced by ${resolved.model}.`,
    };
  }

  if (!liveIds.has(rawReq)) {
    return {
      stale: true,
      configuredId: rawReq,
      latestId: resolved.model,
      reason: `Model ${rawReq} is absent from live ${normProvider || "provider"} catalog; fallback to ${resolved.model}.`,
    };
  }

  return {
    stale: true,
    configuredId: rawReq,
    latestId: resolved.model,
    reason: `Superseded by newer ${resolved.family || "same-family"} release ${resolved.model}.`,
  };
}

function normalizeModelId(model, liveCatalog = null, provider = null) {
  if (!model || typeof model !== "string") return "";
  const m = model.trim().toLowerCase();
  const providerLive =
    liveCatalog && provider && Array.isArray(liveCatalog[provider])
      ? liveCatalog[provider]
      : null;
  if (providerLive && providerLive.length > 0) {
    const resolved = resolveLatestInFamily(m, providerLive, provider);
    if (resolved?.unavailable) return "";
    return resolved?.model || m;
  }
  return MODEL_ALIASES[m] || m;
}

function inferProviderForModel(modelId) {
  const fam = detectModelFamily(modelId);
  if (CLAUDE_FAMILIES.has(fam) || modelId.startsWith("claude-")) return "claude";
  if (GEMINI_FAMILIES.has(fam) || modelId.startsWith("gemini-")) return "antigravity";
  if (["sol", "astra", "terra", "luna"].includes(fam) || modelId.startsWith("gpt-")) {
    return "codex";
  }
  return null;
}

function normalizeAllowedSet(allowedModels, liveCatalog = null) {
  if (!Array.isArray(allowedModels) || allowedModels.length === 0) return null;
  const exact = new Set();
  const offlineFamilies = new Set();
  let sawEntry = false;

  for (const raw of allowedModels) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    sawEntry = true;
    const trimmed = raw.trim().toLowerCase();
    const colonIdx = trimmed.indexOf(":");
    const hasProvider = colonIdx > 0;
    const prov = hasProvider ? trimmed.slice(0, colonIdx).trim() : null;
    const mod = hasProvider ? trimmed.slice(colonIdx + 1).trim() : trimmed;
    if (!mod) continue;

    const fam = detectModelFamily(mod);
    const isPureFamilyAlias = Boolean(fam && mod === fam);

    if (isPureFamilyAlias) {
      const targetProv = prov || inferProviderForModel(mod);
      const providerLive =
        liveCatalog && targetProv && Array.isArray(liveCatalog[targetProv])
          ? liveCatalog[targetProv]
          : null;

      if (providerLive && providerLive.length > 0) {
        // F1: Only authorize the resolved live model when its family matches the requested
        // family (or explicit deprecation hydrogen -> helium). Never silently authorize a
        // provider default from a different family when the requested family is absent.
        const resolved = resolveLatestInFamily(mod, providerLive, targetProv);
        const resolvedFam = resolved?.model ? detectModelFamily(resolved.model) : null;
        const familyMatches =
          resolvedFam === fam || (fam === "hydrogen" && resolvedFam === "helium");
        if (resolved?.model && familyMatches) {
          exact.add(hasProvider ? `${prov}:${resolved.model}` : resolved.model);
        }
      } else {
        // F9: Offline mode (no liveCatalog for this provider): match by family alias.
        offlineFamilies.add(hasProvider ? `${prov}:${fam}` : fam);
        if (MODEL_ALIASES[mod]) {
          exact.add(hasProvider ? `${prov}:${MODEL_ALIASES[mod]}` : MODEL_ALIASES[mod]);
        }
      }
    } else {
      exact.add(hasProvider ? `${prov}:${mod}` : mod);
      if (MODEL_ALIASES[mod]) {
        exact.add(hasProvider ? `${prov}:${MODEL_ALIASES[mod]}` : MODEL_ALIASES[mod]);
      }
    }
  }

  return sawEntry ? { exact, offlineFamilies } : null;
}

function matchesAllowed(provider, model, allowed) {
  if (!allowed) return true;
  if (allowed.exact.has(model) || allowed.exact.has(`${provider}:${model}`)) {
    return true;
  }
  if (allowed.offlineFamilies.size > 0) {
    const fam = detectModelFamily(model);
    if (
      fam &&
      (allowed.offlineFamilies.has(fam) ||
        allowed.offlineFamilies.has(`${provider}:${fam}`))
    ) {
      return true;
    }
  }
  return false;
}

function isCandidateAllowed(candidate, targetTier, providerSet, allowedSet) {
  if (!providerSet.has(candidate.provider)) return false;
  if (candidate.model === "flash_lite" || candidate.model.includes("flash_lite")) {
    return false;
  }
  if (targetTier <= 3 && detectModelFamily(candidate.model) === "neon") {
    return false;
  }
  return matchesAllowed(candidate.provider, candidate.model, allowedSet);
}

/**
 * Filter out any older allowed model in the same provider+family when a newer
 * allowed model in that exact family is already present in the candidate list.
 */
function pruneSupersededSameFamily(candidates) {
  const bestByProvFamily = new Map();
  for (const c of candidates) {
    const fam = detectModelFamily(c.model);
    if (!fam) continue;
    const key = `${c.provider}:${fam}`;
    const prev = bestByProvFamily.get(key);
    if (
      !prev ||
      compareVersionTuples(parseVersionTuple(c.model), parseVersionTuple(prev.model)) > 0
    ) {
      bestByProvFamily.set(key, c);
    }
  }
  return candidates.filter((c) => {
    const fam = detectModelFamily(c.model);
    if (!fam) return true;
    const best = bestByProvFamily.get(`${c.provider}:${fam}`);
    return !best || compareVersionTuples(parseVersionTuple(c.model), parseVersionTuple(best.model)) >= 0;
  });
}

function expandTierCandidates(tierCandidates, liveCatalog, tier = null) {
  if (!liveCatalog || typeof liveCatalog !== "object") {
    return tierCandidates;
  }
  const expanded = [];
  const seen = new Set();
  for (const candidate of tierCandidates) {
    const liveModels = liveCatalog[candidate.provider];
    if (Array.isArray(liveModels) && liveModels.length > 0) {
      // F4: Expand Codex preferred families per tier (sol/astra/terra/luna) in priority order
      // while keeping gpt-6-luna as the offline static default.
      if (candidate.provider === "codex" && Number.isInteger(tier)) {
        const normalizedLive = liveModels
          .map(normalizeLiveEntry)
          .filter((e) => e && !isDisallowedLiveEntry(e));
        const preferredFamilies = CODEX_PREFERRED_FAMILIES[tier] || ["luna"];
        let emittedAny = false;
        for (const fam of preferredFamilies) {
          const matches = normalizedLive.filter(
            (e) => detectModelFamily(e.resolvedModel || e.id) === fam
          );
          if (matches.length > 0) {
            const best = pickBestLiveEntry(matches);
            const resolvedModel = best.resolvedModel || best.id;
            const key = `${candidate.provider}:${resolvedModel}`;
            if (!seen.has(key)) {
              seen.add(key);
              expanded.push({ ...candidate, model: resolvedModel });
            }
            emittedAny = true;
          }
        }
        if (emittedAny) continue;
      }

      const resolved = resolveLatestInFamily(
        candidate.model,
        liveModels,
        candidate.provider
      );
      // F5: Skip unavailable candidates (e.g. Antigravity has no live Gemini models).
      if (!resolved || !resolved.model) {
        continue;
      }
      const key = `${candidate.provider}:${resolved.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        expanded.push({ ...candidate, model: resolved.model });
      }
    } else {
      const key = `${candidate.provider}:${candidate.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        expanded.push({ ...candidate });
      }
    }
  }
  return expanded;
}

/**
 * Select the best model for a workflow role across 5 tiers x 3 providers.
 * Enforces:
 *   - Tiers 1-3 NEVER select gemini-4-neon or flash_lite.
 *   - When liveCatalog is provided, resolves every candidate to the latest live
 *     version in its family before checking allowedModels.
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
  liveCatalog = null,
  hardSlice = false,
} = {}) {
  const normRole = String(role || "worker").trim().toLowerCase();
  const targetTier = Number.isInteger(tier) ? tier : (ROLE_TO_TIER[normRole] || 3);
  const rawCandidates = ROUTING_TABLE[targetTier];
  if (!rawCandidates) {
    throw new Error(`Unsupported routing tier: ${targetTier}`);
  }

  const providerSet = new Set(
    availableProviders.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
  );
  const allowedSet = normalizeAllowedSet(allowedModels, liveCatalog);
  const resolvedCandidates = expandTierCandidates(rawCandidates, liveCatalog, targetTier);
  const eligible = pruneSupersededSameFamily(
    resolvedCandidates.filter((c) =>
      isCandidateAllowed(c, targetTier, providerSet, allowedSet)
    )
  );

  const isReviewRole = normRole === "review" || normRole === "verifier";
  const hasBuilder =
    builder && typeof builder.provider === "string" && builder.provider.trim().length > 0;
  const builderProvider = hasBuilder ? builder.provider.trim().toLowerCase() : null;
  const builderModel = hasBuilder
    ? normalizeModelId(builder.model, liveCatalog, builderProvider)
    : null;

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
    // F17 & F2: Never allow any Neon-family model on Tiers 1-3 regardless of role.
    if (
      providerSet.has(builderProvider) &&
      builderModel &&
      builderModel !== "flash_lite" &&
      !(targetTier <= 3 && detectModelFamily(builderModel) === "neon")
    ) {
      const builderAllowed = matchesAllowed(builderProvider, builderModel, allowedSet);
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
  if (targetTier <= 3 && detectModelFamily(chosen.model) === "neon") {
    throw new Error(
      `Routing invariant violated: tier ${targetTier} must never select a Neon-family model (${chosen.model}).`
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

/**
 * Probe all providers via discoverLiveModels and compute resolved latest models
 * for Tiers 1-5 across antigravity, claude, and codex.
 */
export function buildLiveRoutingReport(opts = {}) {
  const providers =
    Array.isArray(opts.providers) && opts.providers.length > 0
      ? opts.providers.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
      : DEFAULT_PROVIDERS;
  const discoverFn =
    typeof opts.discoverFn === "function"
      ? opts.discoverFn
      : (prov) => {
          if (opts.liveCatalog && Array.isArray(opts.liveCatalog[prov])) {
            return { ok: true, provider: prov, models: opts.liveCatalog[prov], error: null };
          }
          return discoverLiveModels(prov, opts);
        };

  const liveCatalog = {};
  const providerStatus = {};
  const unavailableProviders = [];

  for (const prov of providers) {
    const res = discoverFn(prov);
    if (res && res.ok && Array.isArray(res.models)) {
      liveCatalog[prov] = res.models;
      const defaultEntry = res.models.find((m) => m.isDefault);
      providerStatus[prov] = {
        ok: true,
        modelCount: res.models.length,
        defaultModel: defaultEntry ? defaultEntry.resolvedModel || defaultEntry.id : null,
        error: null,
      };
    } else {
      unavailableProviders.push(prov);
      providerStatus[prov] = {
        ok: false,
        modelCount: 0,
        defaultModel: null,
        error: res?.error || "unavailable",
      };
    }
  }

  const tiers = {};
  for (const tier of [1, 2, 3, 4, 5]) {
    const byProvider = {};
    for (const prov of providers) {
      const candidates = ROUTING_TABLE[tier].filter((c) => c.provider === prov);
      if (candidates.length === 0) continue;
      const resolved = expandTierCandidates(candidates, liveCatalog, tier).filter(
        (c) => !(tier <= 3 && detectModelFamily(c.model) === "neon")
      );
      if (resolved.length > 0) {
        byProvider[prov] = resolved.map((c) => ({
          model: c.model,
          effort: c.effort,
          source: Array.isArray(liveCatalog[prov]) ? "live" : "static-default",
        }));
      }
    }
    try {
      const primary = selectModelForRole({
        tier,
        availableProviders: providers,
        liveCatalog,
      });
      tiers[tier] = {
        tier,
        primary: {
          provider: primary.provider,
          model: primary.model,
          effort: primary.effort,
        },
        byProvider,
      };
    } catch (err) {
      tiers[tier] = {
        tier,
        primary: null,
        error: err instanceof Error ? err.message : String(err),
        byProvider,
      };
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    providers: providerStatus,
    unavailableProviders,
    tiers,
  };
}
