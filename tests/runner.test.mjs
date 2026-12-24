import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { selectModelForRole } from "../lib/routing.mjs";
import { createDriver, parseStructuredOutput } from "../lib/drivers.mjs";
import {
  getRunStatePath,
  getRunStatus,
  loadRunState,
  resumeRun,
  startRun,
  validateRunId,
} from "../lib/runner.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "bin", "cli.mjs");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-runner-test-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("routing: Tiers 1-3 never select gemini-4-neon and Tier 4 review uses Soft Cross-Model Review", () => {
  for (const tier of [1, 2, 3]) {
    const choice = selectModelForRole({
      tier,
      availableProviders: ["antigravity", "codex", "claude"],
    });
    assert.notEqual(choice.model, "gemini-4-neon", `Tier ${tier} must never return gemini-4-neon`);
    assert.notEqual(choice.model, "flash_lite");
  }

  // Only gemini-4-neon allowed for Tier 3 -> must throw instead of routing to Neon
  assert.throws(() =>
    selectModelForRole({
      tier: 3,
      availableProviders: ["antigravity"],
      allowedModels: ["gemini-4-neon"],
    })
  );

  // Cross-provider preferred when alternate provider available
  const cross = selectModelForRole({
    role: "review",
    builder: { provider: "antigravity", model: "gemini-helium" },
    availableProviders: ["antigravity", "claude", "codex"],
  });
  assert.equal(cross.crossModel, true);
  assert.equal(cross.provider, "claude");
  assert.equal(cross.model, "claude-opus-5-5");
  assert.equal(cross.fallbackReason, null);

  // Single provider available: falls back cleanly to different model on same provider (Helium -> Neon)
  const sameProvDiffModel = selectModelForRole({
    role: "review",
    builder: { provider: "antigravity", model: "gemini-helium" },
    availableProviders: ["antigravity"],
  });
  assert.equal(sameProvDiffModel.crossModel, false);
  assert.equal(sameProvDiffModel.provider, "antigravity");
  assert.equal(sameProvDiffModel.model, "gemini-4-neon");
  assert.equal(sameProvDiffModel.freshContext, true);
  assert.ok(sameProvDiffModel.fallbackReason);

  // Single provider and single model available: falls back cleanly to same model in fresh context (never hard-blocks)
  const sameModel = selectModelForRole({
    role: "verifier",
    builder: { provider: "antigravity", model: "gemini-4-neon" },
    availableProviders: ["antigravity"],
    allowedModels: ["gemini-4-neon"],
  });
  assert.equal(sameModel.crossModel, false);
  assert.equal(sameModel.provider, "antigravity");
  assert.equal(sameModel.model, "gemini-4-neon");
  assert.equal(sameModel.freshContext, true);
  assert.ok(sameModel.fallbackReason);
});

test("drivers: direct builds safe argv arrays and orca uses new-top-level + needs-you", () => {
  const recordedCalls = [];
  const fakeExec = (cmd, args) => {
    recordedCalls.push({ cmd, args });
    return {
      status: 0,
      stdout: JSON.stringify({
        result: "GRILL_QUESTIONS:\n1. Which storage?\n- (Recommended) SQLite\n- JSON\n",
      }),
      stderr: "",
    };
  };

  const direct = createDriver("direct", { exec: fakeExec });
  const r1 = direct.runRole({
    role: "plan",
    roleSpec: { agent: "antigravity", model: "gemini-4-neon", effort: "high" },
    prompt: "Plan feature $(touch /tmp/should-not-run)",
    cwd: process.cwd(),
  });
  assert.equal(r1.ok, true);
  assert.equal(recordedCalls[0].cmd, "agy");
  assert.deepEqual(recordedCalls[0].args.slice(0, 4), [
    "-p",
    "Plan feature $(touch /tmp/should-not-run)",
    "--output-format",
    "stream-json",
  ]);
  assert.equal(r1.grillQuestions.length, 1);

  const rClaude = direct.buildInvocation({ agent: "claude", model: "claude-opus-5-5" }, "hi");
  assert.equal(rClaude.cmd, "claude");
  const rCodex = direct.buildInvocation({ agent: "codex", model: "gpt-6.2-sol" }, "hi");
  assert.equal(rCodex.cmd, "codex");
  assert.deepEqual(rCodex.args, ["exec", "--json", "--model", "gpt-6.2-sol", "hi"]);

  const orca = createDriver("orca", { exec: fakeExec });
  const rOrca = orca.runRole({
    role: "slice",
    roleSpec: { agent: "codex", model: "gpt-6.2-sol", effort: "medium" },
    prompt: "Execute slice 1",
    cwd: process.cwd(),
    worktreeName: "slice-1",
    parentWorktree: "parent-wt",
  });
  assert.equal(rOrca.ok, true);
  assert.equal(recordedCalls[1].cmd, "orca");
  assert.ok(recordedCalls[1].args.includes("new-top-level"));
  assert.equal(recordedCalls[1].args.includes("new-child"), false);
  assert.ok(recordedCalls[2].args.includes("--parent-worktree"));
  assert.ok(recordedCalls[2].args.includes("parent-wt"));

  const gateRes = orca.surfaceGate({
    gateType: "gate1",
    itemId: "item-123",
    ask: "Approve plan?",
    options: ["Yes", "Revise"],
  });
  assert.equal(gateRes.status, "waiting");
  assert.deepEqual(gateRes.args, [
    "bot",
    "item",
    "set",
    "item-123",
    "--status",
    "needs-you",
    "--ask",
    "Approve plan?",
    "--option",
    "Yes",
    "--option",
    "Revise",
  ]);

  const parsed = parseStructuredOutput(
    `${JSON.stringify({ text: "hello" })}\n${JSON.stringify({ result: "world" })}`
  );
  assert.match(parsed.text, /hello/);
  assert.match(parsed.text, /world/);
});

test("runner: full lifecycle pauses at Gate 1 & Gate 2, persists 0600 atomic state, keeps F1..Fn IDs stable and locks follow_up", () => {
  withTempDir((repo) => {
    let reviewCall = 0;
    const stepHandlers = {
      scout: () => ({ ok: true, summary: "mapped" }),
      plan_grill: () => ({
        ok: true,
        grillQuestions: [{ question: "Which default?", options: ["A", "B"] }],
      }),
      spec_write: () => ({ ok: true, specPath: "docs/specs/demo/SPEC.md" }),
      gate_spec: () => ({ ok: true, errors: [] }),
      slice: () => ({ ok: true, summary: "sliced" }),
      gate_diff: () => ({ ok: true, errors: [] }),
      review: () => {
        reviewCall += 1;
        if (reviewCall === 1) {
          return {
            ok: true,
            findings: [
              { fileLine: "src/a.mjs:10", severity: 2, summary: "Handle null", triage: "fix_now" },
              { fileLine: "docs/b.md:5", severity: 3, summary: "Nit wording", triage: "follow_up" },
            ],
          };
        }
        return {
          ok: true,
          findings: [
            { fileLine: "src/a.mjs:10", severity: 2, summary: "Handle null", triage: "fixed" },
            { fileLine: "docs/b.md:5", severity: 3, summary: "Nit wording", triage: "fix_now" }, // must stay locked as follow_up!
          ],
        };
      },
      fix: (_state, openFixNow) => {
        // Must only receive F1, never follow_up F2!
        assert.deepEqual(openFixNow.map((f) => f.id), ["F1"]);
        return { ok: true };
      },
      gate_ship: (state) => {
        const followUps = state.findings.filter((f) => f.triage === "follow_up");
        assert.deepEqual(followUps.map((f) => f.id), ["F2"]);
        return { ok: true, prBody: "## Follow-ups\n- F2: Nit wording\n" };
      },
    };

    const s1 = startRun(repo, {
      runId: "test-run-1",
      goal: "Build feature",
      driver: "direct",
      stepHandlers,
    });
    assert.equal(s1.stage, "waiting_gate1");
    assert.equal(s1.status, "waiting");

    const statePath = getRunStatePath(repo, "test-run-1");
    assert.equal(fs.statSync(statePath).mode & 0o777, 0o600);

    const s2 = resumeRun(repo, "test-run-1", {
      answers: { q1: "A" },
      stepHandlers,
    });
    assert.equal(s2.stage, "waiting_gate2");
    assert.equal(s2.status, "waiting");
    assert.equal(s2.findings.length, 2);
    assert.equal(s2.findings[0].id, "F1");
    assert.equal(s2.findings[0].triage, "fixed");
    assert.equal(s2.findings[1].id, "F2");
    assert.equal(s2.findings[1].triage, "follow_up");
    assert.match(s2.prBody, /F2/);

    const s3 = resumeRun(repo, "test-run-1", {
      approvePr: true,
      stepHandlers,
    });
    assert.equal(s3.stage, "done");
    assert.equal(s3.status, "done");
    assert.equal(loadRunState(repo, "test-run-1").stage, "done");
  });
});

test("runner: 2-strike circuit breaker halts on identical repeated findings and maxRounds caps retries", () => {
  withTempDir((repo) => {
    const identicalHandlers = {
      scout: () => ({ ok: true }),
      plan_grill: () => ({ ok: true, grillQuestions: [] }),
      spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
      gate_spec: () => ({ ok: true }),
      slice: () => ({ ok: true }),
      gate_diff: () => ({ ok: true }),
      review: () => ({
        ok: true,
        findings: [
          { fileLine: "src/x.mjs:12", severity: 2, summary: "Same broken invariant", triage: "fix_now" },
        ],
      }),
      fix: () => ({ ok: true }),
      gate_ship: () => ({ ok: true, prBody: "ok" }),
    };

    const halted = startRun(repo, {
      runId: "two-strike",
      goal: "Test breaker",
      skipGrill: true,
      maxRounds: 5,
      stepHandlers: identicalHandlers,
    });
    assert.equal(halted.status, "halted");
    assert.equal(halted.identicalFailureStreak, 2);
    assert.match(halted.haltReason, /2-strike circuit breaker/i);
    assert.match(halted.escalationCommand, /^\/boost /);

    // Distinct finding each round hits maxRounds cap
    let r = 0;
    const distinctHandlers = {
      ...identicalHandlers,
      review: () => {
        r += 1;
        return {
          ok: true,
          findings: [
            { fileLine: `src/x.mjs:${r}`, severity: 2, summary: `New bug round ${r}`, triage: "fix_now" },
          ],
        };
      },
    };
    const capped = startRun(repo, {
      runId: "max-rounds",
      goal: "Test maxRounds",
      skipGrill: true,
      maxRounds: 3,
      stepHandlers: distinctHandlers,
    });
    assert.equal(capped.status, "halted");
    assert.equal(capped.round, 3);
    assert.match(capped.haltReason, /maxRounds \(3\)/i);

    assert.throws(() => validateRunId("../escape"));
    const list = getRunStatus(repo);
    assert.equal(list.runs.length, 2);
  });
});

test("CLI run start --dry-run and run status --json work end-to-end", () => {
  withTempDir((repo) => {
    const startRes = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "run",
        "start",
        "--repo",
        repo,
        "--run-id",
        "cli-dry-1",
        "--goal",
        "Dry run test",
        "--driver",
        "orca",
        "--dry-run",
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.equal(startRes.status, 0, startRes.stderr);
    const started = JSON.parse(startRes.stdout);
    assert.equal(started.runId, "cli-dry-1");
    assert.equal(started.stage, "waiting_gate1");
    assert.equal(started.driver, "orca");

    const statusRes = spawnSync(
      process.execPath,
      [CLI_PATH, "run", "status", "cli-dry-1", "--repo", repo, "--json"],
      { encoding: "utf8" }
    );
    assert.equal(statusRes.status, 0, statusRes.stderr);
    const status = JSON.parse(statusRes.stdout);
    assert.equal(status.stage, "waiting_gate1");
  });
});
