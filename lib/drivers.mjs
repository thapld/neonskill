import { spawnSync } from "node:child_process";

const READ_ONLY_ROLES = new Set(["scout", "plan", "plan_grill", "verifier"]);
const WRITE_ROLES = new Set(["spec_write", "slice", "fix", "review", "ship", "merge"]);
const VALID_CLAUDE_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const VALID_AGY_EFFORTS = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

function defaultExec(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    cwd: options.cwd || process.cwd(),
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: options.timeoutMs || 15 * 60 * 1000,
  });
}

export function extractGrillQuestions(text) {
  if (!text || !/GRILL_QUESTIONS/i.test(text)) return [];
  const jsonBlock = text.match(/GRILL_QUESTIONS[\s\S]*?```json\s*([\s\S]*?)```/i);
  if (jsonBlock) {
    try {
      const parsed = JSON.parse(jsonBlock[1]);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through to line parsing.
    }
  }

  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((l) => /GRILL_QUESTIONS/i.test(l));
  if (idx < 0) return [];
  const questions = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      continue;
    }
    if (/^#{1,3}\s+/.test(line)) break;
    const qMatch = line.match(/^\d+\.\s+(.+)$/);
    if (qMatch) {
      questions.push({ question: qMatch[1].trim(), options: [] });
      continue;
    }
    const optMatch = line.match(/^[-*]\s+(.+)$/);
    if (optMatch && questions.length > 0) {
      questions[questions.length - 1].options.push(optMatch[1].trim());
    }
  }
  return questions;
}

function extractTextFromEvent(obj, textParts, deltaParts) {
  if (!obj || typeof obj !== "object") return;
  if (typeof obj.result === "string") {
    textParts.push(obj.result);
  } else if (obj.result && typeof obj.result === "object" && !Array.isArray(obj.result)) {
    // F22: Real agy 1.6.4 stream-json emits { event: "result", result: { response: "..." } }.
    if (typeof obj.result.response === "string") textParts.push(obj.result.response);
    else if (typeof obj.result.text === "string") textParts.push(obj.result.text);
    else if (typeof obj.result.message === "string") textParts.push(obj.result.message);
  } else if (typeof obj.response === "string") {
    textParts.push(obj.response);
  } else if (typeof obj.text === "string") {
    textParts.push(obj.text);
  } else if (typeof obj.message === "string") {
    textParts.push(obj.message);
  } else if (obj.item && typeof obj.item.text === "string") {
    textParts.push(obj.item.text);
  } else if (obj.step_update && typeof obj.step_update.text_delta === "string") {
    deltaParts.push(obj.step_update.text_delta);
  }
}

export function parseStructuredOutput(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return { text: "", events: [], grillQuestions: [] };

  const events = [];
  const textParts = [];
  const deltaParts = [];

  // F5: Parse whole stdout as JSON first to handle pretty-printed multi-line envelopes.
  let parsedWhole = false;
  try {
    const whole = JSON.parse(raw);
    parsedWhole = true;
    const list = Array.isArray(whole) ? whole : [whole];
    for (const item of list) {
      if (item && typeof item === "object") {
        events.push(item);
        extractTextFromEvent(item, textParts, deltaParts);
      } else if (item !== null && item !== undefined) {
        textParts.push(String(item));
      }
    }
  } catch {
    parsedWhole = false;
  }

  if (!parsedWhole) {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        events.push(obj);
        extractTextFromEvent(obj, textParts, deltaParts);
      } catch {
        textParts.push(trimmed);
      }
    }
  }

  const extracted = (textParts.length > 0 ? textParts.join("\n") : deltaParts.join("")).trim();
  // F25: When structured JSON events were parsed (e.g. agy stream ending in {"response":""}),
  // return "" instead of falling back to the raw JSON stream string.
  const text = events.length > 0 ? extracted : (extracted || raw);
  const grillQuestions = extractGrillQuestions(text);
  return { text, events, grillQuestions };
}

function classifyRoleAccess(role) {
  const norm = String(role || "").trim().toLowerCase();
  if (!norm) return "unspecified";
  if (READ_ONLY_ROLES.has(norm)) return "read-only";
  if (WRITE_ROLES.has(norm)) return "write";
  return "read-only";
}

function splitWorkspacePath(workspace) {
  if (typeof workspace !== "string" || !workspace) return null;
  const sepIdx = workspace.indexOf("::");
  return sepIdx >= 0 ? workspace.slice(sepIdx + 2) : workspace;
}

function extractWorkerFields(events, fallbackText = "") {
  let dispatchId = null;
  let worktreeId = null;
  let worktreePath = null;
  let workerState = null;

  for (const evt of events) {
    if (!evt || typeof evt !== "object") continue;
    // F5: Unwrap Orca JSON envelopes ({ ok: true, result: { ... } }).
    const payload =
      evt.result && typeof evt.result === "object" && !Array.isArray(evt.result)
        ? evt.result
        : evt;
    const sources = [
      payload,
      payload.worker,
      payload.dispatch,
      payload.worktree,
      payload.data,
      evt,
      evt.worker,
      evt.dispatch,
      evt.data,
    ].filter((s) => s && typeof s === "object" && !Array.isArray(s));

    for (const src of sources) {
      if (!dispatchId) {
        if (typeof src.dispatchId === "string" && src.dispatchId) dispatchId = src.dispatchId;
        else if (typeof src.dispatch_id === "string" && src.dispatch_id) dispatchId = src.dispatch_id;
        else if (typeof src.id === "string" && /^ctx_/.test(src.id)) dispatchId = src.id;
      }
      if (!worktreeId) {
        if (typeof src.workspace === "string" && src.workspace) worktreeId = src.workspace;
        else if (typeof src.worktree === "string" && src.worktree) worktreeId = src.worktree;
        else if (typeof src.worktreeId === "string" && src.worktreeId) worktreeId = src.worktreeId;
        else if (typeof src.worktree_id === "string" && src.worktree_id) worktreeId = src.worktree_id;
        else if (src === payload.worktree && typeof src.id === "string" && src.id) worktreeId = src.id;
      }
      if (!worktreePath) {
        if (typeof src.worktreePath === "string" && src.worktreePath) worktreePath = src.worktreePath;
        else if (typeof src.worktree_path === "string" && src.worktree_path) worktreePath = src.worktree_path;
        else if (src === payload.worktree && typeof src.path === "string" && src.path) worktreePath = src.path;
        else if (typeof src.workspace === "string" && src.workspace) {
          worktreePath = splitWorkspacePath(src.workspace);
        }
      }
      if (!workerState) {
        if (typeof src.state === "string" && src.state) workerState = src.state.toLowerCase();
        else if (typeof src.status === "string" && src.status) workerState = src.status.toLowerCase();
      }
    }
  }

  return { dispatchId, worktreeId, worktreePath, workerState, text: fallbackText };
}

export class DirectDriver {
  constructor(opts = {}) {
    this.name = "direct";
    this.dryRun = Boolean(opts.dryRun);
    this.allowWrites = Boolean(opts.allowWrites || opts.yolo);
    this.execFn = typeof opts.exec === "function" ? opts.exec : defaultExec;
    this.recorded = [];
  }

  /**
   * F4: Build verified CLI invocations for agy, claude, and codex.
   * - claude: ALWAYS passes --verbose alongside --print --output-format stream-json.
   * - agy & claude: pass --effort <level> when roleSpec.effort is set.
   * - codex: passes --effort <level> (dedicated flag replacing deprecated -c model_reasoning_effort).
   * - Role-scoped sandbox / permission-mode flags prevent silent stalls or unintended auto-approval.
   * - Full bypass flags require explicit opt-in (allowWrites / yolo).
   */
  buildInvocation(roleSpec, prompt, roleOpts = {}) {
    const agent = String(roleSpec?.agent || roleSpec?.provider || "antigravity").toLowerCase();
    const model = roleSpec?.model || "gemini-helium";
    const effort = roleSpec?.effort ? String(roleSpec.effort).trim().toLowerCase() : null;
    const allowWrites = Boolean(roleOpts.allowWrites ?? roleOpts.yolo ?? this.allowWrites);
    const access = classifyRoleAccess(roleOpts.role);

    if (agent === "antigravity") {
      const args = ["-p", prompt, "--output-format", "stream-json", "--model", model];
      if (effort && VALID_AGY_EFFORTS.has(effort)) {
        args.push("--effort", effort);
      }
      if (allowWrites && access === "write") {
        args.push("--dangerously-skip-permissions");
      } else if (access === "write") {
        args.push("--mode", "accept-edits");
      } else if (access === "read-only") {
        args.push("--mode", "plan", "--sandbox");
      }
      return { cmd: "agy", args };
    }

    if (agent === "claude") {
      const args = ["--print", "--verbose", "--output-format", "stream-json", "--model", model];
      if (effort && VALID_CLAUDE_EFFORTS.has(effort)) {
        args.push("--effort", effort);
      }
      if (allowWrites && access === "write") {
        args.push("--permission-mode", "bypassPermissions");
      } else if (access === "write") {
        args.push("--permission-mode", "acceptEdits");
      } else if (access === "read-only") {
        args.push("--permission-mode", "plan");
      }
      args.push(prompt);
      return { cmd: "claude", args };
    }

    if (agent === "codex") {
      const args = ["exec", "--json", "--model", model];
      if (effort) {
        // Verified against `codex exec --help`: --effort replaces deprecated -c model_reasoning_effort=...
        args.push("--effort", effort);
      }
      if (allowWrites && access === "write") {
        args.push("--dangerously-bypass-approvals-and-sandbox");
      } else if (access === "write") {
        args.push("--sandbox", "workspace-write");
      } else if (access === "read-only") {
        args.push("--sandbox", "read-only");
      }
      args.push(prompt);
      return { cmd: "codex", args };
    }

    throw new Error(`Unsupported direct driver agent: ${agent}`);
  }

  runRole({ role, roleSpec, prompt, cwd, allowWrites, timeoutMs }) {
    const { cmd, args } = this.buildInvocation(roleSpec, prompt, { role, allowWrites });
    this.recorded.push({ role, cmd, args, cwd });

    if (this.dryRun) {
      return {
        ok: true,
        dryRun: true,
        pending: false,
        cmd,
        args,
        exitCode: 0,
        text: "",
        events: [],
        grillQuestions: [],
        rawStdout: "",
        stderr: "",
      };
    }

    const res = this.execFn(cmd, args, { cwd, timeoutMs });
    const parsed = parseStructuredOutput(res?.stdout || "");
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      dryRun: false,
      pending: false,
      cmd,
      args,
      exitCode,
      text: parsed.text,
      events: parsed.events,
      grillQuestions: parsed.grillQuestions,
      rawStdout: String(res?.stdout || ""),
      stderr: String(res?.stderr || ""),
    };
  }

  surfaceGate({ gateType, itemId = null, ask, options = [], summary = "" }) {
    return {
      ok: true,
      driver: "direct",
      status: "waiting",
      gateType,
      itemId,
      ask,
      options,
      summary,
    };
  }
}

export class OrcaDriver {
  constructor(opts = {}) {
    this.name = "orca";
    this.dryRun = Boolean(opts.dryRun);
    this.execFn = typeof opts.exec === "function" ? opts.exec : defaultExec;
    this.orcaBin = opts.orcaBin || "orca";
    this.recorded = [];
  }

  buildWorkerStartArgs({
    role,
    roleSpec,
    prompt,
    worktreeName = null,
    existingWorktree = null,
    itemId = null,
  }) {
    const agent = String(roleSpec?.agent || roleSpec?.provider || "antigravity").toLowerCase();
    const model = roleSpec?.model || "gemini-helium";
    const effort = roleSpec?.effort || "medium";
    const args = ["orchestration", "worker-start"];

    if (existingWorktree) {
      // F5: Reuse the single run worktree (omit --repo and --name).
      args.push("--worktree", existingWorktree);
    } else {
      args.push("--worktree", "new-top-level");
      if (worktreeName || role) {
        args.push("--name", worktreeName || role);
      }
    }

    args.push("--agent", agent, "--model", model, "--effort", effort, "--spec", prompt);
    if (itemId) {
      args.push("--item", String(itemId));
    }
    args.push("--json");
    return args;
  }

  buildReparentArgs({ worktree, parentWorktree }) {
    return [
      "worktree",
      "set",
      "--worktree",
      worktree,
      "--parent-worktree",
      parentWorktree,
      "--json",
    ];
  }

  buildGateNeedsYouArgs({ itemId, ask, options = [] }) {
    const args = ["bot", "item", "set", String(itemId), "--status", "needs-you"];
    if (ask) args.push("--ask", ask);
    for (const opt of options) {
      args.push("--option", String(opt));
    }
    return args;
  }

  runRole({
    role,
    roleSpec,
    prompt,
    cwd,
    worktreeName = null,
    existingWorktree = null,
    parentWorktree = null,
    itemId = null,
    timeoutMs,
  }) {
    const args = this.buildWorkerStartArgs({
      role,
      roleSpec,
      prompt,
      worktreeName,
      existingWorktree,
      itemId,
    });
    this.recorded.push({ role, cmd: this.orcaBin, args, cwd });

    if (this.dryRun) {
      if (!existingWorktree && parentWorktree) {
        const reparentArgs = this.buildReparentArgs({
          worktree: worktreeName || role,
          parentWorktree,
        });
        this.recorded.push({ role, cmd: this.orcaBin, args: reparentArgs, cwd });
      }
      return {
        ok: true,
        dryRun: true,
        pending: false,
        status: "dry_run",
        cmd: this.orcaBin,
        args,
        exitCode: 0,
        dispatchId: null,
        worktreeId: existingWorktree || worktreeName || role,
        worktreePath: cwd,
        workerState: "dry_run",
        text: "",
        events: [],
        grillQuestions: [],
        rawStdout: "",
        stderr: "",
      };
    }

    const res = this.execFn(this.orcaBin, args, { cwd, timeoutMs });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    const parsed = parseStructuredOutput(res?.stdout || "");
    const worker = extractWorkerFields(parsed.events, parsed.text);
    const envelopeOk = !parsed.events.some(
      (e) => e && typeof e === "object" && e.ok === false
    );

    // F5: Never treat worker-start (state: "ready") as stage completion,
    // and fail closed when pending/ready/running arrives without a dispatchId.
    const isSettledSucceeded =
      worker.workerState === "succeeded" || worker.workerState === "completed";
    const isSettledFailed =
      worker.workerState === "failed" ||
      worker.workerState === "stopped" ||
      worker.workerState === "canceled" ||
      !envelopeOk;
    const rawPending = exitCode === 0 && !isSettledSucceeded && !isSettledFailed;
    const missingDispatchId = rawPending && !worker.dispatchId;

    if (
      exitCode === 0 &&
      envelopeOk &&
      !missingDispatchId &&
      !existingWorktree &&
      parentWorktree
    ) {
      const createdWorktree = worker.worktreeId || worktreeName || role;
      const reparentArgs = this.buildReparentArgs({
        worktree: createdWorktree,
        parentWorktree,
      });
      this.recorded.push({ role, cmd: this.orcaBin, args: reparentArgs, cwd });
      this.execFn(this.orcaBin, reparentArgs, { cwd, timeoutMs });
    }

    const ok = exitCode === 0 && !isSettledFailed && !missingDispatchId;
    const pending = rawPending && !missingDispatchId;
    const stderr =
      String(res?.stderr || "") ||
      (missingDispatchId
        ? "Orca worker-start returned pending/ready state without a dispatchId (fail-closed)."
        : "");

    return {
      ok,
      dryRun: false,
      pending,
      status: pending
        ? "waiting_worker"
        : ok && isSettledSucceeded
          ? "succeeded"
          : "failed",
      cmd: this.orcaBin,
      args,
      exitCode,
      dispatchId: worker.dispatchId,
      worktreeId: worker.worktreeId || existingWorktree || null,
      worktreePath: worker.worktreePath || null,
      workerState: worker.workerState || "ready",
      text: parsed.text,
      events: parsed.events,
      grillQuestions: parsed.grillQuestions,
      rawStdout: String(res?.stdout || ""),
      stderr,
    };
  }

  checkWorker(dispatchId, { cwd, timeoutMs } = {}) {
    const args = ["orchestration", "worker-show", "--dispatch", String(dispatchId), "--json"];
    this.recorded.push({ role: "worker-show", cmd: this.orcaBin, args, cwd });
    const res = this.execFn(this.orcaBin, args, { cwd, timeoutMs });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    const parsed = parseStructuredOutput(res?.stdout || "");
    const worker = extractWorkerFields(parsed.events, parsed.text);
    const envelopeOk = !parsed.events.some(
      (e) => e && typeof e === "object" && e.ok === false
    );
    const state = worker.workerState || (exitCode === 0 && envelopeOk ? "unknown" : "failed");
    const succeeded = envelopeOk && (state === "succeeded" || state === "completed");
    const failed =
      state === "failed" ||
      state === "stopped" ||
      state === "canceled" ||
      !envelopeOk ||
      exitCode !== 0;

    return {
      ok: exitCode === 0 && !failed,
      exitCode,
      state,
      settled: succeeded || failed,
      succeeded,
      failed,
      text: parsed.text,
      events: parsed.events,
      grillQuestions: parsed.grillQuestions,
      rawStdout: String(res?.stdout || ""),
      stderr: String(res?.stderr || ""),
    };
  }

  releaseWorker(dispatchId, { cwd, timeoutMs } = {}) {
    const args = ["orchestration", "worker-release", "--dispatch", String(dispatchId), "--json"];
    this.recorded.push({ role: "worker-release", cmd: this.orcaBin, args, cwd });
    const res = this.execFn(this.orcaBin, args, { cwd, timeoutMs });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      exitCode,
      rawStdout: String(res?.stdout || ""),
      stderr: String(res?.stderr || ""),
    };
  }

  createItem({ title, description = "", cwd, timeoutMs } = {}) {
    const args = ["bot", "item", "add", "--title", String(title || "neonskill run")];
    if (description) args.push("--description", String(description));
    args.push("--json");
    this.recorded.push({ role: "item-add", cmd: this.orcaBin, args, cwd });
    const res = this.execFn(this.orcaBin, args, { cwd, timeoutMs });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    const rawStdout = String(res?.stdout || "");
    const parsed = parseStructuredOutput(rawStdout);
    let itemId = null;
    let envelopeOk = true;
    for (const evt of parsed.events) {
      if (!evt || typeof evt !== "object") continue;
      if (evt.ok === false) envelopeOk = false;
      const payload =
        evt.result && typeof evt.result === "object" && !Array.isArray(evt.result)
          ? evt.result
          : evt;
      const sources = [payload.item, payload, evt].filter(
        (s) => s && typeof s === "object" && !Array.isArray(s)
      );
      for (const src of sources) {
        if (src.number !== undefined && src.number !== null) itemId = String(src.number);
        else if (src.itemId !== undefined && src.itemId !== null) itemId = String(src.itemId);
        else if (src.item_id !== undefined && src.item_id !== null) itemId = String(src.item_id);
        else if (src !== evt && src.id !== undefined && src.id !== null) itemId = String(src.id);
        if (itemId) break;
      }
      if (itemId) break;
    }
    if (!itemId) {
      const m = rawStdout.match(/\bitem\s+(\d+)\b/i);
      if (m) itemId = m[1];
    }
    return {
      ok: exitCode === 0 && envelopeOk && Boolean(itemId),
      exitCode,
      itemId,
      stderr: String(res?.stderr || ""),
      rawStdout,
    };
  }

  surfaceGate({ gateType, itemId = null, ask, options = [], summary = "", cwd }) {
    // F5: Never invent a bogus <runId>-gate2 string for Orca items.
    if (!itemId) {
      return {
        ok: false,
        dryRun: this.dryRun,
        driver: "orca",
        status: "failed",
        gateType,
        itemId: null,
        error: `Orca ${gateType} requires --item <n> (or --auto-item).`,
      };
    }

    const args = this.buildGateNeedsYouArgs({
      itemId,
      ask: ask || summary || `Review ${gateType}`,
      options,
    });
    this.recorded.push({ role: gateType, cmd: this.orcaBin, args, cwd });

    if (this.dryRun) {
      return {
        ok: true,
        dryRun: true,
        driver: "orca",
        status: "waiting",
        gateType,
        itemId: String(itemId),
        cmd: this.orcaBin,
        args,
      };
    }

    const res = this.execFn(this.orcaBin, args, { cwd });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      dryRun: false,
      driver: "orca",
      status: exitCode === 0 ? "waiting" : "failed",
      gateType,
      itemId: String(itemId),
      cmd: this.orcaBin,
      args,
      exitCode,
      error: exitCode === 0 ? null : String(res?.stderr || `orca bot item set exited ${exitCode}`),
      stderr: String(res?.stderr || ""),
    };
  }
}

export function createDriver(name = "direct", opts = {}) {
  const norm = String(name || "direct").trim().toLowerCase();
  if (norm === "direct") return new DirectDriver(opts);
  if (norm === "orca") return new OrcaDriver(opts);
  throw new Error(`Unknown driver "${name}". Expected "direct" or "orca".`);
}
