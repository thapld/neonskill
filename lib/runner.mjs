import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createDriver } from "./drivers.mjs";
import {
  checkNotOnBaseBranch,
  commitVerifiedChanges,
  getHeadSha,
  runGateDiff,
  runGateShip,
  runGateSpec,
} from "./gate.mjs";
import {
  parseCouncilCritique,
  parseCouncilRebuttal,
  parseReviewFile,
} from "./review-parser.mjs";
import {
  CARBON_HARD_QUOTAS,
  detectModelFamily,
  discoverLiveModels,
  resolveDesignCouncil,
  selectModelForRole,
} from "./routing.mjs";
import { validateDesignCouncil } from "./spec-parser.mjs";

export const STAGES = [
  "init",
  "scout",
  "plan_grill",
  "waiting_gate1",
  "spec_write",
  "council",
  "gate_spec",
  "slice",
  "gate_diff",
  "review",
  "scope_triage",
  "fix",
  "gate_ship",
  "waiting_gate2",
  "done",
];

const RUNS_SUBDIR = path.join(".neonskill", "runs");
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_WAIT_TIMEOUT_MS = 15 * 60 * 1000;

export function validateRunId(runId) {
  if (typeof runId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(runId)) {
    throw new Error(
      `Invalid run ID "${runId}". Must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.`
    );
  }
  return runId;
}

export function getRunStatePath(repoRoot, runId) {
  validateRunId(runId);
  return path.join(repoRoot, RUNS_SUBDIR, `${runId}.json`);
}

function generateRunId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const rand = crypto.randomBytes(3).toString("hex");
  return `run-${stamp}-${rand}`;
}

/**
 * F7: Generate a fresh deterministic spec path docs/specs/<YYYY-MM-DD>-<slug>/SPEC.md
 * without adopting unrelated older SPEC.md files.
 */
export function generateFreshSpecPath(repoRoot, goal) {
  const date = new Date().toISOString().slice(0, 10);
  const slugBase = String(goal || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "feature";

  let candidateDir = `${date}-${slugBase}`;
  let suffix = 2;
  while (fs.existsSync(path.join(repoRoot, "docs", "specs", candidateDir))) {
    candidateDir = `${date}-${slugBase}-${suffix}`;
    suffix += 1;
  }
  return `docs/specs/${candidateDir}/SPEC.md`;
}

export function saveRunState(repoRoot, state) {
  const filePath = getRunStatePath(repoRoot, state.runId);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  const tmpPath = path.join(
    dir,
    `.${state.runId}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
  fs.chmodSync(filePath, 0o600);
  return filePath;
}

export function loadRunState(repoRoot, runId) {
  const filePath = getRunStatePath(repoRoot, runId);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Run state not found: ${runId} (${filePath})`);
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function listRunStates(repoRoot) {
  const dir = path.join(repoRoot, RUNS_SUBDIR);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.startsWith("."))
    .sort();
  const states = [];
  for (const file of files) {
    try {
      states.push(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
    } catch {
      // Skip corrupt run files when listing.
    }
  }
  return states;
}

function recordEvent(state, stage, note) {
  state.history.push({
    stage,
    note,
    timestamp: new Date().toISOString(),
  });
}

function sleepSync(ms) {
  if (ms <= 0) return;
  const buf = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buf, 0, 0, ms);
}

function normalizeFindingKey(f) {
  const fl = String(f.fileLine || "").trim().toLowerCase();
  const sum = String(f.summary || f.title || "").trim().toLowerCase().slice(0, 120);
  return `${fl}::${sum}`;
}

function parseExplicitFindingId(rawId) {
  if (typeof rawId !== "string") return null;
  const m = rawId.trim().match(/^F(\d+)$/i);
  if (!m) return null;
  const num = Number.parseInt(m[1], 10);
  if (!Number.isInteger(num) || num <= 0) return null;
  return { id: `F${num}`, num };
}

const DEFECT_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "not", "are", "was",
  "into", "use", "fix", "add", "when", "has", "have", "can", "will", "should",
  "does", "line", "file", "code", "bug", "issue", "error", "new",
]);

function extractFilePathOnly(fileLine) {
  return String(fileLine || "").trim().toLowerCase().replace(/:\d+$/, "");
}

function tokenizeSummary(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((tok) => tok.length >= 3 && !DEFECT_STOP_WORDS.has(tok))
  );
}

function isSameDefect(existing, raw) {
  const sumA = String(existing.summary || "").trim().toLowerCase();
  const sumB = String(raw.summary || raw.title || "").trim().toLowerCase();
  if (sumA && sumB && sumA === sumB) return true;

  const fileA = extractFilePathOnly(existing.fileLine);
  const fileB = extractFilePathOnly(raw.fileLine);
  const tokA = tokenizeSummary(sumA);
  const tokB = tokenizeSummary(sumB);
  let shared = 0;
  for (const tok of tokA) {
    if (tokB.has(tok)) shared += 1;
  }
  const minSize = Math.min(tokA.size, tokB.size);
  const overlap = minSize > 0 ? shared / minSize : 0;

  if (fileA && fileB) {
    if (fileA === fileB) {
      return minSize === 0 || overlap >= 0.4;
    }
    return minSize >= 2 && overlap >= 0.7;
  }
  return minSize >= 1 && overlap >= 0.6;
}

/**
 * F6: Persistent F1..Fn ID tracking with content-aware collision protection.
 * - Preserves explicit reviewer IDs (F1..Fn) and keeps nextFindingSeq ahead of all seen IDs.
 * - Checks defect similarity when an explicit ID collides with an existing entry so a
 *   brand-new defect mislabeled with a locked or open ID gets a fresh F<nextFindingSeq>
 *   instead of being dropped or clobbering the original summary.
 * - Locks follow_up / not_a_problem permanently.
 * - Reopens previously fixed findings if explicitly re-reported with fix_now / unresolved sev 1-2.
 * - Transitions omitted previously fix_now findings from prior rounds to fixed when reviewComplete !== false.
 */
function ingestFindings(state, incomingFindings, { reviewComplete = true } = {}) {
  const byId = new Map();
  const byKey = new Map();
  for (const existing of state.findings) {
    byId.set(existing.id, existing);
    byKey.set(normalizeFindingKey(existing), existing);
    const parsedId = parseExplicitFindingId(existing.id);
    if (parsedId && parsedId.num >= state.nextFindingSeq) {
      state.nextFindingSeq = parsedId.num + 1;
    }
  }

  const seenIds = new Set();
  const collidedIds = new Set();

  for (const raw of incomingFindings) {
    const explicit = parseExplicitFindingId(raw.id);
    const key = normalizeFindingKey(raw);
    const explicitCandidate = explicit ? byId.get(explicit.id) || null : null;
    const incomingTriage =
      raw.triage || (raw.severity === 3 ? "follow_up" : "fix_now");
    let existing = null;
    let idCollision = false;

    if (explicitCandidate) {
      if (incomingTriage === "fixed" || isSameDefect(explicitCandidate, raw)) {
        // F30: Explicit [Fixed] / triage: Fixed for an existing ID always resolves that ID directly.
        existing = explicitCandidate;
      } else if (incomingTriage === "fix_now") {
        // Only split ID collisions when an incoming open defect collides with a locked or different defect.
        idCollision = true;
        collidedIds.add(explicitCandidate.id);
        existing = byKey.get(key) || null;
      } else {
        existing = explicitCandidate;
      }
    } else {
      existing = byKey.get(key) || null;
    }

    if (existing) {
      seenIds.add(existing.id);
      existing.lastSeenRound = state.round;
      if (raw.fileLine) {
        existing.fileLine = raw.fileLine;
      }
      if (existing.triage === "follow_up" || existing.triage === "not_a_problem") {
        // Permanently locked out of fix loops.
        continue;
      }
      const nextSummary = String(raw.summary || raw.title || "").trim();
      if (nextSummary) {
        existing.summary = nextSummary;
      }
      if (
        existing.triage === "fix_now" &&
        (incomingTriage === "fixed" ||
          incomingTriage === "follow_up" ||
          incomingTriage === "not_a_problem")
      ) {
        // F30 & F34: Honor explicit resolution (fixed) or demotion (follow_up / not_a_problem) on open IDs.
        existing.triage = incomingTriage;
      } else if (existing.triage === "fixed" && incomingTriage === "fix_now") {
        existing.triage = "fix_now";
      }
      continue;
    }

    let id;
    if (explicit && !byId.has(explicit.id) && !idCollision) {
      id = explicit.id;
      if (explicit.num >= state.nextFindingSeq) {
        state.nextFindingSeq = explicit.num + 1;
      }
    } else {
      id = `F${state.nextFindingSeq}`;
      state.nextFindingSeq += 1;
    }

    const severity = typeof raw.severity === "number" ? raw.severity : null;
    const triage = raw.triage || (severity === 3 ? "follow_up" : "fix_now");

    const entry = {
      id,
      fileLine: raw.fileLine || null,
      severity,
      summary: String(raw.summary || raw.title || id).trim(),
      triage,
      roundFound: state.round,
      lastSeenRound: state.round,
    };
    state.findings.push(entry);
    byId.set(id, entry);
    byKey.set(key, entry);
    seenIds.add(id);
  }

  if (reviewComplete && state.round > 1) {
    for (const existing of state.findings) {
      if (
        existing.triage === "fix_now" &&
        existing.roundFound < state.round &&
        !seenIds.has(existing.id) &&
        !collidedIds.has(existing.id)
      ) {
        existing.triage = "fixed";
      }
    }
  }
}

function computeFailureSignature(openFixNow, extraError = "") {
  if (openFixNow.length > 0) {
    return openFixNow
      .map((f) => `${f.fileLine || "?"}|${String(f.summary || "").toLowerCase().slice(0, 80)}`)
      .sort()
      .join("||");
  }
  const err = String(extraError || "").trim();
  if (!err) return "";
  return err.split(/\r?\n/).slice(0, 2).join(" | ").slice(0, 160);
}

function getRoutingContext(state, opts) {
  return {
    availableProviders:
      opts.availableProviders || state.availableProviders || ["antigravity", "codex", "claude"],
    allowedModels: opts.allowedModels || state.allowedModels || null,
    liveCatalog: opts.liveCatalog || state.liveCatalog || null,
    builder: state.builder || null,
  };
}

function compactLiveCatalog(catalog) {
  if (!catalog || typeof catalog !== "object") return null;
  const out = {};
  for (const [prov, models] of Object.entries(catalog)) {
    if (!Array.isArray(models) || models.length === 0) continue;
    out[prov] = models
      .map((m) => {
        if (typeof m === "string") {
          return { id: m, resolvedModel: m, isDefault: false };
        }
        const entry = {
          id: m.id,
          resolvedModel: m.resolvedModel || m.id,
          isDefault: Boolean(m.isDefault),
        };
        if (Array.isArray(m.efforts) && m.efforts.length > 0) {
          entry.efforts = m.efforts
            .map((e) => (typeof e === "string" ? e : e?.value))
            .filter(Boolean);
        }
        return entry;
      })
      .filter((m) => m.id);
  }
  return Object.keys(out).length > 0 ? out : null;
}

function resolveLiveCatalogForRun(providers, opts = {}) {
  if (opts.liveCatalog && typeof opts.liveCatalog === "object") {
    return compactLiveCatalog(opts.liveCatalog);
  }
  if (opts.noLiveProbe) return null;
  if (opts.stepHandlers && typeof opts.discoverFn !== "function") return null;
  if (opts.dryRun && typeof opts.discoverFn !== "function") return null;
  const discoverFn =
    typeof opts.discoverFn === "function" ? opts.discoverFn : discoverLiveModels;
  const catalog = {};
  for (const prov of providers || ["antigravity", "codex", "claude"]) {
    const res = discoverFn(prov);
    if (res && res.ok && Array.isArray(res.models) && res.models.length > 0) {
      catalog[prov] = res.models;
    }
  }
  return compactLiveCatalog(catalog);
}

/**
 * F13: Merge persisted gate CLI flags from run state with any explicit overrides.
 */
function getEffectiveCliOverrides(state, opts) {
  const merged = {};
  if (state.baseBranch) merged.baseBranch = state.baseBranch;
  if (state.testCmd) merged.testCmd = state.testCmd;
  if (state.formatCmd) merged.formatCmd = state.formatCmd;
  if (state.lintCmd) merged.lintCmd = state.lintCmd;
  const extra = opts.cliOverrides || {};
  for (const key of ["baseBranch", "testCmd", "formatCmd", "lintCmd", "secretScan"]) {
    if (extra[key] !== undefined && extra[key] !== null && extra[key] !== "") {
      merged[key] = extra[key];
    }
  }
  return merged;
}

function getEffectiveRepoRoot(state, repoRoot) {
  return state.worktreePath || repoRoot;
}

function captureOrcaMetadata(state, res) {
  if (res?.worktreeId && !state.worktreeId) {
    state.worktreeId = res.worktreeId;
  }
  if (res?.worktreePath && !state.worktreePath) {
    state.worktreePath = res.worktreePath;
  }
}

function parseReviewFailClosed(effectiveRepoRoot) {
  const reviewPath = path.join(effectiveRepoRoot, "REVIEW.md");
  const parsed = parseReviewFile(reviewPath);
  if (!parsed.exists) {
    return {
      ok: false,
      error: `REVIEW.md not found at ${reviewPath} (fail-closed).`,
      parsed,
    };
  }
  if (parsed.unparsedFindingsWarning) {
    return {
      ok: false,
      error: `REVIEW.md failed closed: ${parsed.unparsedFindingsWarning}`,
      parsed,
    };
  }
  const isVerdictOnlyParseError =
    parsed.parseError && parsed.parseError === `REVIEW.md verdict is ${parsed.verdict}`;
  if (parsed.parseError && !isVerdictOnlyParseError) {
    return {
      ok: false,
      error: `REVIEW.md failed closed: ${parsed.parseError}`,
      parsed,
    };
  }
  const hasOpenFindings =
    parsed.openFixNow.length > 0 || parsed.legacySev12Count > 0;
  // F21: VERDICT: REJECT with >= 1 parseable open finding enters scope_triage -> fix -> re-review.
  if (parsed.verdict && parsed.verdict !== "PASS") {
    if (parsed.verdict === "REJECT" && hasOpenFindings) {
      return { ok: true, parsed };
    }
    return {
      ok: false,
      error:
        parsed.verdict === "REJECT" || parsed.verdict === "HOLD"
          ? `REVIEW.md verdict is ${parsed.verdict} with 0 parseable open findings (fail-closed).`
          : `REVIEW.md verdict is ${parsed.verdict}.`,
      parsed,
    };
  }
  if (parsed.parseError) {
    return {
      ok: false,
      error: `REVIEW.md failed closed: ${parsed.parseError}`,
      parsed,
    };
  }
  return { ok: true, parsed };
}

function stampReviewedHead(effectiveRepoRoot, state, parsed, opts, driver) {
  if (opts?.dryRun || driver?.dryRun) return;
  if (parsed.openFixNow.length > 0 || parsed.legacySev12Count > 0) return;
  if (parsed.verdict && parsed.verdict !== "PASS") return;
  const headSha = getHeadSha(effectiveRepoRoot);
  if (!headSha) return;
  state.reviewedHead = headSha;
  const reviewPath = path.join(effectiveRepoRoot, "REVIEW.md");
  if (fs.existsSync(reviewPath) && !parsed.reviewedHead) {
    const existing = fs.readFileSync(reviewPath, "utf8");
    if (!/^\s*(?:[-*]\s+)?\*{0,2}Reviewed-HEAD\*{0,2}\s*:/im.test(existing)) {
      const sep = existing.endsWith("\n") ? "" : "\n";
      fs.writeFileSync(reviewPath, `${existing}${sep}\nReviewed-HEAD: ${headSha}\n`, "utf8");
    }
  }
}

function makeDefaultStepHandlers(repoRoot, opts) {
  const driver =
    opts.driverInstance ||
    createDriver(opts.driver || "direct", {
      dryRun: Boolean(opts.dryRun),
      allowWrites: Boolean(opts.allowWrites || opts.yolo),
    });

  const runDriverRole = (state, role, roleSpec, prompt, worktreeSuffix) => {
    const cwd = getEffectiveRepoRoot(state, repoRoot);
    const res = driver.runRole({
      role,
      roleSpec,
      prompt,
      cwd,
      worktreeName: `${state.runId}-${worktreeSuffix}`,
      existingWorktree: state.driver === "orca" ? state.worktreeId || null : null,
      parentWorktree: state.driver === "orca" && !state.worktreeId ? repoRoot : null,
      itemId: state.itemId || null,
      allowWrites: Boolean(opts.allowWrites ?? opts.yolo ?? state.allowWrites),
    });
    if (state.driver === "orca") {
      captureOrcaMetadata(state, res);
    }
    return res;
  };

  return {
    driver,
    scout(state) {
      const roleSpec = selectModelForRole({ role: "scout", ...getRoutingContext(state, opts) });
      const res = runDriverRole(
        state,
        "scout",
        roleSpec,
        `Scout repository for goal: ${state.goal}. Return concise path:line map.`,
        "work"
      );
      return {
        ...res,
        summary: res.text,
        error: res.stderr,
      };
    },
    plan_grill(state) {
      const roleSpec = selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const res = runDriverRole(
        state,
        "plan",
        roleSpec,
        `Run neon-plan Adaptive Grill for goal: ${state.goal}. Return GRILL_QUESTIONS block.`,
        "work"
      );
      return {
        ...res,
        grillQuestions: res.grillQuestions || [],
        summary: res.text,
        error: res.stderr,
      };
    },
    spec_write(state) {
      const roleSpec = selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const answersText = state.grillAnswers ? JSON.stringify(state.grillAnswers) : "none";
      const res = runDriverRole(
        state,
        "spec_write",
        roleSpec,
        `Write SPEC.md to exact path \`${state.specPath}\` for goal: ${state.goal}. Locked Grill answers: ${answersText}`,
        "work"
      );
      return {
        ...res,
        specPath: state.specPath,
        error: res.stderr,
      };
    },
    council_draft(state) {
      const roleSpec = state.council?.lead || selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const res = runDriverRole(
        state,
        "spec_write",
        roleSpec,
        `Design Council Lead (Round 1): Draft/refine \`${state.specPath}\` for goal: ${state.goal}. Record key invariants, contracts, and trade-offs clearly.`,
        "work"
      );
      return {
        ...res,
        summary: res.text,
        error: res.stderr,
      };
    },
    council_critique(state) {
      const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
      const roleSpec =
        state.council?.challenger ||
        selectModelForRole({
          role: "verifier",
          builder: state.council?.lead || null,
          ...getRoutingContext(state, opts),
        });
      const round = state.council?.round || 1;
      const outPath = getCouncilArtifactPath(effectiveRoot, state.specPath, `council-r${round}.md`);
      const outDisplay = path.relative(effectiveRoot, outPath).replace(/\\/g, "/") || outPath;
      const priorChallenges = formatCouncilChallenges(state.council?.challenges || []);
      const rebuttalNote =
        round >= 2
          ? ` Also review the Round 2 Lead rebuttal in council-r2-rebuttal.md and mark every resolved challenge explicitly with [resolved].${priorChallenges ? `\nPrior challenges to verify:\n${priorChallenges}\n` : ""}`
          : "";
      // F28: Direct driver runs headless plan/sandbox mode where file writes are denied.
      const outputInstruction =
        driver?.name === "direct" || state.driver === "direct"
          ? `Do NOT run shell commands or write/edit files. Return your full critique directly as plain reply text — do NOT wrap your response in a markdown code fence.`
          : `Write your full critique to exact path \`${outDisplay}\`.`;
      const res = runDriverRole(
        state,
        "verifier",
        roleSpec,
        `Design Council Challenger (Round ${round}/2, read-only): Audit \`${state.specPath}\` against the codebase.${rebuttalNote} ${outputInstruction} Use canonical format \`C1 [file:line]: <concrete issue>\` for any challenge and end with bare VERDICT: CONVERGED, VERDICT: CHALLENGE, or VERDICT: DISAGREE.`,
        "work"
      );
      if (res.dryRun && !res.text) {
        return { ...res, text: "VERDICT: CONVERGED\n" };
      }
      return {
        ...res,
        text: res.text,
        error: res.stderr,
      };
    },
    council_rebuttal(state) {
      const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
      const roleSpec = state.council?.lead || selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const outPath = getCouncilArtifactPath(effectiveRoot, state.specPath, "council-r2-rebuttal.md");
      const outDisplay = path.relative(effectiveRoot, outPath).replace(/\\/g, "/") || outPath;
      const challengesText = formatCouncilChallenges(state.council?.challenges || []);
      // F29 & F31: Direct forbids shell commands while keeping SPEC.md file-edit instruction.
      // Orca allows `orca orchestration send` so the worker can report completion.
      const outputInstruction =
        driver?.name === "direct" || state.driver === "direct"
          ? `Do NOT run shell commands. Update \`${state.specPath}\` directly with your file-edit tools for every Accept, then return your rebuttal as plain reply text (no surrounding code fence)`
          : `Do NOT run shell commands except reporting completion via orca orchestration send. Update \`${state.specPath}\` and write your rebuttal to exact path \`${outDisplay}\``;
      const res = runDriverRole(
        state,
        "spec_write",
        roleSpec,
        `Design Council Lead (Round 2 rebuttal): ${outputInstruction} using one canonical line per challenge:\n  C<n>: Accept — <change made>\n  C<n>: Counter — <evidence>\n  C<n>: Open Trade-off — <competing options>\nChallenges:\n${challengesText}`,
        "work"
      );
      return {
        ...res,
        text: res.text,
        error: res.stderr,
      };
    },
    council_security(state) {
      const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
      const secPlan = resolveSecurityStepPlan(state, opts);
      const advisors = secPlan.advisors;
      if (advisors.length === 0) {
        return {
          ok: false,
          error: secPlan.reverifyReason
            ? secPlan.reverifyReason
            : "T5 security audit requested (--security-audit) but no eligible security advisor (claude:fable / gemini-4-carbon) is available in available ∩ allowed.",
        };
      }
      const secFilename = getSecurityArtifactFilename(state);
      const outPath = getCouncilArtifactPath(effectiveRoot, state.specPath, secFilename);
      const outDisplay = path.relative(effectiveRoot, outPath).replace(/\\/g, "/") || outPath;
      const priorBlockers = formatCouncilChallenges(state.council?.challenges || []);
      // F8 & F8-body: Embed prior security blockers + reference pass 1 report under Orca.
      const pass1Ref =
        driver?.name === "orca" || state.driver === "orca"
          ? " (see council-security-r1.md)"
          : "";
      const reconfirmNote = state.council?.securityPendingReconfirm
        ? ` Re-verify that ALL prior security challenges below${pass1Ref} are resolved in \`${state.specPath}\` and council-r2-rebuttal.md:\n${priorBlockers}\n`
        : "";
      // F25 & v3.2.6: Build narrow-scope, <=60 tool-call budget prompt; direct forbids shell/file writes.
      const isDirect = driver?.name === "direct" || state.driver === "direct";
      const prompt = buildCouncilSecurityPrompt(state, {
        isDirect,
        outDisplay,
        reconfirmNote,
        reverifyReason: secPlan.reverifyReason,
      });

      let lastRes = null;
      let lastAdvisor = advisors[0];
      for (const advisor of advisors) {
        // Defense-in-depth hard cap: never invoke gemini-4-carbon more than once per deliverable.
        const currentCarbonRuns = Number.isInteger(state.council?.carbonSecurityRuns)
          ? state.council.carbonSecurityRuns
          : 0;
        if (
          isCarbonModel(advisor) &&
          currentCarbonRuns >= CARBON_HARD_QUOTAS.maxRunsPerDeliverable
        ) {
          continue;
        }
        lastAdvisor = advisor;
        if (isCarbonModel(advisor)) {
          state.council.carbonSecurityRuns = currentCarbonRuns + 1;
          saveRunState(repoRoot, state);
        }
        const res = runDriverRole(state, "verifier", advisor, prompt, "work");
        lastRes = res;
        if (res.pending) {
          return { ...res, advisor };
        }
        if (res.dryRun && !res.text) {
          return { ...res, advisor, text: "VERDICT: CONVERGED\n" };
        }
        const fileExistsNonEmpty =
          fs.existsSync(outPath) && fs.readFileSync(outPath, "utf8").trim().length > 0;
        if (res.ok && (fileExistsNonEmpty || (res.text && res.text.trim()))) {
          return { ...res, advisor, text: res.text, error: res.stderr };
        }
        if (driver?.name === "orca") {
          break;
        }
      }
      return {
        ...(lastRes || { ok: false }),
        advisor: lastAdvisor,
        text: lastRes?.text || "",
        error: lastRes?.stderr || "T5 security specialist returned empty output",
      };
    },
    gate_spec(state) {
      return runGateSpec(getEffectiveRepoRoot(state, repoRoot), state.specPath);
    },
    slice(state) {
      const roleSpec = selectModelForRole({ role: "slice", ...getRoutingContext(state, opts) });
      state.builder = { provider: roleSpec.provider, model: roleSpec.model };
      const res = runDriverRole(
        state,
        "slice",
        roleSpec,
        `Execute slice from ${state.specPath} for goal: ${state.goal}.`,
        "work"
      );
      return {
        ...res,
        summary: res.text,
        error: res.stderr,
      };
    },
    gate_diff(state) {
      return runGateDiff(getEffectiveRepoRoot(state, repoRoot), state.specPath, {
        test: true,
        cliOverrides: getEffectiveCliOverrides(state, opts),
      });
    },
    review(state) {
      const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
      // F3: Remove any pre-existing REVIEW.md before invoking reviewer so stale PASS cannot pass.
      const reviewPath = path.join(effectiveRoot, "REVIEW.md");
      if (!opts.dryRun && !driver.dryRun && fs.existsSync(reviewPath)) {
        fs.rmSync(reviewPath, { force: true });
      }
      const roleSpec = selectModelForRole({
        role: "review",
        ...getRoutingContext(state, opts),
      });
      const openList = state.findings
        .filter((f) => f.triage === "fix_now")
        .map((f) => `- ${f.id} (${f.fileLine || "?"}): ${f.summary}`)
        .join("\n");
      const lockedList = state.findings
        .filter((f) => f.triage !== "fix_now")
        .map((f) => `- ${f.id} (${f.triage}, ${f.fileLine || "?"}): ${f.summary}`)
        .join("\n");
      const openNote = openList ? `\nPreviously open findings:\n${openList}\n` : "";
      const lockedNote = lockedList
        ? `\nLocked/closed IDs — DO NOT reuse for new defects:\n${lockedList}\n`
        : "";
      const res = runDriverRole(
        state,
        "review",
        roleSpec,
        `Run neon-review against ${state.specPath}.${openNote}${lockedNote}Write REVIEW.md with structured F1..Fn findings and VERDICT: PASS or VERDICT: REJECT.`,
        "work"
      );
      if (res.pending) {
        return { ...res, roleSpec };
      }
      if (!res.ok) {
        return { ok: false, roleSpec, error: res.stderr || "reviewer exited non-zero" };
      }
      // F3 & F21: Fail closed on missing/unparseable/0-finding REJECT; allow REJECT with open findings to enter fix.
      const check = parseReviewFailClosed(effectiveRoot);
      if (!check.ok) {
        return {
          ok: false,
          roleSpec,
          error: check.error,
        };
      }
      stampReviewedHead(effectiveRoot, state, check.parsed, opts, driver);
      return {
        ok: true,
        roleSpec,
        findings: check.parsed.findings,
        lessons: check.parsed.lessons,
        verdict: check.parsed.verdict,
      };
    },
    fix(state, openFixNow) {
      const roleSpec = selectModelForRole({ role: "fix", ...getRoutingContext(state, opts) });
      const ids = openFixNow.map((f) => `${f.id} (${f.fileLine || "?"}): ${f.summary}`).join("\n");
      const res = runDriverRole(
        state,
        "fix",
        roleSpec,
        `Run neon-fix on open Fix now findings only:\n${ids}`,
        "work"
      );
      return {
        ...res,
        summary: res.text,
        error: res.stderr,
      };
    },
    gate_ship(state) {
      const followUps = state.findings.filter((f) => f.triage === "follow_up");
      return runGateShip(getEffectiveRepoRoot(state, repoRoot), state.specPath, {
        execute: false,
        extraFollowUps: followUps,
        expectedReviewedHead: state.reviewedHead || undefined,
        cliOverrides: getEffectiveCliOverrides(state, opts),
      });
    },
  };
}

function isCarbonModel(advisor) {
  return Boolean(advisor && detectModelFamily(advisor.model) === "carbon");
}

export function buildCouncilSecurityPrompt(
  state,
  {
    isDirect = false,
    outDisplay = "council-security-r1.md",
    reconfirmNote = "",
    reverifyReason = null,
  } = {}
) {
  const { maxToolCalls, maxScopedFiles, reverifyModel } = CARBON_HARD_QUOTAS;
  const scopeLock = `Scope lock: inspect ONLY \`${state.specPath}\`, \`git diff origin/main...HEAD\` (when available), and <= ${maxScopedFiles} specific sensitive files — NEVER audit the entire repository. Hard budget: <= ${maxToolCalls} tool calls. Follow-up delta re-verification after fixes uses ${reverifyModel} (high), never a 2nd gemini-4-carbon run.`;
  const reasonNote = reverifyReason ? ` (${reverifyReason})` : "";
  if (isDirect) {
    return `T5 Security Specialist Audit (read-only)${reasonNote}: Do NOT run shell commands or write/edit files. ${scopeLock} Return your full security critique directly as plain reply text (no surrounding code fence). Inspect \`${state.specPath}\` and referenced files directly for auth, billing, migration, concurrency, crypto, and multi-tenant risks.${reconfirmNote} Output VERDICT: CHALLENGE with canonical lines \`C1 [file:line]: <concrete issue>\` if blockers exist, else bare VERDICT: CONVERGED (with zero challenges).`;
  }
  return `T5 Security Specialist Audit (read-only)${reasonNote}: Do NOT run shell commands except reporting completion via orca orchestration send. ${scopeLock} Inspect \`${state.specPath}\` and referenced files directly for auth, billing, migration, concurrency, crypto, and multi-tenant risks.${reconfirmNote} Write your report to exact path \`${outDisplay}\`. Output VERDICT: CHALLENGE with canonical lines \`C1 [file:line]: <concrete issue>\` if blockers exist, else bare VERDICT: CONVERGED (with zero challenges).`;
}

function resolveSecurityStepPlan(state, opts = {}) {
  const configured = Array.isArray(state.council?.securityAdvisors)
    ? state.council.securityAdvisors
    : [];
  const carbonRuns = Number.isInteger(state.council?.carbonSecurityRuns)
    ? state.council.carbonSecurityRuns
    : 0;
  if (carbonRuns < CARBON_HARD_QUOTAS.maxRunsPerDeliverable) {
    return { advisors: configured, reverifyReason: null };
  }

  // Hard cap reached (<= 1 gemini-4-carbon run per deliverable):
  // NEVER spawn a 2nd Carbon run; route delta re-verification to gemini-4-neon (high),
  // falling back to non-Carbon specialist (e.g. claude:fable high) if Neon is unavailable.
  const reverifyCandidates = [];
  let t4Pick = null;
  try {
    const picked = selectModelForRole({
      role: "review",
      tier: 4,
      ...getRoutingContext(state, opts),
    });
    if (picked && !isCarbonModel(picked)) {
      t4Pick = {
        agent: picked.agent,
        provider: picked.provider,
        model: picked.model,
        effort: "high",
        tier: 4,
        freshContext: true,
      };
    }
  } catch {
    // Fall through to lead / non-Carbon security advisors.
  }

  if (state.council?.lead && detectModelFamily(state.council.lead.model) === "neon") {
    reverifyCandidates.push({
      agent: state.council.lead.agent,
      provider: state.council.lead.provider,
      model: state.council.lead.model,
      effort: "high",
      tier: 4,
      freshContext: true,
    });
  } else if (t4Pick && detectModelFamily(t4Pick.model) === "neon") {
    reverifyCandidates.push(t4Pick);
  }

  for (const adv of configured) {
    if (isCarbonModel(adv)) continue;
    if (!reverifyCandidates.some((c) => c.provider === adv.provider && c.model === adv.model)) {
      reverifyCandidates.push(adv);
    }
  }

  if (
    t4Pick &&
    !reverifyCandidates.some((c) => c.provider === t4Pick.provider && c.model === t4Pick.model)
  ) {
    reverifyCandidates.push(t4Pick);
  }

  const primary = reverifyCandidates[0] || null;
  const reverifyReason = primary
    ? `Carbon hard cap (${carbonRuns}/${CARBON_HARD_QUOTAS.maxRunsPerDeliverable}) reached; delta re-verification routed to ${primary.provider}:${primary.model} (${primary.effort}) instead of a 2nd gemini-4-carbon run.`
    : `Carbon hard cap (${carbonRuns}/${CARBON_HARD_QUOTAS.maxRunsPerDeliverable}) reached; no non-Carbon re-verifier available.`;
  return { advisors: reverifyCandidates, reverifyReason };
}

function getSecurityArtifactFilename(state) {
  // F8: Distinct filename per security pass so pass 2 never overwrites pass 1's report.
  const pass = state.council?.securityPendingReconfirm || (state.council?.securityPass || 0) >= 2 ? 2 : 1;
  return `council-security-r${pass}.md`;
}

function formatCouncilChallenges(challenges = []) {
  // F8-body: Carry full challenge body (not only first line) into rebuttal and pass-2 prompts.
  return challenges
    .map((c) => {
      const detail = c.body && c.body.trim().length > String(c.summary || "").trim().length
        ? c.body.trim()
        : (c.summary || c.id);
      return `- ${c.id}${c.fileLine ? ` [${c.fileLine}]` : ""}: ${detail}`;
    })
    .join("\n");
}
function getCouncilArtifactPath(effectiveRoot, specPath, filename) {
  const absSpec = path.isAbsolute(specPath)
    ? specPath
    : path.resolve(effectiveRoot, specPath);
  const specDir = path.dirname(absSpec);
  return path.join(specDir, filename);
}

function recordCouncilArtifact(effectiveRoot, state, absPath) {
  const rel = path.relative(effectiveRoot, absPath).replace(/\\/g, "/");
  const display = rel && !rel.startsWith("..") ? rel : absPath;
  if (!state.council.artifacts.includes(display)) {
    state.council.artifacts.push(display);
  }
  return display;
}

function removeCouncilArtifact(effectiveRoot, state, filename, opts, driver) {
  if (opts?.dryRun || driver?.dryRun) return;
  const absPath = getCouncilArtifactPath(effectiveRoot, state.specPath, filename);
  if (fs.existsSync(absPath)) {
    fs.rmSync(absPath, { force: true });
  }
}

function computeFileSha256(absPath) {
  if (!absPath || !fs.existsSync(absPath)) return null;
  const buf = fs.readFileSync(absPath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function readOrWriteCouncilArtifact(effectiveRoot, state, filename, text, opts, driver) {
  const absPath = getCouncilArtifactPath(effectiveRoot, state.specPath, filename);
  // F1: Prefer non-empty artifact file written by the worker (never overwrite with status JSON).
  if (fs.existsSync(absPath)) {
    const fileContent = fs.readFileSync(absPath, "utf8");
    if (fileContent.trim()) {
      recordCouncilArtifact(effectiveRoot, state, absPath);
      return { text: fileContent, path: absPath };
    }
  }
  // F1 & F20: Under live Orca driver, worker-show returns status JSON only — NEVER treat it as critique text.
  // Allow dry-run placeholder text when dryRun is active.
  if (!opts?.dryRun && !driver?.dryRun && (driver?.name === "orca" || state.driver === "orca")) {
    return { text: "", path: absPath };
  }
  if (text && String(text).trim()) {
    if (!opts?.dryRun && !driver?.dryRun) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, String(text), "utf8");
      recordCouncilArtifact(effectiveRoot, state, absPath);
    }
    return { text: String(text), path: absPath };
  }
  return { text: "", path: absPath };
}

function buildCouncilGrillQuestions(unresolved = [], openTradeOffs = []) {
  const questions = [];
  for (const c of unresolved) {
    questions.push({
      id: c.id,
      question: `Design Council unresolved ${c.id}${c.fileLine ? ` (${c.fileLine})` : ""}: ${c.summary}`,
      options: [
        "(Recommended) Accept Challenger revision and update SPEC.md",
        "Keep Lead design and record rationale in DECISIONS.md",
        "Defer this scope item to follow-up",
      ],
    });
  }
  for (const t of openTradeOffs) {
    if (questions.some((q) => q.id === t.id)) continue;
    questions.push({
      id: t.id,
      question: `Design Council open trade-off ${t.id}: ${t.summary}`,
      options: [
        "(Recommended) Pick Option A and record in DECISIONS.md",
        "Pick Option B and update SPEC.md",
      ],
    });
  }
  return questions;
}

function isCouncilResolvedInSpec(effectiveRoot, specPath, specHashAtHalt = null) {
  if (!specPath) return false;
  const absSpec = path.isAbsolute(specPath)
    ? specPath
    : path.resolve(effectiveRoot, specPath);
  if (!fs.existsSync(absSpec)) return false;
  // F5: Only accept explicit `escalated-to-owner` AND a changed SPEC.md hash relative to halt.
  if (specHashAtHalt) {
    const currentHash = computeFileSha256(absSpec);
    if (!currentHash || currentHash === specHashAtHalt) {
      return false;
    }
  }
  const text = fs.readFileSync(absSpec, "utf8");
  const dc = validateDesignCouncil(text, null);
  return dc.ok && dc.present && dc.status === "escalated-to-owner";
}

function haltCouncilNeedsOwner(
  repoRoot,
  state,
  driver,
  unresolved,
  openTradeOffs = [],
  haltStage = "t4_disagreement"
) {
  const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
  const absSpec = state.specPath
    ? (path.isAbsolute(state.specPath) ? state.specPath : path.resolve(effectiveRoot, state.specPath))
    : null;
  state.council.specHashAtHalt = computeFileSha256(absSpec);
  state.council.haltStage = haltStage;
  state.council.unresolved = unresolved;
  state.council.openTradeOffs = openTradeOffs;
  state.council.grillQuestions = buildCouncilGrillQuestions(unresolved, openTradeOffs);
  state.council.status = "needs_owner";
  state.council.step = "done";
  state.status = "needs_owner";
  state.haltReason = "council_disagreement";
  state.escalationCommand = `Update SPEC.md (with 'Design Council: escalated-to-owner') and DECISIONS.md, then run: neonskill run resume ${state.runId} --council-resolved`;
  if (driver?.name === "orca" && state.itemId) {
    state.gateInfo = driver.surfaceGate({
      gateType: "gate1",
      itemId: state.itemId,
      ask: `Design Council reached Round 2 cap with ${state.council.grillQuestions.length} unresolved item(s). Choose direction for ${state.specPath}.`,
      options: state.council.grillQuestions.map((q) => q.question),
      summary: `Run ${state.runId} halted at council_disagreement`,
      cwd: effectiveRoot,
    });
  }
  recordEvent(
    state,
    "council",
    `Round ${state.council.round}/${state.council.maxRounds} cap reached with ${unresolved.length} unresolved challenge(s) and ${openTradeOffs.length} open trade-off(s); paused as needs_owner (council_disagreement).`
  );
  saveRunState(repoRoot, state);
}

function buildInitialCouncilState(enabled, councilPlan, securityAudit, preferredLead = null) {
  if (!enabled) {
    return {
      enabled: false,
      securityAudit: false,
      status: "disabled",
      step: "done",
      round: 0,
      maxRounds: 2,
      preferredLead: null,
      lead: null,
      challenger: null,
      crossProvider: false,
      fallbackReason: null,
      securityAdvisors: [],
      securityDone: false,
      securityPendingReconfirm: false,
      securityPass: 0,
      carbonSecurityRuns: 0,
      securityReverifyReason: null,
      securityOwnerAccepted: false,
      haltStage: null,
      ownerResolvedAt: null,
      specHashAtHalt: null,
      challenges: [],
      unresolved: [],
      openTradeOffs: [],
      grillQuestions: [],
      artifacts: [],
    };
  }
  return {
    enabled: true,
    securityAudit: Boolean(securityAudit),
    status: "pending",
    step: "draft",
    round: 0,
    maxRounds: councilPlan.maxRounds || 2,
    preferredLead: preferredLead || null,
    lead: councilPlan.lead,
    challenger: councilPlan.challenger,
    crossProvider: Boolean(councilPlan.crossProvider),
    fallbackReason: councilPlan.fallbackReason || null,
    securityAdvisors: councilPlan.securityAdvisors || [],
    securityDone: false,
    securityPendingReconfirm: false,
    securityPass: 0,
    carbonSecurityRuns: 0,
    securityReverifyReason: null,
    securityOwnerAccepted: false,
    haltStage: null,
    ownerResolvedAt: null,
    specHashAtHalt: null,
    challenges: [],
    unresolved: [],
    openTradeOffs: [],
    grillQuestions: [],
    artifacts: [],
  };
}

function handleWaitingWorker(repoRoot, state, driver, opts) {
  const active = state.activeWorker;
  if (!active || !active.dispatchId || typeof driver.checkWorker !== "function") {
    state.status = "failed";
    state.haltReason = "Active worker state is invalid or driver lacks checkWorker().";
    recordEvent(state, state.stage, state.haltReason);
    saveRunState(repoRoot, state);
    return { done: true };
  }

  const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);
  const pollIntervalMs = Number.isInteger(opts.pollIntervalMs)
    ? opts.pollIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  const waitTimeoutMs = Number.isInteger(opts.waitTimeoutMs)
    ? opts.waitTimeoutMs
    : DEFAULT_WAIT_TIMEOUT_MS;
  const deadline = Date.now() + waitTimeoutMs;

  let check = driver.checkWorker(active.dispatchId, { cwd: effectiveRoot });
  while (opts.wait && !check.settled && Date.now() < deadline) {
    sleepSync(pollIntervalMs);
    check = driver.checkWorker(active.dispatchId, { cwd: effectiveRoot });
  }

  if (!check.settled) {
    state.status = "waiting_worker";
    saveRunState(repoRoot, state);
    return { done: true };
  }

  if (typeof driver.releaseWorker === "function") {
    driver.releaseWorker(active.dispatchId, { cwd: effectiveRoot });
  }

  const finishedStage = active.stage;
  state.activeWorker = null;

  if (!check.succeeded) {
    state.status = "failed";
    state.haltReason = `Worker ${active.dispatchId} for stage ${finishedStage} failed (state=${check.state})${check.stderr ? `: ${check.stderr}` : ""}`;
    recordEvent(state, finishedStage, state.haltReason);
    saveRunState(repoRoot, state);
    return { done: true };
  }

  // Finalize the completed async worker stage.
  if (finishedStage === "scout") {
    recordEvent(state, "scout", `Worker ${active.dispatchId} completed scout`);
    state.stage = "plan_grill";
  } else if (finishedStage === "plan_grill") {
    state.grillQuestions = Array.isArray(check.grillQuestions) ? check.grillQuestions : [];
    if (state.skipGrill || (opts.skipGrill && state.grillQuestions.length === 0)) {
      recordEvent(state, "plan_grill", "Grill skipped by explicit opt-out");
      state.stage = "spec_write";
    } else if (state.grillQuestions.length > 0 || !state.grillAnswers) {
      const gateInfo = driver.surfaceGate({
        gateType: "gate1",
        itemId: state.itemId || (driver.dryRun ? `${state.runId}-gate1` : null),
        ask: "Answer Gate 1 Grill questions before writing SPEC.md",
        options: state.grillQuestions.map((q) =>
          typeof q === "string" ? q : q.question || String(q)
        ),
        summary: `Run ${state.runId} awaiting Gate 1 answers`,
        cwd: effectiveRoot,
      });
      if (gateInfo && gateInfo.ok === false) {
        state.status = "failed";
        state.haltReason = `Gate 1 surface failed: ${gateInfo.error || "unknown error"}`;
        recordEvent(state, "waiting_gate1", state.haltReason);
        saveRunState(repoRoot, state);
        return { done: true };
      }
      state.stage = "waiting_gate1";
      state.status = "waiting";
      state.gateInfo = gateInfo;
      recordEvent(state, "waiting_gate1", "Paused at Gate 1 for user answers");
      saveRunState(repoRoot, state);
      return { done: true };
    } else {
      state.stage = "spec_write";
    }
  } else if (finishedStage === "spec_write") {
    recordEvent(state, "spec_write", `SPEC ready: ${state.specPath}`);
    state.stage = state.council?.enabled ? "council" : "gate_spec";
  } else if (finishedStage === "council") {
    const councilStep = active.councilStep || state.council?.step || "draft";
    if (councilStep === "draft") {
      state.council.step = "critique";
      recordEvent(state, "council", `Worker ${active.dispatchId} completed Round 1 Lead draft`);
    } else if (councilStep === "critique") {
      const round = state.council.round || 1;
      const artifact = readOrWriteCouncilArtifact(
        effectiveRoot,
        state,
        `council-r${round}.md`,
        check.text || "",
        opts,
        driver
      );
      const parsed = parseCouncilCritique(artifact.text, { round });
      if (!parsed.ok) {
        state.status = "failed";
        state.haltReason = `council critique (round ${round}) failed closed: ${parsed.error}`;
        recordEvent(state, "council", state.haltReason);
        saveRunState(repoRoot, state);
        return { done: true };
      }
      if (parsed.verdict === "CONVERGED") {
        if (round >= state.council.maxRounds && (state.council.openTradeOffs || []).length > 0) {
          haltCouncilNeedsOwner(repoRoot, state, driver, [], state.council.openTradeOffs);
          return { done: true };
        }
        if (state.council.securityAudit && !state.council.securityDone) {
          state.council.step = "security";
        } else {
          state.council.status = "converged";
          state.council.step = "done";
          state.stage = "gate_spec";
        }
      } else {
        state.council.challenges = parsed.challenges;
        if (round < state.council.maxRounds) {
          state.council.step = "rebuttal";
        } else {
          haltCouncilNeedsOwner(
            repoRoot,
            state,
            driver,
            parsed.challenges,
            state.council.openTradeOffs || []
          );
          return { done: true };
        }
      }
    } else if (councilStep === "security") {
      const secFilename = getSecurityArtifactFilename(state);
      const artifact = readOrWriteCouncilArtifact(
        effectiveRoot,
        state,
        secFilename,
        check.text || "",
        opts,
        driver
      );
      const parsed = parseCouncilCritique(artifact.text, {
        round: state.council.round || 1,
        forbidAnyChallenge: true,
      });
      if (!parsed.ok) {
        state.status = "failed";
        state.haltReason = `council security audit failed closed: ${parsed.error}`;
        recordEvent(state, "council", state.haltReason);
        saveRunState(repoRoot, state);
        return { done: true };
      }
      if (parsed.verdict === "CONVERGED") {
        state.council.securityDone = true;
        state.council.securityPendingReconfirm = false;
        if ((state.council.round || 1) >= state.council.maxRounds && (state.council.openTradeOffs || []).length > 0) {
          haltCouncilNeedsOwner(repoRoot, state, driver, [], state.council.openTradeOffs, "security_blocker");
          return { done: true };
        }
        state.council.status = "converged";
        state.council.step = "done";
        state.stage = "gate_spec";
      } else {
        state.council.securityDone = false;
        state.council.securityPendingReconfirm = true;
        state.council.challenges = parsed.challenges;
        if ((state.council.round || 1) < state.council.maxRounds) {
          state.council.step = "rebuttal";
        } else {
          haltCouncilNeedsOwner(
            repoRoot,
            state,
            driver,
            parsed.challenges,
            state.council.openTradeOffs || [],
            "security_blocker"
          );
          return { done: true };
        }
      }
    } else if (councilStep === "rebuttal") {
      const artifact = readOrWriteCouncilArtifact(
        effectiveRoot,
        state,
        "council-r2-rebuttal.md",
        check.text || "",
        opts,
        driver
      );
      const expectedIds = (state.council.challenges || []).map((c) => c.id);
      const rebuttal = parseCouncilRebuttal(artifact.text, expectedIds);
      if (!rebuttal.ok) {
        state.status = "failed";
        state.haltReason = `council rebuttal failed closed: ${rebuttal.error}`;
        recordEvent(state, "council", state.haltReason);
        saveRunState(repoRoot, state);
        return { done: true };
      }
      if (rebuttal.openTradeOffs.length > 0) state.council.openTradeOffs = rebuttal.openTradeOffs;
      state.council.round = (state.council.round || 1) + 1;
      state.council.step = state.council.securityPendingReconfirm ? "security" : "critique";
    }
  } else if (finishedStage === "slice") {
    state.lastWorkStage = "slice";
    recordEvent(state, "slice", `Worker ${active.dispatchId} completed slice`);
    state.stage = "gate_diff";
  } else if (finishedStage === "review") {
    const revCheck = parseReviewFailClosed(effectiveRoot);
    if (!revCheck.ok) {
      state.status = "failed";
      state.haltReason = `review failed: ${revCheck.error}`;
      recordEvent(state, "review", state.haltReason);
      saveRunState(repoRoot, state);
      return { done: true };
    }
    stampReviewedHead(effectiveRoot, state, revCheck.parsed, opts, driver);
    ingestFindings(state, revCheck.parsed.findings, { reviewComplete: true });
    recordEvent(
      state,
      "review",
      `Round ${state.round} review ingested ${revCheck.parsed.findings.length} finding(s)`
    );
    state.stage = "scope_triage";
  } else if (finishedStage === "fix") {
    state.lastWorkStage = "fix";
    recordEvent(state, "fix", `Worker ${active.dispatchId} completed round ${state.round} fix`);
    state.stage = "gate_diff";
  }

  state.status = "running";
  saveRunState(repoRoot, state);
  return { done: false };
}

function enterWaitingWorker(repoRoot, state, stage, res, driver, opts, extra = {}) {
  state.activeWorker = {
    dispatchId: res.dispatchId,
    stage,
    role: extra.role || stage,
    ...(extra.councilStep ? { councilStep: extra.councilStep } : {}),
    startedAt: new Date().toISOString(),
  };
  state.status = "waiting_worker";
  recordEvent(state, stage, `Waiting for Orca worker ${res.dispatchId}`);
  saveRunState(repoRoot, state);
  if (opts.wait) {
    return handleWaitingWorker(repoRoot, state, driver, opts);
  }
  return { done: true };
}

export function advanceRun(repoRoot, state, opts = {}) {
  const defaultHandlers = makeDefaultStepHandlers(repoRoot, {
    ...opts,
    driver: state.driver,
  });
  const handlers = {
    ...defaultHandlers,
    ...(opts.stepHandlers || {}),
  };
  const driver = handlers.driver || defaultHandlers.driver;
  const maxSteps = Number.isInteger(opts.maxSteps) ? opts.maxSteps : 40;

  // F5: Resume an active async Orca worker before entering the stage switch.
  if (state.status === "waiting_worker" && state.activeWorker) {
    const w = handleWaitingWorker(repoRoot, state, driver, opts);
    if (w.done) return state;
  }

  let steps = 0;
  const prevEscalationCommand = state.escalationCommand;
  const prevHaltReason = state.haltReason;
  state.status = "running";
  state.haltReason = null;
  state.escalationCommand = null;

  while (steps < maxSteps) {
    steps += 1;

    switch (state.stage) {
      case "init": {
        recordEvent(state, "init", `Initialized run (${state.driver} driver)`);
        state.stage = "scout";
        saveRunState(repoRoot, state);
        break;
      }

      case "scout": {
        const res = handlers.scout(state);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "scout failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "scout", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "scout", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `scout failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "scout", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        recordEvent(state, "scout", "Scout completed");
        state.stage = "plan_grill";
        saveRunState(repoRoot, state);
        break;
      }

      case "plan_grill": {
        if (state.skipGrill) {
          recordEvent(state, "plan_grill", "Grill skipped by explicit opt-out");
          state.stage = "spec_write";
          saveRunState(repoRoot, state);
          break;
        }
        const res = handlers.plan_grill(state);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "plan_grill failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "plan_grill", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "plan_grill", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `plan_grill failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "plan_grill", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        state.grillQuestions = Array.isArray(res.grillQuestions) ? res.grillQuestions : [];
        if (state.skipGrill || (opts.skipGrill && state.grillQuestions.length === 0)) {
          recordEvent(state, "plan_grill", "Grill skipped by explicit opt-out");
          state.stage = "spec_write";
          saveRunState(repoRoot, state);
          break;
        }
        if (state.grillQuestions.length > 0 || !state.grillAnswers) {
          const gateInfo = driver.surfaceGate({
            gateType: "gate1",
            itemId: state.itemId || (driver.dryRun ? `${state.runId}-gate1` : null),
            ask: "Answer Gate 1 Grill questions before writing SPEC.md",
            options: state.grillQuestions.map((q) =>
              typeof q === "string" ? q : q.question || String(q)
            ),
            summary: `Run ${state.runId} awaiting Gate 1 answers`,
            cwd: getEffectiveRepoRoot(state, repoRoot),
          });
          if (gateInfo && gateInfo.ok === false) {
            state.status = "failed";
            state.haltReason = `Gate 1 surface failed: ${gateInfo.error || "unknown error"}`;
            recordEvent(state, "waiting_gate1", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          state.stage = "waiting_gate1";
          state.status = "waiting";
          state.gateInfo = gateInfo;
          recordEvent(state, "waiting_gate1", "Paused at Gate 1 for user answers");
          saveRunState(repoRoot, state);
          return state;
        }
        state.stage = "spec_write";
        saveRunState(repoRoot, state);
        break;
      }

      case "waiting_gate1": {
        if (!state.grillAnswers) {
          state.status = "waiting";
          saveRunState(repoRoot, state);
          return state;
        }
        recordEvent(state, "waiting_gate1", "Gate 1 answers received");
        state.stage = "spec_write";
        saveRunState(repoRoot, state);
        break;
      }

      case "spec_write": {
        if (!opts.dryRun && !driver.dryRun) {
          const branchCheck = checkNotOnBaseBranch(getEffectiveRepoRoot(state, repoRoot), {
            baseBranch: state.baseBranch,
            cliOverrides: getEffectiveCliOverrides(state, opts),
          });
          if (!branchCheck.ok) {
            state.status = "halted";
            state.haltReason = branchCheck.error;
            recordEvent(state, "spec_write", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
        }
        const res = handlers.spec_write(state);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "spec_write failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "spec_write", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "spec_write", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `spec_write failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "spec_write", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        if (res.specPath) {
          state.specPath = res.specPath;
        }
        recordEvent(state, "spec_write", `SPEC ready: ${state.specPath || "(resolved)"}`);
        state.stage = state.council?.enabled ? "council" : "gate_spec";
        saveRunState(repoRoot, state);
        break;
      }

      case "council": {
        if (!state.council || !state.council.enabled) {
          state.stage = "gate_spec";
          saveRunState(repoRoot, state);
          break;
        }
        if (state.council.status === "converged") {
          state.stage = "gate_spec";
          saveRunState(repoRoot, state);
          break;
        }

        const effectiveRoot = getEffectiveRepoRoot(state, repoRoot);

        if (state.council.status === "needs_owner") {
          if (
            opts.councilResolved ||
            isCouncilResolvedInSpec(effectiveRoot, state.specPath, state.council.specHashAtHalt)
          ) {
            state.haltReason = null;
            state.escalationCommand = null;
            state.council.specHashAtHalt = null;
            // F21: Clear already-resolved open trade-offs so subsequent security pass cannot re-halt on them.
            state.council.openTradeOffs = [];
            state.council.ownerResolvedAt = new Date().toISOString();
            const haltedOnSecurity = state.council.haltStage === "security_blocker";
            state.council.haltStage = null;
            // F19: Owner resolution of a security blocker accepts it cleanly instead of looping forever.
            if (haltedOnSecurity) {
              state.council.securityOwnerAccepted = true;
              state.council.securityDone = true;
              state.council.securityPendingReconfirm = false;
              state.council.status = "converged";
              state.council.step = "done";
              recordEvent(
                state,
                "council",
                "Owner accepted/resolved security blocker; advancing to gate_spec"
              );
              state.stage = "gate_spec";
              saveRunState(repoRoot, state);
              break;
            }
            // F6: If halt was T4 disagreement and --security-audit has not run yet, run it BEFORE gate_spec.
            if (state.council.securityAudit && !state.council.securityDone) {
              state.council.status = "in_progress";
              state.council.step = "security";
              recordEvent(
                state,
                "council",
                "Design Council disagreement resolved by owner; running pending T5 security audit"
              );
              saveRunState(repoRoot, state);
              break;
            }
            state.council.status = "converged";
            state.council.step = "done";
            recordEvent(state, "council", "Design Council disagreement resolved by owner");
            state.stage = "gate_spec";
            saveRunState(repoRoot, state);
            break;
          }
          // F15: Preserve escalationCommand and haltReason on plain resume of needs_owner.
          state.status = "needs_owner";
          state.haltReason = prevHaltReason || "council_disagreement";
          state.escalationCommand =
            prevEscalationCommand ||
            `Update SPEC.md (with 'Design Council: escalated-to-owner') and DECISIONS.md, then run: neonskill run resume ${state.runId} --council-resolved`;
          saveRunState(repoRoot, state);
          return state;
        }

        const step = state.council.step || "draft";

        if (step === "draft") {
          state.council.status = "in_progress";
          state.council.round = 1;
          const res = handlers.council_draft(state);
          if (res?.pending) {
            if (!res.dispatchId) {
              state.status = "failed";
              state.haltReason = "council draft failed: Orca driver returned pending state without a dispatchId (fail-closed).";
              recordEvent(state, "council", state.haltReason);
              saveRunState(repoRoot, state);
              return state;
            }
            const w = enterWaitingWorker(repoRoot, state, "council", res, driver, opts, { role: "council_draft", councilStep: "draft" });
            if (w.done) return state;
            break;
          }
          if (!res?.ok) {
            state.status = "failed";
            state.haltReason = `council draft failed: ${res?.error || "unknown error"}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          state.council.step = "critique";
          recordEvent(
            state,
            "council",
            `Round 1 Lead draft completed (${state.council.lead?.provider}:${state.council.lead?.model})`
          );
          saveRunState(repoRoot, state);
          break;
        }

        if (step === "critique") {
          const round = state.council.round || 1;
          // F4: Delete any stale artifact file before invoking challenger.
          removeCouncilArtifact(effectiveRoot, state, `council-r${round}.md`, opts, driver);
          const res = handlers.council_critique(state);
          if (res?.pending) {
            if (!res.dispatchId) {
              state.status = "failed";
              state.haltReason = `council critique (round ${round}) failed: Orca driver returned pending state without a dispatchId (fail-closed).`;
              recordEvent(state, "council", state.haltReason);
              saveRunState(repoRoot, state);
              return state;
            }
            const w = enterWaitingWorker(repoRoot, state, "council", res, driver, opts, { role: "council_critique", councilStep: "critique" });
            if (w.done) return state;
            break;
          }
          if (!res?.ok) {
            state.status = "failed";
            state.haltReason = `council critique (round ${round}) failed: ${res?.error || "unknown error"}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const artifact = readOrWriteCouncilArtifact(
            effectiveRoot,
            state,
            `council-r${round}.md`,
            res.text || "",
            opts,
            driver
          );
          const parsed = parseCouncilCritique(artifact.text, { round });
          if (!parsed.ok) {
            state.status = "failed";
            state.haltReason = `council critique (round ${round}) failed closed: ${parsed.error}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }

          recordEvent(
            state,
            "council",
            `Round ${round}/${state.council.maxRounds} Challenger verdict: ${parsed.verdict} (${parsed.challenges.length} challenge(s))`
          );

          if (parsed.verdict === "CONVERGED") {
            // Unresolved Open Trade-off at Round 2 cap still escalates to owner.
            if (round >= state.council.maxRounds && (state.council.openTradeOffs || []).length > 0) {
              haltCouncilNeedsOwner(repoRoot, state, driver, [], state.council.openTradeOffs);
              return state;
            }
            if (state.council.securityAudit && !state.council.securityDone) {
              state.council.step = "security";
              saveRunState(repoRoot, state);
              break;
            }
            state.council.status = "converged";
            state.council.step = "done";
            state.stage = "gate_spec";
            saveRunState(repoRoot, state);
            break;
          }

          state.council.challenges = parsed.challenges;
          if (round < state.council.maxRounds) {
            state.council.step = "rebuttal";
            saveRunState(repoRoot, state);
            break;
          }

          // Hard cap = 2 rounds: NEVER run Round 3.
          haltCouncilNeedsOwner(
            repoRoot,
            state,
            driver,
            parsed.challenges,
            state.council.openTradeOffs || []
          );
          return state;
        }

        if (step === "security") {
          // F8: Distinct artifact filename per security pass so pass 2 never deletes pass 1.
          const secFilename = getSecurityArtifactFilename(state);
          state.council.securityPass = state.council.securityPendingReconfirm ? 2 : 1;
          const carbonBefore = Number.isInteger(state.council.carbonSecurityRuns)
            ? state.council.carbonSecurityRuns
            : 0;
          state.council.carbonSecurityRuns = carbonBefore;
          const secPlan = resolveSecurityStepPlan(state, opts);
          state.council.activeSecurityAdvisors = secPlan.advisors;
          state.council.activeSecurityAdvisor = secPlan.advisors[0] || null;
          if (secPlan.reverifyReason) {
            state.council.securityReverifyReason = secPlan.reverifyReason;
            recordEvent(state, "council", secPlan.reverifyReason);
          }
          // F4: Delete only the current pass's stale security artifact before invoking T5 specialist.
          removeCouncilArtifact(effectiveRoot, state, secFilename, opts, driver);
          const res = handlers.council_security(state);
          if (res?.pending) {
            if (!res.dispatchId) {
              state.status = "failed";
              state.haltReason = "council security audit failed: Orca driver returned pending state without a dispatchId (fail-closed).";
              recordEvent(state, "council", state.haltReason);
              saveRunState(repoRoot, state);
              return state;
            }
            if (isCarbonModel(res.advisor) && (state.council.carbonSecurityRuns || 0) === carbonBefore) {
              state.council.carbonSecurityRuns = carbonBefore + 1;
            }
            const w = enterWaitingWorker(repoRoot, state, "council", res, driver, opts, { role: "council_security", councilStep: "security" });
            if (w.done) return state;
            break;
          }
          if (!res?.ok) {
            state.status = "failed";
            state.haltReason = `council security audit failed: ${res?.error || "unknown error"}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const artifact = readOrWriteCouncilArtifact(
            effectiveRoot,
            state,
            secFilename,
            res.text || "",
            opts,
            driver
          );
          const parsed = parseCouncilCritique(artifact.text, {
            round: state.council.round || 1,
            forbidAnyChallenge: true,
          });
          if (!parsed.ok) {
            state.status = "failed";
            state.haltReason = `council security audit failed closed: ${parsed.error}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const advisorUsed = res.advisor || secPlan.advisors[0] || null;
          if (isCarbonModel(advisorUsed) && (state.council.carbonSecurityRuns || 0) === carbonBefore) {
            state.council.carbonSecurityRuns = carbonBefore + 1;
          }
          recordEvent(
            state,
            "council",
            `T5 security audit (${advisorUsed ? `${advisorUsed.provider}:${advisorUsed.model}` : "specialist"}) verdict: ${parsed.verdict} (${parsed.challenges.length} challenge(s))`
          );

          if (parsed.verdict === "CONVERGED") {
            state.council.securityDone = true;
            state.council.securityPendingReconfirm = false;
            if ((state.council.round || 1) >= state.council.maxRounds && (state.council.openTradeOffs || []).length > 0) {
              haltCouncilNeedsOwner(repoRoot, state, driver, [], state.council.openTradeOffs, "security_blocker");
              return state;
            }
            state.council.status = "converged";
            state.council.step = "done";
            state.stage = "gate_spec";
            saveRunState(repoRoot, state);
            break;
          }

          // F8: Security blockers trigger rebuttal and MUST be re-confirmed by T5 specialist.
          state.council.securityDone = false;
          state.council.securityPendingReconfirm = true;
          state.council.challenges = parsed.challenges;
          if ((state.council.round || 1) < state.council.maxRounds) {
            state.council.step = "rebuttal";
            saveRunState(repoRoot, state);
            break;
          }

          haltCouncilNeedsOwner(
            repoRoot,
            state,
            driver,
            parsed.challenges,
            state.council.openTradeOffs || [],
            "security_blocker"
          );
          return state;
        }

        if (step === "rebuttal") {
          // F4: Delete any stale rebuttal artifact before invoking Lead.
          removeCouncilArtifact(effectiveRoot, state, "council-r2-rebuttal.md", opts, driver);
          const res = handlers.council_rebuttal(state);
          if (res?.pending) {
            if (!res.dispatchId) {
              state.status = "failed";
              state.haltReason = "council rebuttal failed: Orca driver returned pending state without a dispatchId (fail-closed).";
              recordEvent(state, "council", state.haltReason);
              saveRunState(repoRoot, state);
              return state;
            }
            const w = enterWaitingWorker(repoRoot, state, "council", res, driver, opts, { role: "council_rebuttal", councilStep: "rebuttal" });
            if (w.done) return state;
            break;
          }
          if (!res?.ok) {
            state.status = "failed";
            state.haltReason = `council rebuttal failed: ${res?.error || "unknown error"}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const artifact = readOrWriteCouncilArtifact(
            effectiveRoot,
            state,
            "council-r2-rebuttal.md",
            res.text || "",
            opts,
            driver
          );
          const expectedIds = (state.council.challenges || []).map((c) => c.id);
          const rebuttal = parseCouncilRebuttal(artifact.text, expectedIds);
          if (!rebuttal.ok) {
            state.status = "failed";
            state.haltReason = `council rebuttal failed closed: ${rebuttal.error}`;
            recordEvent(state, "council", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          if (rebuttal.openTradeOffs.length > 0) {
            state.council.openTradeOffs = rebuttal.openTradeOffs;
          }
          state.council.round = (state.council.round || 1) + 1;
          state.council.step = state.council.securityPendingReconfirm ? "security" : "critique";
          recordEvent(
            state,
            "council",
            `Round ${state.council.round} Lead rebuttal recorded (${rebuttal.openTradeOffs.length} open trade-off(s)); next=${state.council.step}`
          );
          saveRunState(repoRoot, state);
          break;
        }

        state.status = "failed";
        state.haltReason = `Unknown council step: ${step}`;
        recordEvent(state, "council", state.haltReason);
        saveRunState(repoRoot, state);
        return state;
      }

      case "gate_spec": {
        const res = handlers.gate_spec(state);
        if (!res?.ok) {
          state.status = "halted";
          state.haltReason = `gate spec failed: ${(res?.errors || []).join("; ")}`;
          recordEvent(state, "gate_spec", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        recordEvent(state, "gate_spec", "gate spec passed");
        state.stage = "slice";
        saveRunState(repoRoot, state);
        break;
      }

      case "slice": {
        if (!opts.dryRun && !driver.dryRun) {
          const branchCheck = checkNotOnBaseBranch(getEffectiveRepoRoot(state, repoRoot), {
            baseBranch: state.baseBranch,
            cliOverrides: getEffectiveCliOverrides(state, opts),
          });
          if (!branchCheck.ok) {
            state.status = "halted";
            state.haltReason = branchCheck.error;
            recordEvent(state, "slice", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
        }
        const res = handlers.slice(state);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "slice failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "slice", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "slice", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `slice failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "slice", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        state.lastWorkStage = "slice";
        recordEvent(state, "slice", "Slice execution completed");
        state.stage = "gate_diff";
        saveRunState(repoRoot, state);
        break;
      }

      case "gate_diff": {
        const res = handlers.gate_diff(state);
        if (!res?.ok) {
          const errText = (res?.errors || []).join("; ");
          const sig = computeFailureSignature([], errText);
          if (sig && sig === state.lastFailureSignature) {
            state.identicalFailureStreak += 1;
          } else {
            state.lastFailureSignature = sig;
            state.identicalFailureStreak = 1;
          }
          if (state.identicalFailureStreak >= 2) {
            state.status = "halted";
            state.haltReason = `2-strike circuit breaker: gate diff failed identically twice (${errText})`;
            state.escalationCommand = `/boost Fix gate diff failure for ${state.specPath}: ${errText}`;
            recordEvent(state, "gate_diff", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          state.status = "halted";
          state.haltReason = `gate diff failed: ${errText}`;
          recordEvent(state, "gate_diff", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        // F25 & F31: Commit allowlist-verified changes cleanly and refresh receipt for new HEAD.
        if (Array.isArray(res.changedFiles) && !opts.dryRun && !driver.dryRun) {
          const stageLabel = state.lastWorkStage || "slice";
          const commitRes = commitVerifiedChanges(
            getEffectiveRepoRoot(state, repoRoot),
            [...(res.changedFiles || []), ...(res.deletedFiles || [])],
            `chore(neonskill): stage ${stageLabel} for ${state.runId}`,
            {
              baseBranch: state.baseBranch,
              cliOverrides: getEffectiveCliOverrides(state, opts),
            }
          );
          if (!commitRes.ok) {
            state.status = "halted";
            state.haltReason = `failed to commit verified ${stageLabel} changes: ${commitRes.error}`;
            recordEvent(state, "gate_diff", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          if (commitRes.committed) {
            recordEvent(
              state,
              "gate_diff",
              `Committed ${commitRes.paths.length} verified path(s) (${commitRes.headSha?.slice(0, 7) || "HEAD"})`
            );
            const refreshRes = handlers.gate_diff(state);
            if (!refreshRes?.ok) {
              state.status = "halted";
              state.haltReason = `gate diff failed after committing verified ${stageLabel} changes: ${(refreshRes?.errors || []).join("; ")}`;
              recordEvent(state, "gate_diff", state.haltReason);
              saveRunState(repoRoot, state);
              return state;
            }
          }
        }
        recordEvent(state, "gate_diff", "gate diff passed");
        state.stage = "review";
        saveRunState(repoRoot, state);
        break;
      }

      case "review": {
        state.round += 1;
        const res = handlers.review(state);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "review failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "review", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "review", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `review failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "review", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        if (res.roleSpec) {
          state.lastReviewer = {
            provider: res.roleSpec.provider,
            model: res.roleSpec.model,
            crossModel: res.roleSpec.crossModel,
            fallbackReason: res.roleSpec.fallbackReason || null,
          };
        }
        const incoming = Array.isArray(res.findings) ? res.findings : [];
        ingestFindings(state, incoming, {
          reviewComplete: res.reviewComplete !== false,
        });
        recordEvent(
          state,
          "review",
          `Round ${state.round} review ingested ${incoming.length} finding(s)`
        );
        state.stage = "scope_triage";
        saveRunState(repoRoot, state);
        break;
      }

      case "scope_triage": {
        if (opts.triage && typeof opts.triage === "object") {
          for (const finding of state.findings) {
            if (finding.id in opts.triage) {
              finding.triage = opts.triage[finding.id];
            }
          }
        }
        const openFixNow = state.findings.filter((f) => f.triage === "fix_now");
        const followUps = state.findings.filter((f) => f.triage === "follow_up");
        recordEvent(
          state,
          "scope_triage",
          `open fix_now=${openFixNow.length}, follow_up=${followUps.length}`
        );

        if (openFixNow.length === 0) {
          state.lastFailureSignature = null;
          state.identicalFailureStreak = 0;
          state.stage = "gate_ship";
          saveRunState(repoRoot, state);
          break;
        }

        const sig = computeFailureSignature(openFixNow);
        if (sig && sig === state.lastFailureSignature) {
          state.identicalFailureStreak += 1;
        } else {
          state.lastFailureSignature = sig;
          state.identicalFailureStreak = 1;
        }

        if (state.identicalFailureStreak >= 2) {
          const top = openFixNow[0];
          state.status = "halted";
          state.haltReason = `2-strike circuit breaker: identical open findings repeated twice (${openFixNow.map((f) => f.id).join(", ")})`;
          state.escalationCommand = `/boost Fix finding ${top.id} at ${top.fileLine || state.specPath}; repro: ${top.summary}`;
          recordEvent(state, "scope_triage", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }

        if (state.round >= state.maxRounds) {
          state.status = "halted";
          state.haltReason = `maxRounds (${state.maxRounds}) reached with ${openFixNow.length} open fix_now finding(s): ${openFixNow.map((f) => f.id).join(", ")}`;
          state.escalationCommand = `Use neon-handoff and revisit ${state.specPath} with neon-plan.`;
          recordEvent(state, "scope_triage", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }

        state.stage = "fix";
        saveRunState(repoRoot, state);
        break;
      }

      case "fix": {
        if (!opts.dryRun && !driver.dryRun) {
          const branchCheck = checkNotOnBaseBranch(getEffectiveRepoRoot(state, repoRoot), {
            baseBranch: state.baseBranch,
            cliOverrides: getEffectiveCliOverrides(state, opts),
          });
          if (!branchCheck.ok) {
            state.status = "halted";
            state.haltReason = branchCheck.error;
            recordEvent(state, "fix", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
        }
        const openFixNow = state.findings.filter((f) => f.triage === "fix_now");
        const res = handlers.fix(state, openFixNow);
        if (res?.pending) {
          if (!res.dispatchId) {
            state.status = "failed";
            state.haltReason = "fix failed: Orca driver returned pending state without a dispatchId (fail-closed).";
            recordEvent(state, "fix", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          const w = enterWaitingWorker(repoRoot, state, "fix", res, driver, opts);
          if (w.done) return state;
          break;
        }
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `fix failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "fix", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        state.lastWorkStage = "fix";
        recordEvent(
          state,
          "fix",
          `Round ${state.round} fix attempted for: ${openFixNow.map((f) => f.id).join(", ")}`
        );
        state.stage = "gate_diff";
        saveRunState(repoRoot, state);
        break;
      }

      case "gate_ship": {
        const res = handlers.gate_ship(state);
        if (!res?.ok) {
          state.status = "halted";
          state.haltReason = `gate ship failed: ${(res?.errors || []).join("; ")}`;
          recordEvent(state, "gate_ship", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        state.prBody = res.prBody || null;
        const gateInfo = driver.surfaceGate({
          gateType: "gate2",
          itemId: state.itemId || (driver.dryRun ? `${state.runId}-gate2` : null),
          ask: `Approve Draft PR for run ${state.runId}?`,
          options: ["Approve PR", "Hold for edits"],
          summary: `Run ${state.runId} passed gate ship; awaiting Gate 2 PR approval`,
          cwd: getEffectiveRepoRoot(state, repoRoot),
        });
        if (gateInfo && gateInfo.ok === false) {
          state.status = "failed";
          state.haltReason = `Gate 2 surface failed: ${gateInfo.error || "unknown error"}`;
          recordEvent(state, "waiting_gate2", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
        state.stage = "waiting_gate2";
        state.status = "waiting";
        state.gateInfo = gateInfo;
        recordEvent(state, "waiting_gate2", "Paused at Gate 2 for PR approval");
        saveRunState(repoRoot, state);
        return state;
      }

      case "waiting_gate2": {
        if (!opts.approvePr) {
          state.status = "waiting";
          saveRunState(repoRoot, state);
          return state;
        }
        if (opts.executeShip) {
          const followUps = state.findings.filter((f) => f.triage === "follow_up");
          const shipRes = runGateShip(getEffectiveRepoRoot(state, repoRoot), state.specPath, {
            execute: true,
            extraFollowUps: followUps,
            expectedReviewedHead: state.reviewedHead || undefined,
            cliOverrides: getEffectiveCliOverrides(state, opts),
          });
          if (!shipRes.ok) {
            state.status = "failed";
            state.haltReason = `gate ship --execute failed: ${shipRes.errors.join("; ")}`;
            recordEvent(state, "waiting_gate2", state.haltReason);
            saveRunState(repoRoot, state);
            return state;
          }
          state.prUrl = shipRes.prUrl || null;
        }
        state.stage = "done";
        state.status = "done";
        recordEvent(state, "done", "Run approved and completed");
        saveRunState(repoRoot, state);
        return state;
      }

      case "done": {
        state.status = "done";
        saveRunState(repoRoot, state);
        return state;
      }

      default:
        throw new Error(`Unknown runner stage: ${state.stage}`);
    }
  }

  state.status = "halted";
  state.haltReason = `Exceeded maxSteps (${maxSteps}) safety guard`;
  saveRunState(repoRoot, state);
  return state;
}

export function startRun(repoRoot, opts = {}) {
  const runId = opts.runId ? validateRunId(opts.runId) : generateRunId();

  // F15: Never silently overwrite an existing run state.
  if (opts.runId && fs.existsSync(getRunStatePath(repoRoot, runId))) {
    throw new Error(
      `Run "${runId}" already exists; use \`neonskill run resume ${runId}\` or pick another --run-id.`
    );
  }

  const driverName = String(opts.driver || "direct").toLowerCase();
  if (driverName !== "direct" && driverName !== "orca") {
    throw new Error(`Invalid --driver "${opts.driver}". Expected "direct" or "orca".`);
  }

  // F31: Hard base-branch guard before writing state, slicing, or committing.
  if (!opts.dryRun) {
    const branchCheck = checkNotOnBaseBranch(repoRoot, {
      baseBranch: opts.baseBranch || opts.cliOverrides?.baseBranch || null,
      cliOverrides: opts.cliOverrides || {},
    });
    if (!branchCheck.ok) {
      throw new Error(branchCheck.error);
    }
  }

  // F7: When --spec is omitted, generate a fresh deterministic spec path (never adopt an unrelated old SPEC.md).
  let specPath;
  if (opts.specPath && String(opts.specPath).trim()) {
    const abs = path.isAbsolute(opts.specPath)
      ? opts.specPath
      : path.resolve(repoRoot, opts.specPath);
    const rel = path.relative(repoRoot, abs).replace(/\\/g, "/");
    specPath = rel && !rel.startsWith("..") ? rel : abs;
  } else {
    specPath = generateFreshSpecPath(repoRoot, opts.goal);
  }

  // F13: Persist baseBranch, testCmd, formatCmd, lintCmd across start and resume.
  const cliOverrides = opts.cliOverrides || {};
  let itemId = opts.itemId ? String(opts.itemId).trim() : null;
  if (driverName === "orca" && !opts.dryRun && !itemId && opts.autoItem) {
    const drv =
      opts.driverInstance || createDriver("orca", { dryRun: Boolean(opts.dryRun) });
    if (typeof drv.createItem === "function") {
      const created = drv.createItem({
        title: opts.goal ? `neonskill: ${opts.goal.slice(0, 64)}` : `neonskill run ${runId}`,
        description: `Automated run ${runId} (${specPath})`,
        cwd: repoRoot,
      });
      if (!created.ok || !created.itemId) {
        throw new Error(
          `Failed to auto-create Orca item for run "${runId}": ${created.stderr || "unknown error"}`
        );
      }
      itemId = created.itemId;
    }
  }

  const availableProviders = opts.availableProviders || ["antigravity", "codex", "claude"];
  const liveCatalog = resolveLiveCatalogForRun(availableProviders, opts);
  // F7: --security-audit implies --council.
  const councilEnabled = Boolean(opts.council || opts.securityAudit);
  const councilPlan = councilEnabled
    ? resolveDesignCouncil({
        liveCatalog,
        availableProviders,
        allowedModels: opts.allowedModels || null,
        preferredLead: opts.preferredLead || null,
        securitySensitive: Boolean(opts.securityAudit),
      })
    : null;

  const state = {
    runId,
    goal: String(opts.goal || "").trim(),
    specPath,
    driver: driverName,
    // F23: Only store baseBranch when explicitly passed so .neonskill/gates.json baseBranch is honored.
    baseBranch: opts.baseBranch || cliOverrides.baseBranch || null,
    testCmd: cliOverrides.testCmd || null,
    formatCmd: cliOverrides.formatCmd || null,
    lintCmd: cliOverrides.lintCmd || null,
    allowWrites: Boolean(opts.allowWrites || opts.yolo),
    worktreeId: null,
    worktreePath: null,
    itemId,
    activeWorker: null,
    lastWorkStage: null,
    reviewedHead: null,
    stage: "init",
    status: "running",
    maxRounds: Number.isInteger(opts.maxRounds) && opts.maxRounds > 0 ? opts.maxRounds : 3,
    round: 0,
    nextFindingSeq: 1,
    findings: [],
    lastFailureSignature: null,
    identicalFailureStreak: 0,
    grillQuestions: [],
    grillAnswers: null,
    skipGrill: Boolean(opts.skipGrill),
    council: buildInitialCouncilState(
      councilEnabled,
      councilPlan,
      Boolean(opts.securityAudit),
      opts.preferredLead || null
    ),
    builder: null,
    lastReviewer: null,
    availableProviders,
    allowedModels: opts.allowedModels || null,
    liveCatalog,
    gateInfo: null,
    prBody: null,
    prUrl: null,
    haltReason: null,
    escalationCommand: null,
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  saveRunState(repoRoot, state);
  return advanceRun(repoRoot, state, opts);
}

export function resumeRun(repoRoot, runId, opts = {}) {
  const state = loadRunState(repoRoot, runId);

  let answers = opts.answers ?? null;
  if (!answers && opts.answersFile) {
    const absFile = path.isAbsolute(opts.answersFile)
      ? opts.answersFile
      : path.resolve(repoRoot, opts.answersFile);
    const raw = fs.readFileSync(absFile, "utf8");
    try {
      answers = JSON.parse(raw);
    } catch {
      answers = raw.trim();
    }
  }

  if (state.stage === "waiting_gate1" && answers !== null) {
    state.grillAnswers = answers;
  }

  if (opts.itemId) {
    state.itemId = String(opts.itemId).trim();
  }

  if (opts.triage && typeof opts.triage === "object") {
    for (const f of state.findings) {
      if (f.id in opts.triage) {
        f.triage = opts.triage[f.id];
      }
    }
  }

  // Persist newly provided gate command overrides if passed on resume.
  const cliOverrides = opts.cliOverrides || {};
  if (cliOverrides.baseBranch) state.baseBranch = cliOverrides.baseBranch;
  if (cliOverrides.testCmd) state.testCmd = cliOverrides.testCmd;
  if (cliOverrides.formatCmd) state.formatCmd = cliOverrides.formatCmd;
  if (cliOverrides.lintCmd) state.lintCmd = cliOverrides.lintCmd;

  if (opts.liveCatalog && typeof opts.liveCatalog === "object") {
    state.liveCatalog = compactLiveCatalog(opts.liveCatalog);
  } else if (!opts.noLiveProbe) {
    // F3: Re-probe on resume and merge per-provider so fresh successful probes
    // replace saved catalogs while failed providers retain their previously saved entry.
    const freshCatalog = resolveLiveCatalogForRun(
      opts.availableProviders || state.availableProviders,
      opts
    );
    if (freshCatalog) {
      const merged = { ...(state.liveCatalog || {}) };
      for (const [prov, models] of Object.entries(freshCatalog)) {
        if (Array.isArray(models) && models.length > 0) {
          merged[prov] = models;
        }
      }
      state.liveCatalog = compactLiveCatalog(merged);
    }
  }

  // Re-resolve Design Council models against refreshed liveCatalog + allowedModels (fail-closed).
  if (
    state.council?.enabled &&
    (state.council.status === "pending" || state.council.status === "in_progress")
  ) {
    const preferredLead = opts.preferredLead ?? state.council.preferredLead ?? null;
    const refreshedCouncil = resolveDesignCouncil({
      liveCatalog: state.liveCatalog,
      availableProviders: opts.availableProviders || state.availableProviders,
      allowedModels: opts.allowedModels || state.allowedModels || null,
      preferredLead,
      securitySensitive: Boolean(opts.securityAudit ?? state.council.securityAudit),
    });
    state.council.preferredLead = preferredLead;
    state.council.lead = refreshedCouncil.lead;
    state.council.challenger = refreshedCouncil.challenger;
    state.council.crossProvider = refreshedCouncil.crossProvider;
    state.council.fallbackReason = refreshedCouncil.fallbackReason;
    state.council.securityAdvisors = refreshedCouncil.securityAdvisors;
    if (!Number.isInteger(state.council.carbonSecurityRuns)) {
      state.council.carbonSecurityRuns = 0;
    }
    if (opts.securityAudit !== undefined) {
      state.council.securityAudit = Boolean(opts.securityAudit);
    }
  }

  return advanceRun(repoRoot, state, opts);
}

export function getRunStatus(repoRoot, runId = null) {
  if (runId) {
    return loadRunState(repoRoot, runId);
  }
  const runs = listRunStates(repoRoot);
  return { runs };
}
