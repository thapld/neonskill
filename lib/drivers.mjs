import fs from "node:fs";
import { spawnSync } from "node:child_process";

function defaultExec(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    cwd: options.cwd || process.cwd(),
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: options.timeoutMs || 15 * 60 * 1000,
  });
}

function loadMockResponse() {
  const envVal = (process.env.NEONSKILL_MOCK_DRIVER || "").trim();
  if (!envVal) return null;
  if (envVal === "1" || envVal === "true") {
    return { status: 0, stdout: JSON.stringify({ result: "mock-ok" }), stderr: "" };
  }
  if (fs.existsSync(envVal)) {
    try {
      const data = JSON.parse(fs.readFileSync(envVal, "utf8"));
      return {
        status: typeof data.status === "number" ? data.status : 0,
        stdout: typeof data.stdout === "string" ? data.stdout : JSON.stringify(data),
        stderr: typeof data.stderr === "string" ? data.stderr : "",
      };
    } catch {
      return null;
    }
  }
  return null;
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
      if (questions.length > 0) continue;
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

export function parseStructuredOutput(stdout) {
  const raw = String(stdout || "").trim();
  if (!raw) return { text: "", events: [], grillQuestions: [] };

  const events = [];
  const textParts = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      events.push(obj);
      if (typeof obj.result === "string") textParts.push(obj.result);
      else if (typeof obj.text === "string") textParts.push(obj.text);
      else if (typeof obj.message === "string") textParts.push(obj.message);
      else if (obj.item && typeof obj.item.text === "string") textParts.push(obj.item.text);
    } catch {
      textParts.push(trimmed);
    }
  }

  const text = textParts.join("\n").trim() || raw;
  const grillQuestions = extractGrillQuestions(text);
  return { text, events, grillQuestions };
}

export class DirectDriver {
  constructor(opts = {}) {
    this.name = "direct";
    this.dryRun = Boolean(opts.dryRun);
    this.execFn = typeof opts.exec === "function" ? opts.exec : defaultExec;
    this.recorded = [];
  }

  buildInvocation(roleSpec, prompt) {
    const agent = String(roleSpec?.agent || roleSpec?.provider || "antigravity").toLowerCase();
    const model = roleSpec?.model || "gemini-helium";
    if (agent === "antigravity") {
      return {
        cmd: "agy",
        args: ["-p", prompt, "--output-format", "stream-json", "--model", model],
      };
    }
    if (agent === "claude") {
      return {
        cmd: "claude",
        args: ["-p", prompt, "--output-format", "stream-json", "--model", model],
      };
    }
    if (agent === "codex") {
      return {
        cmd: "codex",
        args: ["exec", "--json", "--model", model, prompt],
      };
    }
    throw new Error(`Unsupported direct driver agent: ${agent}`);
  }

  runRole({ role, roleSpec, prompt, cwd, timeoutMs }) {
    const { cmd, args } = this.buildInvocation(roleSpec, prompt);
    this.recorded.push({ role, cmd, args, cwd });

    if (this.dryRun) {
      return {
        ok: true,
        dryRun: true,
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

    const mock = loadMockResponse();
    const res = mock || this.execFn(cmd, args, { cwd, timeoutMs });
    const parsed = parseStructuredOutput(res?.stdout || "");
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      dryRun: false,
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

  buildWorkerStartArgs({ role, roleSpec, prompt, worktreeName = null }) {
    const agent = String(roleSpec?.agent || roleSpec?.provider || "antigravity").toLowerCase();
    const model = roleSpec?.model || "gemini-helium";
    const effort = roleSpec?.effort || "medium";
    const args = [
      "orchestration",
      "worker-start",
      "--worktree",
      "new-top-level",
      "--agent",
      agent,
      "--model",
      model,
      "--effort",
      effort,
      "--spec",
      prompt,
      "--json",
    ];
    if (worktreeName || role) {
      args.splice(4, 0, "--name", worktreeName || role);
    }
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
    const args = ["bot", "item", "set", itemId, "--status", "needs-you"];
    if (ask) args.push("--ask", ask);
    for (const opt of options) {
      args.push("--option", String(opt));
    }
    return args;
  }

  runRole({ role, roleSpec, prompt, cwd, worktreeName = null, parentWorktree = null, timeoutMs }) {
    const args = this.buildWorkerStartArgs({ role, roleSpec, prompt, worktreeName });
    this.recorded.push({ role, cmd: this.orcaBin, args, cwd });

    if (this.dryRun) {
      if (parentWorktree) {
        const reparentArgs = this.buildReparentArgs({
          worktree: worktreeName || role,
          parentWorktree,
        });
        this.recorded.push({ role, cmd: this.orcaBin, args: reparentArgs, cwd });
      }
      return {
        ok: true,
        dryRun: true,
        cmd: this.orcaBin,
        args,
        exitCode: 0,
        text: "",
        events: [],
        grillQuestions: [],
        rawStdout: "",
        stderr: "",
      };
    }

    const mock = loadMockResponse();
    const res = mock || this.execFn(this.orcaBin, args, { cwd, timeoutMs });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    const parsed = parseStructuredOutput(res?.stdout || "");

    if (exitCode === 0 && parentWorktree) {
      let createdWorktree = worktreeName || role;
      for (const evt of parsed.events) {
        if (evt && typeof evt.worktree === "string") {
          createdWorktree = evt.worktree;
          break;
        }
      }
      const reparentArgs = this.buildReparentArgs({
        worktree: createdWorktree,
        parentWorktree,
      });
      this.recorded.push({ role, cmd: this.orcaBin, args: reparentArgs, cwd });
      this.execFn(this.orcaBin, reparentArgs, { cwd, timeoutMs });
    }

    return {
      ok: exitCode === 0,
      dryRun: false,
      cmd: this.orcaBin,
      args,
      exitCode,
      text: parsed.text,
      events: parsed.events,
      grillQuestions: parsed.grillQuestions,
      rawStdout: String(res?.stdout || ""),
      stderr: String(res?.stderr || ""),
    };
  }

  surfaceGate({ gateType, itemId = "gate", ask, options = [], summary = "", cwd }) {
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
        itemId,
        cmd: this.orcaBin,
        args,
      };
    }

    const mock = loadMockResponse();
    const res = mock || this.execFn(this.orcaBin, args, { cwd });
    const exitCode = typeof res?.status === "number" ? res.status : 1;
    return {
      ok: exitCode === 0,
      dryRun: false,
      driver: "orca",
      status: "waiting",
      gateType,
      itemId,
      cmd: this.orcaBin,
      args,
      exitCode,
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
