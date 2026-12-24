import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { detectDefaultBaseBranch, resolveActiveSpecPath } from "./config.mjs";
import { createDriver } from "./drivers.mjs";
import { runGateDiff, runGateShip, runGateSpec } from "./gate.mjs";
import { parseReviewFile } from "./review-parser.mjs";
import { selectModelForRole } from "./routing.mjs";

export const STAGES = [
  "init",
  "scout",
  "plan_grill",
  "waiting_gate1",
  "spec_write",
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

function normalizeFindingKey(f) {
  const fl = String(f.fileLine || "").trim().toLowerCase();
  const sum = String(f.summary || f.title || "").trim().toLowerCase().slice(0, 120);
  return `${fl}::${sum}`;
}

function ingestFindings(state, incomingFindings) {
  const byKey = new Map();
  for (const existing of state.findings) {
    byKey.set(normalizeFindingKey(existing), existing);
  }

  for (const raw of incomingFindings) {
    const key = normalizeFindingKey(raw);
    const existing = byKey.get(key);
    if (existing) {
      // Never renumber persistent IDs and keep locked follow_up / not_a_problem triage.
      if (existing.triage === "fix_now" && raw.triage === "fixed") {
        existing.triage = "fixed";
      }
      continue;
    }

    const id = `F${state.nextFindingSeq}`;
    state.nextFindingSeq += 1;

    const severity =
      typeof raw.severity === "number" ? raw.severity : null;
    const triage =
      raw.triage || (severity === 3 ? "follow_up" : "fix_now");

    const entry = {
      id,
      fileLine: raw.fileLine || null,
      severity,
      summary: String(raw.summary || raw.title || id).trim(),
      triage,
      roundFound: state.round,
    };
    state.findings.push(entry);
    byKey.set(key, entry);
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
    availableProviders: opts.availableProviders || state.availableProviders || ["antigravity", "codex", "claude"],
    allowedModels: opts.allowedModels || state.allowedModels || null,
    builder: state.builder || null,
  };
}

function makeDefaultStepHandlers(repoRoot, opts) {
  const driver =
    opts.driverInstance ||
    createDriver(opts.driver || "direct", { dryRun: Boolean(opts.dryRun) });

  return {
    driver,
    scout(state) {
      const roleSpec = selectModelForRole({ role: "scout", ...getRoutingContext(state, opts) });
      const res = driver.runRole({
        role: "scout",
        roleSpec,
        prompt: `Scout repository for goal: ${state.goal}. Return concise path:line map.`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-scout`,
      });
      return { ok: res.ok, summary: res.text, error: res.stderr };
    },
    plan_grill(state) {
      const roleSpec = selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const res = driver.runRole({
        role: "plan",
        roleSpec,
        prompt: `Run neon-plan Adaptive Grill for goal: ${state.goal}. Return GRILL_QUESTIONS block.`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-plan`,
      });
      return {
        ok: res.ok,
        grillQuestions: res.grillQuestions || [],
        summary: res.text,
        error: res.stderr,
      };
    },
    spec_write(state) {
      const roleSpec = selectModelForRole({ role: "plan", ...getRoutingContext(state, opts) });
      const answersText = state.grillAnswers ? JSON.stringify(state.grillAnswers) : "none";
      const res = driver.runRole({
        role: "spec_write",
        roleSpec,
        prompt: `Write SPEC.md for goal: ${state.goal}. Locked Grill answers: ${answersText}`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-spec`,
      });
      return { ok: res.ok, specPath: state.specPath, error: res.stderr };
    },
    gate_spec(state) {
      return runGateSpec(repoRoot, state.specPath);
    },
    slice(state) {
      const roleSpec = selectModelForRole({ role: "slice", ...getRoutingContext(state, opts) });
      state.builder = { provider: roleSpec.provider, model: roleSpec.model };
      const res = driver.runRole({
        role: "slice",
        roleSpec,
        prompt: `Execute slice from ${state.specPath} for goal: ${state.goal}.`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-slice`,
      });
      return { ok: res.ok, summary: res.text, error: res.stderr };
    },
    gate_diff(state) {
      return runGateDiff(repoRoot, state.specPath, {
        test: true,
        cliOverrides: opts.cliOverrides,
      });
    },
    review(state) {
      const roleSpec = selectModelForRole({
        role: "review",
        ...getRoutingContext(state, opts),
      });
      const res = driver.runRole({
        role: "review",
        roleSpec,
        prompt: `Run neon-review against ${state.specPath}. Write REVIEW.md with F1..Fn findings.`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-review-r${state.round}`,
      });
      const reviewPath = path.join(repoRoot, "REVIEW.md");
      const parsed = parseReviewFile(reviewPath);
      return {
        ok: res.ok,
        roleSpec,
        findings: parsed.exists ? parsed.findings : [],
        lessons: parsed.lessons,
        error: res.stderr,
      };
    },
    fix(state, openFixNow) {
      const roleSpec = selectModelForRole({ role: "fix", ...getRoutingContext(state, opts) });
      const ids = openFixNow.map((f) => `${f.id} (${f.fileLine || "?"}): ${f.summary}`).join("\n");
      const res = driver.runRole({
        role: "fix",
        roleSpec,
        prompt: `Run neon-fix on open Fix now findings only:\n${ids}`,
        cwd: repoRoot,
        worktreeName: `${state.runId}-fix-r${state.round}`,
      });
      return { ok: res.ok, summary: res.text, error: res.stderr };
    },
    gate_ship(state) {
      const followUps = state.findings.filter((f) => f.triage === "follow_up");
      return runGateShip(repoRoot, state.specPath, {
        execute: false,
        extraFollowUps: followUps,
        cliOverrides: opts.cliOverrides,
      });
    },
  };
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

  let steps = 0;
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
        const res = handlers.plan_grill(state);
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
            itemId: `${state.runId}-gate1`,
            ask: "Answer Gate 1 Grill questions before writing SPEC.md",
            options: state.grillQuestions.map((q) =>
              typeof q === "string" ? q : q.question || String(q)
            ),
            summary: `Run ${state.runId} awaiting Gate 1 answers`,
            cwd: repoRoot,
          });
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
        const res = handlers.spec_write(state);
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
        state.stage = "gate_spec";
        saveRunState(repoRoot, state);
        break;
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
        const res = handlers.slice(state);
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `slice failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "slice", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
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
        recordEvent(state, "gate_diff", "gate diff passed");
        state.stage = "review";
        saveRunState(repoRoot, state);
        break;
      }

      case "review": {
        state.round += 1;
        const res = handlers.review(state);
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
        ingestFindings(state, incoming);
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
        // Apply explicit triage overrides if provided.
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
        const openFixNow = state.findings.filter((f) => f.triage === "fix_now");
        const res = handlers.fix(state, openFixNow);
        if (!res?.ok) {
          state.status = "failed";
          state.haltReason = `fix failed: ${res?.error || "unknown error"}`;
          recordEvent(state, "fix", state.haltReason);
          saveRunState(repoRoot, state);
          return state;
        }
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
          itemId: `${state.runId}-gate2`,
          ask: `Approve Draft PR for run ${state.runId}?`,
          options: ["Approve PR", "Hold for edits"],
          summary: `Run ${state.runId} passed gate ship; awaiting Gate 2 PR approval`,
          cwd: repoRoot,
        });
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
          const shipRes = runGateShip(repoRoot, state.specPath, {
            execute: true,
            extraFollowUps: followUps,
            cliOverrides: opts.cliOverrides,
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
  const driver = String(opts.driver || "direct").toLowerCase();
  if (driver !== "direct" && driver !== "orca") {
    throw new Error(`Invalid --driver "${opts.driver}". Expected "direct" or "orca".`);
  }
  const specResolved = resolveActiveSpecPath(repoRoot, opts.specPath || null);
  const specRel = specResolved
    ? path.relative(repoRoot, specResolved).replace(/\\/g, "/")
    : opts.specPath || null;

  const state = {
    runId,
    goal: String(opts.goal || "").trim(),
    specPath: specRel && !specRel.startsWith("..") ? specRel : specResolved,
    driver,
    baseBranch: opts.baseBranch || detectDefaultBaseBranch(repoRoot),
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
    builder: null,
    lastReviewer: null,
    availableProviders: opts.availableProviders || ["antigravity", "codex", "claude"],
    allowedModels: opts.allowedModels || null,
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

  if (opts.triage && typeof opts.triage === "object") {
    for (const f of state.findings) {
      if (f.id in opts.triage) {
        f.triage = opts.triage[f.id];
      }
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
