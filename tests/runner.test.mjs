import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CARBON_HARD_QUOTAS,
  auditModelStaleness,
  buildLiveRoutingReport,
  clampEffortForModel,
  compareVersionTuples,
  detectModelFamily,
  discoverLiveModels,
  isBannedOnTier1To3,
  parseVersionTuple,
  resolveDesignCouncil,
  resolveLatestInFamily,
  selectModelForRole,
} from "../lib/routing.mjs";
import { parseCouncilCritique, parseCouncilRebuttal, parseOpenTradeOffs } from "../lib/review-parser.mjs";
import { createDriver, parseStructuredOutput } from "../lib/drivers.mjs";
import {
  buildCouncilSecurityPrompt,
  getRunStatePath,
  getRunStatus,
  loadRunState,
  resumeRun,
  saveRunState,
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
  assert.equal(cross.model, "claude-opus-5-6");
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

  const fakeOrcaEnvelopeExec = (cmd, args) => {
    recordedCalls.push({ cmd, args });
    return {
      status: 0,
      stdout: JSON.stringify(
        {
          ok: true,
          result: {
            dispatchId: "ctx_real_001",
            state: "ready",
            workspace: "repo_abc::/tmp/wt/slice-1",
          },
        },
        null,
        2
      ),
      stderr: "",
    };
  };

  const orca = createDriver("orca", { exec: fakeOrcaEnvelopeExec });
  const rOrca = orca.runRole({
    role: "slice",
    roleSpec: { agent: "codex", model: "gpt-6.2-sol", effort: "medium" },
    prompt: "Execute slice 1",
    cwd: process.cwd(),
    worktreeName: "slice-1",
    parentWorktree: "parent-wt",
  });
  assert.equal(rOrca.ok, true);
  assert.equal(rOrca.pending, true);
  assert.equal(rOrca.dispatchId, "ctx_real_001");
  assert.equal(rOrca.worktreeId, "repo_abc::/tmp/wt/slice-1");
  assert.equal(rOrca.worktreePath, "/tmp/wt/slice-1");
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

test("F17: Tiers 1-3 never return gemini-4-neon even when role=review", () => {
  for (const tier of [1, 2, 3]) {
    const res = selectModelForRole({
      tier,
      role: "review",
      builder: { provider: "codex", model: "gpt-6.2-sol" },
      availableProviders: ["antigravity"],
    });
    assert.notEqual(res.model, "gemini-4-neon", `tier ${tier} role=review must not return gemini-4-neon`);
  }
  assert.throws(() =>
    selectModelForRole({
      tier: 3,
      role: "review",
      builder: { provider: "antigravity", model: "gemini-4-neon" },
      availableProviders: ["antigravity"],
      allowedModels: ["gemini-4-neon"],
    })
  );
});

test("F4 & F20: claude includes --verbose + --effort + permission-mode, codex/agy pass effort & sandbox, NEONSKILL_MOCK_DRIVER is removed", () => {
  const calls = [];
  const fakeExec = (cmd, args) => {
    calls.push({ cmd, args });
    return { status: 0, stdout: JSON.stringify({ result: "real-exec-ok" }), stderr: "" };
  };
  const driver = createDriver("direct", { exec: fakeExec });

  const claudeRead = driver.buildInvocation(
    { agent: "claude", model: "claude-opus-5-5", effort: "high" },
    "review it",
    { role: "review" }
  );
  assert.equal(claudeRead.cmd, "claude");
  assert.ok(claudeRead.args.includes("--print"));
  assert.ok(claudeRead.args.includes("--verbose"));
  assert.ok(claudeRead.args.includes("--output-format"));
  assert.ok(claudeRead.args.includes("stream-json"));
  assert.ok(claudeRead.args.includes("--effort"));
  assert.ok(claudeRead.args.includes("high"));
  assert.ok(claudeRead.args.includes("--permission-mode"));

  const claudeScout = driver.buildInvocation(
    { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
    "scout it",
    { role: "scout" }
  );
  assert.ok(claudeScout.args.includes("plan"));

  const agySlice = driver.buildInvocation(
    { agent: "antigravity", model: "gemini-helium", effort: "medium" },
    "slice it",
    { role: "slice" }
  );
  assert.ok(agySlice.args.includes("--effort"));
  assert.ok(agySlice.args.includes("medium"));
  assert.ok(agySlice.args.includes("--mode"));
  assert.ok(agySlice.args.includes("accept-edits"));

  const codexRead = driver.buildInvocation(
    { agent: "codex", model: "gpt-6.2-sol", effort: "high" },
    "scout it",
    { role: "scout" }
  );
  assert.ok(codexRead.args.includes("--effort"));
  assert.ok(codexRead.args.includes("high"));
  assert.ok(codexRead.args.includes("--sandbox"));
  assert.ok(codexRead.args.includes("read-only"));

  // F20: NEONSKILL_MOCK_DRIVER env var must be ignored
  const prev = process.env.NEONSKILL_MOCK_DRIVER;
  process.env.NEONSKILL_MOCK_DRIVER = "1";
  try {
    const out = driver.runRole({
      role: "scout",
      roleSpec: { agent: "claude", model: "claude-haiku-5-5", effort: "low" },
      prompt: "test",
      cwd: process.cwd(),
    });
    assert.equal(out.text, "real-exec-ok");
    assert.equal(calls.length, 1);
  } finally {
    if (prev === undefined) delete process.env.NEONSKILL_MOCK_DRIVER;
    else process.env.NEONSKILL_MOCK_DRIVER = prev;
  }
});

test("F5: orca driver unwraps real pretty-printed envelopes, parses workspace & items, pauses in waiting_worker, reuses worktreeId, and fails closed without dispatchId", () => {
  withTempDir((repo) => {
    const orcaCalls = [];
    let showState = "ready";
    const fullWorkspace = `repo_id_99::${repo}`;
    const fakeOrcaExec = (_cmd, args) => {
      orcaCalls.push(args);
      if (args[0] === "orchestration" && args[1] === "worker-start") {
        return {
          status: 0,
          stdout: JSON.stringify(
            {
              ok: true,
              result: {
                dispatchId: "ctx_abc123",
                workspace: fullWorkspace,
                state: "ready",
              },
            },
            null,
            2
          ),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "worker-show") {
        return {
          status: 0,
          stdout: JSON.stringify(
            {
              id: "rpc_show_1",
              ok: true,
              result: {
                dispatchId: "ctx_abc123",
                state: showState,
                worktree: {
                  id: fullWorkspace,
                  path: repo,
                },
              },
            },
            null,
            2
          ),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "worker-release") {
        return {
          status: 0,
          stdout: JSON.stringify({ ok: true, result: { status: "released" } }, null, 2),
          stderr: "",
        };
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "add") {
        return {
          status: 0,
          stdout: JSON.stringify(
            {
              id: "rpc_add_1",
              ok: true,
              result: {
                item: { number: 572 },
              },
            },
            null,
            2
          ),
          stderr: "",
        };
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "set") {
        return { status: 0, stdout: JSON.stringify({ ok: true, result: {} }), stderr: "" };
      }
      return { status: 0, stdout: "{}", stderr: "" };
    };

    const driver = createDriver("orca", { exec: fakeOrcaExec });

    // Real envelope & plain-text parsing for createItem
    const createdEnv = driver.createItem({ title: "Env item", cwd: repo });
    assert.equal(createdEnv.ok, true);
    assert.equal(createdEnv.itemId, "572");

    const plainDriver = createDriver("orca", {
      exec: () => ({ status: 0, stdout: "item 572 · Planned · Env item\n", stderr: "" }),
    });
    const createdPlain = plainDriver.createItem({ title: "Plain item", cwd: repo });
    assert.equal(createdPlain.ok, true);
    assert.equal(createdPlain.itemId, "572");

    // Missing itemId fails closed on surfaceGate (no bogus <runId>-gate2 invented)
    const missingItem = driver.surfaceGate({ gateType: "gate2", ask: "Approve?" });
    assert.equal(missingItem.ok, false);

    // Fail closed when worker-start returns ready/pending WITHOUT dispatchId
    const noDispatchDriver = createDriver("orca", {
      exec: () => ({
        status: 0,
        stdout: JSON.stringify({ ok: true, result: { state: "ready", workspace: fullWorkspace } }, null, 2),
        stderr: "",
      }),
    });
    const failedNoDispatch = startRun(repo, {
      runId: "orca-no-dispatch",
      goal: "Missing dispatchId must fail closed",
      driver: "orca",
      itemId: "42",
      driverInstance: noDispatchDriver,
    });
    assert.equal(failedNoDispatch.status, "failed");
    assert.match(failedNoDispatch.haltReason, /dispatchId/i);

    // startRun pauses in waiting_worker after worker-start returns ready envelope
    const started = startRun(repo, {
      runId: "orca-async-1",
      goal: "Async orca test",
      driver: "orca",
      itemId: "42",
      driverInstance: driver,
    });
    assert.equal(started.status, "waiting_worker");
    assert.equal(started.activeWorker.dispatchId, "ctx_abc123");
    assert.equal(started.worktreeId, fullWorkspace);
    assert.equal(started.worktreePath, repo);

    // Resume while still ready stays waiting_worker
    const stillWaiting = resumeRun(repo, "orca-async-1", { driverInstance: driver });
    assert.equal(stillWaiting.status, "waiting_worker");

    // Once worker completes, it releases ctx_abc123 and reuses --worktree <fullWorkspace> (no --repo)
    showState = "succeeded";
    const next = resumeRun(repo, "orca-async-1", { driverInstance: driver });
    assert.equal(next.status, "waiting_worker");
    assert.ok(
      orcaCalls.some((a) => a[0] === "orchestration" && a[1] === "worker-release"),
      "must call worker-release after worker finishes"
    );
    const secondStart = orcaCalls.filter(
      (a) => a[0] === "orchestration" && a[1] === "worker-start"
    )[1];
    assert.ok(secondStart, "must start second stage worker");
    const wtIdx = secondStart.indexOf("--worktree");
    assert.equal(secondStart[wtIdx + 1], fullWorkspace);
    assert.equal(secondStart.includes("--repo"), false);
  });
});

test("F3 & F6 & F7 & F13 & F15: fresh spec path, --run-id collision, persisted gate overrides, fail-closed review, and F1..Fn shift/omission/reopen lifecycle", () => {
  withTempDir((repo) => {
    // F7: fresh spec path never adopts an older unrelated SPEC.md
    fs.mkdirSync(path.join(repo, "docs", "specs", "2020-01-01-old"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "docs", "specs", "2020-01-01-old", "SPEC.md"),
      "# Old Spec\n",
      "utf8"
    );

    const s1 = startRun(repo, {
      runId: "f7-run",
      goal: "Add Cache Layer",
      baseBranch: "develop",
      cliOverrides: { testCmd: "npm run test:unit", lintCmd: "npm run lint", formatCmd: "npm run fmt" },
      stepHandlers: {
        scout: () => ({ ok: true }),
        plan_grill: () => ({ ok: true, grillQuestions: [{ question: "TTL?" }] }),
      },
    });
    assert.match(s1.specPath, /^docs\/specs\/\d{4}-\d{2}-\d{2}-add-cache-layer\/SPEC\.md$/);
    assert.equal(s1.baseBranch, "develop");
    assert.equal(s1.testCmd, "npm run test:unit");
    assert.equal(s1.lintCmd, "npm run lint");
    assert.equal(s1.formatCmd, "npm run fmt");

    // F15: duplicate --run-id must throw instead of silently overwriting
    assert.throws(
      () => startRun(repo, { runId: "f7-run", goal: "Overwrite attempt" }),
      /already exists/i
    );

    // F3: default real review handler fails closed when REVIEW.md is missing
    const fakeDriver = createDriver("direct", {
      exec: () => ({ status: 0, stdout: JSON.stringify({ result: "claimed done without writing REVIEW.md" }), stderr: "" }),
    });
    const revFail = startRun(repo, {
      runId: "rev-missing",
      goal: "Missing review check",
      skipGrill: true,
      driverInstance: fakeDriver,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
      },
    });
    assert.equal(revFail.status, "failed");
    assert.match(revFail.haltReason, /REVIEW\.md/i);

    // F6: preserve explicit IDs, handle line-shift (10->14), omission -> fixed, reopen -> fix_now
    let round = 0;
    const f6Run = startRun(repo, {
      runId: "f6-lifecycle",
      goal: "Test F6",
      skipGrill: true,
      maxRounds: 4,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        fix: () => ({ ok: true }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
        review: () => {
          round += 1;
          if (round === 1) {
            return {
              ok: true,
              findings: [
                { id: "F7", fileLine: "src/a.mjs:10", severity: 1, summary: "Crash on empty", triage: "fix_now" },
                { id: "F9", fileLine: "src/b.mjs:5", severity: 2, summary: "Bad check", triage: "fix_now" },
              ],
            };
          }
          if (round === 2) {
            // F7 shifted 10->14 and marked fixed; F9 omitted -> transitions to fixed; new bug without id gets F10!
            return {
              ok: true,
              findings: [
                { id: "F7", fileLine: "src/a.mjs:14", severity: 1, summary: "Crash on empty", triage: "fixed" },
                { fileLine: "src/c.mjs:3", severity: 2, summary: "New edge case", triage: "fix_now" },
              ],
            };
          }
          // Round 3: F7 explicitly reopened! F10 omitted -> fixed
          return {
            ok: true,
            findings: [
              { id: "F7", fileLine: "src/a.mjs:14", severity: 1, summary: "Crash on empty", triage: "fix_now" },
            ],
          };
        },
      },
    });
    const byId = Object.fromEntries(f6Run.findings.map((f) => [f.id, f]));
    assert.ok(byId.F7, "explicit ID F7 must be preserved");
    assert.equal(byId.F7.fileLine, "src/a.mjs:14");
    assert.equal(byId.F7.triage, "fix_now"); // reopened in round 3
    assert.equal(byId.F9.triage, "fixed"); // omitted in round 2
    assert.equal(byId.F10.triage, "fixed"); // auto-allocated after F9, omitted in round 3
    assert.equal(f6Run.round, 4); // maxRounds=4 hit with F7 reopened
  });
});

test("F13 & F16: real runner handlers run gate_spec, gate_diff, review (REVIEW.md), and gate_ship using persisted CLI flags across resume", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# Real Runner\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/real"]);

    let calls = 0;
    const realDriver = createDriver("direct", {
      exec: (_cmd, args) => {
        calls += 1;
        const prompt = args.join(" ");
        if (/Scout repository/i.test(prompt)) {
          return { status: 0, stdout: JSON.stringify({ result: "README.md:1" }), stderr: "" };
        }
        if (/Adaptive Grill/i.test(prompt)) {
          return {
            status: 0,
            stdout: JSON.stringify({ result: "GRILL_QUESTIONS:\n1. Keep simple?\n- Yes\n" }),
            stderr: "",
          };
        }
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            `# SPEC\n\n**Grill Status:** Completed (1 question answered)\n\n## Goal\nReal runner E2E.\n\n## Files Touched\n- \`src/ok.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
            "utf8"
          );
          return { status: 0, stdout: JSON.stringify({ result: "wrote spec" }), stderr: "" };
        }
        if (/Execute slice/i.test(prompt)) {
          fs.mkdirSync(path.join(repo, "src"), { recursive: true });
          fs.writeFileSync(path.join(repo, "src", "ok.mjs"), "export const v = 42;\n", "utf8");
          git(["add", "docs", "src/ok.mjs"]);
          git(["commit", "-m", "feat: real slice"]);
          return { status: 0, stdout: JSON.stringify({ result: "sliced" }), stderr: "" };
        }
        if (/Run neon-review/i.test(prompt)) {
          fs.writeFileSync(
            path.join(repo, "REVIEW.md"),
            "VERDICT: PASS\n\n### F1 — Minor note [Follow-up]\n- file:line: src/ok.mjs:1\n- severity: 3\n",
            "utf8"
          );
          return { status: 0, stdout: JSON.stringify({ result: "reviewed" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const started = startRun(repo, {
      runId: "real-e2e",
      goal: "Real E2E Flow",
      driver: "direct",
      driverInstance: realDriver,
      cliOverrides: {
        baseBranch: "main",
        testCmd: 'node -e "console.log(\'PERSISTED_TEST_OK\')"',
      },
    });
    assert.equal(started.stage, "waiting_gate1");
    assert.equal(started.testCmd, 'node -e "console.log(\'PERSISTED_TEST_OK\')"');

    // Resume WITHOUT re-passing cliOverrides -> persisted testCmd & baseBranch MUST be used!
    const resumed = resumeRun(repo, "real-e2e", {
      answers: { q1: "Yes" },
      driverInstance: realDriver,
    });
    assert.equal(resumed.stage, "waiting_gate2", `haltReason=${resumed.haltReason}`);
    assert.equal(resumed.status, "waiting");
    assert.match(resumed.prBody, /PERSISTED_TEST_OK/);
    assert.match(resumed.prBody, /F1/);
    assert.ok(calls >= 5);
  });
});

test("F22: parseStructuredOutput extracts GRILL_QUESTIONS from real agy 1.6.4 stream-json result.response and step_update deltas", () => {
  const realAgyStream = [
    JSON.stringify({ event: "step_update", step_update: { text_delta: "GRILL_" } }),
    JSON.stringify({ event: "step_update", step_update: { text_delta: "QUESTIONS:\n1. Auth mode?\n- JWT\n- Session\n" } }),
    JSON.stringify({
      event: "result",
      result: {
        conversation_id: "conv-123",
        status: "SUCCESS",
        response: "GRILL_QUESTIONS:\n1. Auth mode?\n- (Recommended) JWT\n- Session\n",
      },
    }),
  ].join("\n");

  const parsed = parseStructuredOutput(realAgyStream);
  assert.equal(parsed.grillQuestions.length, 1);
  assert.equal(parsed.grillQuestions[0].question, "Auth mode?");
  assert.deepEqual(parsed.grillQuestions[0].options, ["(Recommended) JWT", "Session"]);

  // Streaming-only (no final result object) concatenates step_update.text_delta
  const deltaOnly = [
    JSON.stringify({ event: "step_update", step_update: { text_delta: "GRILL_QUESTIONS:\n1. Cache?\n" } }),
    JSON.stringify({ event: "step_update", step_update: { text_delta: "- Redis\n- Memory\n" } }),
  ].join("\n");
  const parsedDelta = parseStructuredOutput(deltaOnly);
  assert.equal(parsedDelta.grillQuestions.length, 1);
  assert.deepEqual(parsedDelta.grillQuestions[0].options, ["Redis", "Memory"]);
});

test("F21 & F3 (Round 2): VERDICT REJECT with open findings enters fix -> re-review; stale REVIEW.md removed; 0-finding REJECT fails closed", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# F21\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f21"]);

    // 1. Stale REVIEW.md with VERDICT: PASS must be removed before review -> fails closed when reviewer writes nothing
    fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nOld stale pass.\n", "utf8");
    const staleDriver = createDriver("direct", {
      exec: () => ({ status: 0, stdout: JSON.stringify({ result: "did not write REVIEW.md" }), stderr: "" }),
    });
    const staleRun = startRun(repo, {
      runId: "stale-review",
      goal: "Stale review check",
      skipGrill: true,
      driverInstance: staleDriver,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
      },
    });
    assert.equal(staleRun.status, "failed");
    assert.match(staleRun.haltReason, /REVIEW\.md not found/i);

    // 2. VERDICT: REJECT with 0 parseable open findings fails closed
    const zeroRejectDriver = createDriver("direct", {
      exec: () => {
        fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: REJECT\nNo structured findings.\n", "utf8");
        return { status: 0, stdout: JSON.stringify({ result: "rejected" }), stderr: "" };
      },
    });
    const zeroReject = startRun(repo, {
      runId: "zero-reject",
      goal: "Zero finding reject",
      skipGrill: true,
      driverInstance: zeroRejectDriver,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
      },
    });
    assert.equal(zeroReject.status, "failed");
    assert.match(zeroReject.haltReason, /REJECT.*0 parseable open findings/i);

    // 3. Full real-handler E2E: Round 1 writes VERDICT: REJECT + F1 [Fix now] -> fix -> gate_diff -> Round 2 PASS -> gate_ship
    let reviewRound = 0;
    let fixCalled = false;
    const f21Driver = createDriver("direct", {
      exec: (_cmd, args) => {
        const prompt = args.join(" ");
        if (/Scout repository/i.test(prompt)) {
          return { status: 0, stdout: JSON.stringify({ result: "README.md:1" }), stderr: "" };
        }
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            `# SPEC\n\n**Grill Status:** Completed (1 question answered)\n\n## Goal\nF21 E2E.\n\n## Files Touched\n- \`src/val.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
            "utf8"
          );
          return { status: 0, stdout: JSON.stringify({ result: "spec written" }), stderr: "" };
        }
        if (/Execute slice/i.test(prompt)) {
          fs.mkdirSync(path.join(repo, "src"), { recursive: true });
          fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = -1;\n", "utf8");
          return { status: 0, stdout: JSON.stringify({ result: "sliced uncommitted" }), stderr: "" };
        }
        if (/Run neon-review/i.test(prompt)) {
          reviewRound += 1;
          if (reviewRound === 1) {
            fs.writeFileSync(
              path.join(repo, "REVIEW.md"),
              "VERDICT: REJECT\n\n### F1 — Negative value bug [Fix now]\n- file:line: src/val.mjs:1\n- severity: 1\n",
              "utf8"
            );
          } else {
            fs.writeFileSync(
              path.join(repo, "REVIEW.md"),
              "VERDICT: PASS\n\n### F1 — Negative value bug [Fixed]\n- file:line: src/val.mjs:1\n",
              "utf8"
            );
          }
          return { status: 0, stdout: JSON.stringify({ result: "reviewed" }), stderr: "" };
        }
        if (/Run neon-fix/i.test(prompt)) {
          fixCalled = true;
          fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = 42;\n", "utf8");
          return { status: 0, stdout: JSON.stringify({ result: "fixed uncommitted" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const f21Run = startRun(repo, {
      runId: "f21-e2e",
      goal: "F21 and F25 E2E",
      skipGrill: true,
      driver: "direct",
      driverInstance: f21Driver,
      cliOverrides: {
        baseBranch: "main",
        testCmd: 'node -e "console.log(\'F21_TEST_OK\')"',
      },
    });
    assert.equal(f21Run.stage, "waiting_gate2", `haltReason=${f21Run.haltReason}`);
    assert.equal(fixCalled, true, "runner must invoke fix after VERDICT: REJECT with F1 [Fix now]");
    assert.equal(reviewRound, 2);
    assert.equal(f21Run.findings.find((f) => f.id === "F1")?.triage, "fixed");
    // F25: working tree must be clean (runner committed verified slice & fix edits!)
    const status = git(["status", "--porcelain"]).trim().split("\n").filter((l) => l && !l.includes("REVIEW.md") && !l.includes(".neonskill/"));
    assert.deepEqual(status, [], `expected clean tree after F25 commit, got: ${JSON.stringify(status)}`);
    assert.ok(f21Run.reviewedHead, "F28: runner must record reviewedHead");
    const reviewText = fs.readFileSync(path.join(repo, "REVIEW.md"), "utf8");
    assert.match(reviewText, new RegExp(`Reviewed-HEAD:\\s*${f21Run.reviewedHead}`));
  });
});

test("F6 (Round 2): ID collision on locked follow_up or open fix_now allocates fresh ID instead of dropping defect; prompt lists locked IDs", () => {
  withTempDir((repo) => {
    let capturedReviewPrompt = "";
    const promptDriver = createDriver("direct", {
      exec: (_cmd, args) => {
        capturedReviewPrompt = args.join(" ");
        fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo new findings.\n", "utf8");
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    // Seed a run with a locked follow_up F1 and an open fix_now F2
    let round = 0;
    const collisionRun = startRun(repo, {
      runId: "f6-collision",
      goal: "Test F6 collision",
      skipGrill: true,
      maxRounds: 2,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        fix: () => ({ ok: true }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
        review: () => {
          round += 1;
          if (round === 1) {
            return {
              ok: true,
              findings: [
                { id: "F1", fileLine: "src/style.mjs:5", severity: 3, summary: "Style nit: rename local var", triage: "follow_up" },
                { id: "F2", fileLine: "src/http.mjs:10", severity: 2, summary: "Missing request timeout", triage: "fix_now" },
              ],
            };
          }
          // Round 2: reviewer collides F1 (locked follow_up) AND F2 (open fix_now) with brand-new defects!
          return {
            ok: true,
            findings: [
              { id: "F1", fileLine: "src/db.mjs:42", severity: 1, summary: "SQL injection in query builder", triage: "fix_now" },
              { id: "F2", fileLine: "src/http.mjs:99", severity: 1, summary: "Hardcoded admin bypass token", triage: "fix_now" },
            ],
          };
        },
      },
    });

    const byId = Object.fromEntries(collisionRun.findings.map((f) => [f.id, f]));
    assert.equal(byId.F1.triage, "follow_up", "original locked F1 stays follow_up");
    assert.match(byId.F1.summary, /Style nit/);
    assert.equal(byId.F2.summary, "Missing request timeout", "original F2 summary must not be clobbered");
    assert.ok(byId.F3, "collided defect on F1 must be allocated fresh F3");
    assert.equal(byId.F3.triage, "fix_now");
    assert.match(byId.F3.summary, /SQL injection/);
    assert.ok(byId.F4, "collided defect on F2 must be allocated fresh F4");
    assert.equal(byId.F4.triage, "fix_now");
    assert.match(byId.F4.summary, /Hardcoded admin bypass/);

    // Resume prompt check: reviewer prompt must list BOTH open and locked/closed IDs
    const rState = loadRunState(repo, "f6-collision");
    rState.stage = "review";
    rState.status = "running";
    rState.round = 1;
    fs.writeFileSync(getRunStatePath(repo, "f6-collision"), JSON.stringify(rState, null, 2));
    resumeRun(repo, "f6-collision", {
      driverInstance: promptDriver,
      stepHandlers: {
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.match(capturedReviewPrompt, /Locked\/closed IDs/i);
    assert.match(capturedReviewPrompt, /F1.*follow_up/i);
    assert.match(capturedReviewPrompt, /F2.*Missing request timeout/i);
  });
});

test("F23: runner leaves baseBranch null when --base omitted so .neonskill/gates.json baseBranch is honored", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# Base\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "develop"]);
    fs.mkdirSync(path.join(repo, ".neonskill"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, ".neonskill", "gates.json"),
      JSON.stringify({ baseBranch: "develop", testCmd: 'node -e "console.log(\'CFG_BASE_OK\')"' }),
      "utf8"
    );
    git(["add", ".neonskill/gates.json"]);
    git(["commit", "-m", "chore: gates.json baseBranch=develop"]);
    git(["checkout", "-b", "feat/dev-based"]);

    const drv = createDriver("direct", {
      exec: (_cmd, args) => {
        const prompt = args.join(" ");
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF23.\n\n## Files Touched\n- \`src/dev.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
            "utf8"
          );
        } else if (/Execute slice/i.test(prompt)) {
          fs.mkdirSync(path.join(repo, "src"), { recursive: true });
          fs.writeFileSync(path.join(repo, "src", "dev.mjs"), "export const ok = true;\n", "utf8");
        } else if (/Run neon-review/i.test(prompt)) {
          fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "f23-run",
      goal: "Respect gates.json baseBranch",
      skipGrill: true,
      driver: "direct",
      driverInstance: drv,
    });
    assert.equal(run.baseBranch, null, "baseBranch must not be auto-filled when --base was omitted");
    assert.equal(run.stage, "waiting_gate2", `haltReason=${run.haltReason}`);
    const receipt = JSON.parse(
      fs.readFileSync(path.join(repo, ".neonskill", "last-gate-diff.json"), "utf8")
    );
    assert.equal(receipt.baseRef, "develop");
  });
});

test("F30 (Round 3): reworded [Fixed] and '- triage: Fixed' under VERDICT: PASS resolve existing F1 without creating bogus F2", async () => {
  const { execFileSync } = await import("node:child_process");
  for (const [label, round2Review] of [
    [
      "bracket-fixed",
      "VERDICT: PASS\n\n### F1 - Clamp now applied, confirmed by regression test [Fixed]\n",
    ],
    [
      "triage-fixed",
      "VERDICT: PASS\n\n### F1 - Clamp now applied, confirmed by regression test\n- triage: Fixed\n",
    ],
  ]) {
    withTempDir((repo) => {
      const git = (args) =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      git(["init", "-b", "main"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test User"]);
      fs.writeFileSync(path.join(repo, "README.md"), "# F30\n", "utf8");
      git(["add", "README.md"]);
      git(["commit", "-m", "initial"]);
      git(["checkout", "-b", "feat/f30"]);

      let reviewRound = 0;
      const drv = createDriver("direct", {
        exec: (_cmd, args) => {
          const prompt = args.join(" ");
          if (/Write SPEC\.md/i.test(prompt)) {
            const m = prompt.match(/exact path `([^`]+)`/);
            const abs = path.join(repo, m[1]);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(
              abs,
              `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF30.\n\n## Files Touched\n- \`src/val.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
              "utf8"
            );
          } else if (/Execute slice/i.test(prompt)) {
            fs.mkdirSync(path.join(repo, "src"), { recursive: true });
            fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = -5;\n", "utf8");
          } else if (/Run neon-review/i.test(prompt)) {
            reviewRound += 1;
            if (reviewRound === 1) {
              fs.writeFileSync(
                path.join(repo, "REVIEW.md"),
                "VERDICT: REJECT\n\n### F1 — Negative value bug [Fix now]\n- file:line: src/val.mjs:1\n- severity: 1\n",
                "utf8"
              );
            } else {
              fs.writeFileSync(path.join(repo, "REVIEW.md"), round2Review, "utf8");
            }
          } else if (/Run neon-fix/i.test(prompt)) {
            fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = 0;\n", "utf8");
          }
          return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
        },
      });

      const run = startRun(repo, {
        runId: `f30-${label}`,
        goal: "Reworded Fixed resolution",
        skipGrill: true,
        driver: "direct",
        driverInstance: drv,
        cliOverrides: {
          baseBranch: "main",
          testCmd: 'node -e "console.log(\'F30_OK\')"',
        },
      });
      assert.equal(run.stage, "waiting_gate2", `${label}: haltReason=${run.haltReason}`);
      assert.equal(run.findings.length, 1, `${label}: must NOT create bogus F2, got ${JSON.stringify(run.findings)}`);
      assert.equal(run.findings[0].id, "F1");
      assert.equal(run.findings[0].triage, "fixed");
    });
  }
});

test("F31 (Round 3): neonskill run start fails closed on main, master, configured baseBranch, and detached HEAD without committing", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# F31\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);

    const initialSha = git(["rev-parse", "HEAD"]).trim();
    const neverCalledDriver = createDriver("direct", {
      exec: () => {
        throw new Error("Driver must never be invoked on a protected/detached branch");
      },
    });

    // 1. Direct startRun on main throws and does not create run state or commit
    assert.throws(
      () =>
        startRun(repo, {
          runId: "f31-main",
          goal: "Should refuse main",
          skipGrill: true,
          driverInstance: neverCalledDriver,
        }),
      /main|protected|feature branch/i
    );
    assert.equal(fs.existsSync(getRunStatePath(repo, "f31-main")), false);
    assert.equal(git(["rev-parse", "HEAD"]).trim(), initialSha);

    // 2. CLI neonskill run start on main exits non-zero immediately
    const cliMain = spawnSync(
      process.execPath,
      [CLI_PATH, "run", "start", "--repo", repo, "--run-id", "f31-cli-main", "--goal", "Refuse main"],
      { encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" }, timeout: 5000 }
    );
    assert.notEqual(cliMain.status, 0);
    assert.match(cliMain.stderr, /main|protected|feature branch/i);

    // 3. --dry-run on main is still permitted (read-only)
    const dryOnMain = startRun(repo, {
      runId: "f31-dry-main",
      goal: "Dry run on main",
      dryRun: true,
    });
    assert.equal(dryOnMain.stage, "waiting_gate1");

    // 4. Detached HEAD throws
    git(["checkout", "--detach", "HEAD"]);
    assert.throws(
      () =>
        startRun(repo, {
          runId: "f31-detached",
          goal: "Should refuse detached",
          skipGrill: true,
          driverInstance: neverCalledDriver,
        }),
      /detached|HEAD|feature branch/i
    );

    // 5. Configured baseBranch (develop) throws
    git(["checkout", "-b", "develop"]);
    assert.throws(
      () =>
        startRun(repo, {
          runId: "f31-develop",
          goal: "Should refuse develop",
          skipGrill: true,
          baseBranch: "develop",
          driverInstance: neverCalledDriver,
        }),
      /develop|protected|feature branch/i
    );
  });
});

test("F25 (Round 3): full neonskill run commits slice with git rm and git mv cleanly and reaches waiting_gate2", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "old.mjs"), "export const old = 1;\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "move-old.mjs"), "export const moved = 2;\n", "utf8");
    git(["add", "src"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f25-rm-mv"]);

    const drv = createDriver("direct", {
      exec: (_cmd, args) => {
        const prompt = args.join(" ");
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF25 rm and mv.\n\n## Files Touched\n- \`src/old.mjs\` — Delete\n- \`src/move-old.mjs\` — Delete\n- \`src/move-new.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
            "utf8"
          );
        } else if (/Execute slice/i.test(prompt)) {
          // Slice runs git rm and git mv WITHOUT committing
          git(["rm", "src/old.mjs"]);
          git(["mv", "src/move-old.mjs", "src/move-new.mjs"]);
        } else if (/Run neon-review/i.test(prompt)) {
          fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "f25-rm-mv-e2e",
      goal: "Handle git rm and git mv in slice",
      skipGrill: true,
      driver: "direct",
      driverInstance: drv,
      cliOverrides: {
        baseBranch: "main",
        testCmd: 'node -e "console.log(\'F25_RM_MV_OK\')"',
      },
    });
    assert.equal(run.stage, "waiting_gate2", `haltReason=${run.haltReason}`);
    assert.equal(run.status, "waiting");
    const dirty = git(["status", "--porcelain"])
      .trim()
      .split("\n")
      .filter((l) => l && !l.includes("REVIEW.md") && !l.includes(".neonskill/"));
    assert.deepEqual(dirty, []);
    assert.equal(fs.existsSync(path.join(repo, "src", "old.mjs")), false);
    assert.equal(fs.existsSync(path.join(repo, "src", "move-old.mjs")), false);
    assert.equal(fs.existsSync(path.join(repo, "src", "move-new.mjs")), true);
  });
});

test("F33: full neonskill run commits slice replacing src/dir/x.mjs with file src/dir and reaches waiting_gate2", async () => {
  const { execFileSync } = await import("node:child_process");
  withTempDir((repo) => {
    const git = (args) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.mkdirSync(path.join(repo, "src", "dir"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "dir", "x.mjs"), "export const x = 1;\n", "utf8");
    git(["add", "src"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f33-dir-to-file"]);

    const drv = createDriver("direct", {
      exec: (_cmd, args) => {
        const prompt = args.join(" ");
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF33 dir to file.\n\n## Files Touched\n- \`src/dir/x.mjs\` — Delete\n- \`src/dir\` — Create\n\n## Test Plan\nRun node.\n`,
            "utf8"
          );
        } else if (/Execute slice/i.test(prompt)) {
          fs.rmSync(path.join(repo, "src", "dir"), { recursive: true, force: true });
          fs.writeFileSync(path.join(repo, "src", "dir"), "export const dirFile = true;\n", "utf8");
        } else if (/Run neon-review/i.test(prompt)) {
          fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "f33-dir-to-file-e2e",
      goal: "Replace directory with file in slice",
      skipGrill: true,
      driver: "direct",
      driverInstance: drv,
      cliOverrides: {
        baseBranch: "main",
        testCmd: 'node -e "console.log(\'F33_OK\')"',
      },
    });
    assert.equal(run.stage, "waiting_gate2", `haltReason=${run.haltReason}`);
    assert.equal(run.status, "waiting");
    assert.equal(fs.lstatSync(path.join(repo, "src", "dir")).isFile(), true);
  });
});

test("F34: round 2 VERDICT: PASS re-triaging open F1 as [Follow-up] or [Not a problem] demotes F1 without creating bogus F2", async () => {
  const { execFileSync } = await import("node:child_process");
  for (const [label, round2Review, expectedTriage] of [
    [
      "follow-up",
      "VERDICT: PASS\n\n### F1 - Defer minor edge-case cleanup to next milestone [Follow-up]\n- file:line: src/val.mjs:1\n",
      "follow_up",
    ],
    [
      "not-a-problem",
      "VERDICT: PASS\n\n### F1 - Verified caller already guards negative input [Not a problem]\n- file:line: src/val.mjs:1\n",
      "not_a_problem",
    ],
  ]) {
    withTempDir((repo) => {
      const git = (args) =>
        execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      git(["init", "-b", "main"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test User"]);
      fs.writeFileSync(path.join(repo, "README.md"), "# F34\n", "utf8");
      git(["add", "README.md"]);
      git(["commit", "-m", "initial"]);
      git(["checkout", "-b", "feat/f34"]);

      let reviewRound = 0;
      const drv = createDriver("direct", {
        exec: (_cmd, args) => {
          const prompt = args.join(" ");
          if (/Write SPEC\.md/i.test(prompt)) {
            const m = prompt.match(/exact path `([^`]+)`/);
            const abs = path.join(repo, m[1]);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(
              abs,
              `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF34.\n\n## Files Touched\n- \`src/val.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
              "utf8"
            );
          } else if (/Execute slice/i.test(prompt)) {
            fs.mkdirSync(path.join(repo, "src"), { recursive: true });
            fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = -5;\n", "utf8");
          } else if (/Run neon-review/i.test(prompt)) {
            reviewRound += 1;
            if (reviewRound === 1) {
              fs.writeFileSync(
                path.join(repo, "REVIEW.md"),
                "VERDICT: REJECT\n\n### F1 — Negative value bug [Fix now]\n- file:line: src/val.mjs:1\n- severity: 1\n",
                "utf8"
              );
            } else {
              fs.writeFileSync(path.join(repo, "REVIEW.md"), round2Review, "utf8");
            }
          } else if (/Run neon-fix/i.test(prompt)) {
            fs.writeFileSync(path.join(repo, "src", "val.mjs"), "export const v = 0;\n", "utf8");
          }
          return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
        },
      });

      const run = startRun(repo, {
        runId: `f34-${label}`,
        goal: "Demote open F1 to follow_up or not_a_problem",
        skipGrill: true,
        driver: "direct",
        driverInstance: drv,
        cliOverrides: {
          baseBranch: "main",
          testCmd: 'node -e "console.log(\'F34_OK\')"',
        },
      });
      assert.equal(run.stage, "waiting_gate2", `${label}: haltReason=${run.haltReason}`);
      assert.equal(
        run.findings.length,
        1,
        `${label}: must NOT create bogus F2, got ${JSON.stringify(run.findings)}`
      );
      assert.equal(run.findings[0].id, "F1");
      assert.equal(run.findings[0].triage, expectedTriage);
    });
  }
});

test("v3.1.0 routing: parseVersionTuple strips date suffixes and detectModelFamily excludes orchestrators", () => {
  assert.deepEqual(parseVersionTuple("claude-opus-5-6"), [5, 6]);
  assert.deepEqual(parseVersionTuple("claude-opus-4-6"), [4, 6]);
  assert.deepEqual(parseVersionTuple("claude-opus-5"), [5, 0]);
  assert.deepEqual(parseVersionTuple("claude-haiku-4-5-20251001"), [4, 5]);
  assert.deepEqual(parseVersionTuple("claude-haiku-5-5"), [5, 5]);
  assert.equal(
    compareVersionTuples(
      parseVersionTuple("claude-haiku-5-5"),
      parseVersionTuple("claude-haiku-4-5-20251001")
    ),
    1
  );
  assert.deepEqual(parseVersionTuple("gpt-6.2-sol"), [6, 2]);
  assert.deepEqual(parseVersionTuple("gpt-6-luna"), [6, 0]);
  assert.deepEqual(parseVersionTuple("gpt-5.6-luna"), [5, 6]);
  assert.equal(
    compareVersionTuples(parseVersionTuple("gpt-6-luna"), parseVersionTuple("gpt-5.6-luna")),
    1
  );
  assert.deepEqual(parseVersionTuple("gemini-4-neon"), [4, 0]);
  assert.deepEqual(parseVersionTuple("gemini-helium"), [0, 0]);

  assert.equal(detectModelFamily("claude-opus-5-6"), "opus");
  assert.equal(detectModelFamily("sonnet"), "sonnet");
  assert.equal(detectModelFamily("claude-fable-5-2"), "fable");
  assert.equal(detectModelFamily("claude-haiku-4-5-20251001"), "haiku");
  assert.equal(detectModelFamily("gpt-6.2-sol"), "sol");
  assert.equal(detectModelFamily("gpt-6.2-astra"), "astra");
  assert.equal(detectModelFamily("gpt-6.1-terra"), "terra");
  assert.equal(detectModelFamily("gpt-6-luna"), "luna");
  assert.equal(detectModelFamily("gemini-4-neon"), "neon");
  assert.equal(detectModelFamily("gemini-helium"), "helium");
  assert.equal(detectModelFamily("gemini-4-carbon"), "carbon");
  assert.equal(detectModelFamily("gemini-4-hydrogen"), "hydrogen");
  assert.equal(detectModelFamily("gemini-pro-orchestrator-neon"), null);
  assert.equal(detectModelFamily("gemini-pro-orchestrator"), null);
  assert.equal(detectModelFamily("unknown-model"), null);
});

test("v3.1.0 routing: resolveLatestInFamily & auditModelStaleness guard against stale/deprecated/absent models", () => {
  const claudeLive = [
    { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
    { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
    { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
    { id: "claude-opus-5-5", resolvedModel: "claude-opus-5-5", isDefault: false },
    { id: "claude-opus-4-6", resolvedModel: "claude-opus-4-6", isDefault: false },
    { id: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001", isDefault: false },
    { id: "opus", resolvedModel: "claude-opus-5-6", isDefault: false },
    { id: "sonnet", resolvedModel: "claude-sonnet-5-6", isDefault: false },
    { id: "fable", resolvedModel: "claude-fable-5-2", isDefault: false },
    { id: "haiku", resolvedModel: "claude-haiku-5-5", isDefault: false },
  ];
  const codexLive = [
    { id: "gpt-6-luna", isDefault: true },
    { id: "gpt-5.6-luna", isDefault: false },
  ];
  const agyLive = [
    { id: "gemini-4-neon", isDefault: true },
    { id: "gemini-4-carbon", isDefault: false },
    { id: "gemini-helium", isDefault: false },
    { id: "gemini-4-hydrogen", isDefault: false },
    { id: "gemini-pro-orchestrator-neon", isDefault: false },
    { id: "claude-opus-5-5", isDefault: false },
  ];

  // Claude upgrades stale pinned versions and resolves dynamic aliases cleanly
  assert.deepEqual(resolveLatestInFamily("claude-opus-4-6", claudeLive, "claude"), {
    model: "claude-opus-5-6",
    upgradedFrom: "claude-opus-4-6",
    staleReplaced: true,
    family: "opus",
  });
  assert.deepEqual(resolveLatestInFamily("claude-opus-5-5", claudeLive, "claude"), {
    model: "claude-opus-5-6",
    upgradedFrom: "claude-opus-5-5",
    staleReplaced: true,
    family: "opus",
  });
  assert.deepEqual(resolveLatestInFamily("opus", claudeLive, "claude"), {
    model: "claude-opus-5-6",
    upgradedFrom: null,
    staleReplaced: false,
    family: "opus",
  });
  assert.equal(resolveLatestInFamily("claude-haiku-4-5-20251001", claudeLive, "claude").model, "claude-haiku-5-5");
  assert.equal(resolveLatestInFamily("sonnet", claudeLive, "claude").model, "claude-sonnet-5-6");
  assert.equal(resolveLatestInFamily("fable", claudeLive, "claude").model, "claude-fable-5-2");

  // Codex: absent family (sol/astra/terra) and old sibling (gpt-5.6-luna) both resolve to gpt-6-luna
  assert.deepEqual(resolveLatestInFamily("gpt-6.2-sol", codexLive, "codex"), {
    model: "gpt-6-luna",
    upgradedFrom: "gpt-6.2-sol",
    staleReplaced: true,
    family: "luna",
  });
  assert.deepEqual(resolveLatestInFamily("gpt-5.6-luna", codexLive, "codex"), {
    model: "gpt-6-luna",
    upgradedFrom: "gpt-5.6-luna",
    staleReplaced: true,
    family: "luna",
  });

  // Antigravity: deprecated gemini-4-hydrogen -> gemini-helium; orchestrator never beats neon
  assert.deepEqual(resolveLatestInFamily("gemini-4-hydrogen", agyLive, "antigravity"), {
    model: "gemini-helium",
    upgradedFrom: "gemini-4-hydrogen",
    staleReplaced: true,
    family: "helium",
  });
  assert.deepEqual(resolveLatestInFamily("gemini-4-neon", agyLive, "antigravity"), {
    model: "gemini-4-neon",
    upgradedFrom: null,
    staleReplaced: false,
    family: "neon",
  });

  // auditModelStaleness flags every stale/deprecated/absent ID cleanly
  assert.equal(auditModelStaleness("claude-opus-4-6", claudeLive, "claude").stale, true);
  assert.equal(auditModelStaleness("claude-opus-5-5", claudeLive, "claude").stale, true);
  assert.equal(auditModelStaleness("claude-opus-5-6", claudeLive, "claude").stale, false);
  assert.equal(auditModelStaleness("opus", claudeLive, "claude").stale, false);
  assert.equal(auditModelStaleness("gpt-5.6-luna", codexLive, "codex").stale, true);
  assert.equal(auditModelStaleness("gpt-6.2-sol", codexLive, "codex").stale, true);
  assert.equal(auditModelStaleness("gpt-6-luna", codexLive, "codex").stale, false);
  assert.equal(auditModelStaleness("gemini-4-hydrogen", agyLive, "antigravity").stale, true);
  assert.equal(auditModelStaleness("gemini-4-hydrogen", agyLive, "antigravity").latestId, "gemini-helium");
  assert.equal(auditModelStaleness("gemini-helium", agyLive, "antigravity").stale, false);
});

test("v3.1.0 routing: discoverLiveModels unwraps real pretty-printed envelopes and fails gracefully", () => {
  const envelope = JSON.stringify(
    {
      id: "rpc-123",
      ok: true,
      result: {
        agent: "claude",
        models: [
          { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", label: "Opus 5.6", isDefault: true },
          { id: "opus", resolvedModel: "claude-opus-5-6", label: "Opus", isDefault: false },
        ],
      },
    },
    null,
    2
  );
  let seenBin = null;
  let seenArgs = null;
  const okRes = discoverLiveModels("claude", {
    orcaBin: "/custom/orca",
    execFn: (bin, args) => {
      seenBin = bin;
      seenArgs = args;
      return envelope;
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.provider, "claude");
  assert.equal(okRes.models.length, 2);
  assert.equal(seenBin, "/custom/orca");
  assert.deepEqual(seenArgs, ["agent", "models", "--agent", "claude", "--json"]);

  const enoentRes = discoverLiveModels("codex", {
    execFn: () => {
      throw new Error("spawnSync orca ENOENT");
    },
  });
  assert.equal(enoentRes.ok, false);
  assert.deepEqual(enoentRes.models, []);
  assert.match(enoentRes.error, /ENOENT/);

  const badJsonRes = discoverLiveModels("antigravity", {
    execFn: () => "not-json",
  });
  assert.equal(badJsonRes.ok, false);
  assert.deepEqual(badJsonRes.models, []);
});

test("v3.1.0 routing: selectModelForRole with liveCatalog upgrades dynamically, keeps Neon out of Tiers 1-3, and runner probes liveCatalog", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false },
      { id: "gemini-helium", isDefault: false },
      { id: "gemini-4-hydrogen", isDefault: false },
    ],
    claude: [
      { id: "opus", resolvedModel: "claude-opus-5-7", isDefault: false },
      { id: "claude-opus-5-7", resolvedModel: "claude-opus-5-7", isDefault: true },
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: false },
      { id: "claude-sonnet-5-7", resolvedModel: "claude-sonnet-5-7", isDefault: false },
      { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
    codex: [
      { id: "gpt-6-luna", isDefault: true },
      { id: "gpt-5.6-luna", isDefault: false },
    ],
  };

  for (const tier of [1, 2, 3]) {
    const pick = selectModelForRole({
      tier,
      availableProviders: ["antigravity", "claude", "codex"],
      liveCatalog,
    });
    assert.notEqual(pick.model, "gemini-4-neon");
    assert.equal(pick.model, "gemini-helium");
  }

  // Soft Cross-Model Review picks upgraded live claude-opus-5-7 even with allowedModels: ["opus"]
  const rev = selectModelForRole({
    role: "review",
    builder: { provider: "antigravity", model: "gemini-helium" },
    availableProviders: ["antigravity", "claude", "codex"],
    allowedModels: ["opus", "gemini-helium"],
    liveCatalog,
  });
  assert.equal(rev.crossModel, true);
  assert.equal(rev.provider, "claude");
  assert.equal(rev.model, "claude-opus-5-7");

  // Explicitly listing older + newer allowed version never picks the obsolete one
  const revLatestAllowed = selectModelForRole({
    role: "review",
    builder: { provider: "antigravity", model: "gemini-helium" },
    availableProviders: ["antigravity", "claude"],
    allowedModels: ["claude-opus-5-6", "claude-opus-5-7"],
    liveCatalog,
  });
  assert.equal(revLatestAllowed.model, "claude-opus-5-7");

  // buildLiveRoutingReport reports unavailable providers cleanly
  const report = buildLiveRoutingReport({
    discoverFn: (prov) =>
      prov === "codex"
        ? { ok: false, provider: prov, models: [], error: "offline" }
        : { ok: true, provider: prov, models: liveCatalog[prov], error: null },
  });
  assert.deepEqual(report.unavailableProviders, ["codex"]);
  assert.equal(report.tiers[4].byProvider.claude[0].model, "claude-opus-5-7");
  assert.equal(report.tiers[1].primary.model, "gemini-helium");

  // Runner probes liveCatalog via discoverFn and dispatches latest live model
  withTempDir((repo) => {
    const pickedModels = [];
    const drv = createDriver("direct", {
      exec: (_cmd, args) => {
        const mIdx = args.indexOf("--model");
        if (mIdx >= 0) pickedModels.push(args[mIdx + 1]);
        const prompt = args.join(" ");
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, "# SPEC\n", "utf8");
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });
    const run = startRun(repo, {
      runId: "live-probe-1",
      goal: "Live probe routing",
      skipGrill: true,
      dryRun: true,
      driverInstance: drv,
      discoverFn: (prov) => ({ ok: true, provider: prov, models: liveCatalog[prov] || [], error: null }),
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: "SPEC.md" }),
        gate_spec: () => ({ ok: true }),
        slice: (st) => {
          const s = selectModelForRole({
            role: "slice",
            availableProviders: st.availableProviders,
            liveCatalog: st.liveCatalog,
          });
          st.builder = { provider: s.provider, model: s.model };
          return { ok: true };
        },
        gate_diff: () => ({ ok: true }),
        review: (st) => {
          const r = selectModelForRole({
            role: "review",
            builder: st.builder,
            availableProviders: st.availableProviders,
            liveCatalog: st.liveCatalog,
          });
          return { ok: true, roleSpec: r, findings: [] };
        },
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(run.stage, "waiting_gate2");
    assert.equal(run.lastReviewer.model, "claude-opus-5-7");
    assert.equal(run.lastReviewer.crossModel, true);
    assert.ok(pickedModels.length === 0);
  });
});

test("F1: allowedModels family alias never authorizes provider default when requested family is absent", () => {
  // sol absent on codex (only luna live) -> must throw
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["codex"],
        allowedModels: ["sol"],
        liveCatalog: {
          codex: [
            { id: "gpt-6-luna", isDefault: true },
            { id: "gpt-5.6-luna", isDefault: false },
          ],
        },
      }),
    /available ∩ allowed is empty/
  );

  // haiku absent on claude at tier 4 -> must throw (never authorize claude-opus-5-6)
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["claude"],
        allowedModels: ["haiku"],
        liveCatalog: {
          claude: [
            { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
            { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
          ],
        },
      }),
    /available ∩ allowed is empty/
  );

  // helium absent on antigravity -> must throw (never authorize gemini-4-neon)
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["antigravity"],
        allowedModels: ["helium"],
        liveCatalog: {
          antigravity: [
            { id: "gemini-4-neon", isDefault: true },
            { id: "gemini-4-carbon", isDefault: false },
          ],
        },
      }),
    /available ∩ allowed is empty/
  );

  // Explicit deprecation hydrogen -> helium is allowed when helium IS live
  const hydrogenUpgraded = selectModelForRole({
    tier: 1,
    availableProviders: ["antigravity"],
    allowedModels: ["hydrogen"],
    liveCatalog: {
      antigravity: [
        { id: "gemini-4-neon", isDefault: true },
        { id: "gemini-helium", isDefault: false },
      ],
    },
  });
  assert.equal(hydrogenUpgraded.model, "gemini-helium");

  // hydrogen without helium live must NOT authorize gemini-4-neon
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["antigravity"],
        allowedModels: ["hydrogen"],
        liveCatalog: {
          antigravity: [{ id: "gemini-4-neon", isDefault: true }],
        },
      }),
    /available ∩ allowed is empty/
  );
});

test("F2: family-based Neon and Carbon ban prevents gemini-5-neon and gemini-4-carbon on Tiers 1-3", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-5-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false },
    ],
    claude: [
      { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
      { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  for (const tier of [1, 2, 3]) {
    // Antigravity-only with only neon + carbon MUST fail closed on Tiers 1-3
    assert.throws(
      () =>
        selectModelForRole({
          tier,
          availableProviders: ["antigravity"],
          liveCatalog,
        }),
      /available ∩ allowed is empty/,
      `tier ${tier} antigravity-only must reject neon and carbon`
    );

    const multi = selectModelForRole({
      tier,
      availableProviders: ["antigravity", "claude", "codex"],
      liveCatalog,
    });
    assert.equal(multi.provider, "claude", `tier ${tier} must fall back to claude`);
    assert.notEqual(detectModelFamily(multi.model), "neon");
    assert.notEqual(detectModelFamily(multi.model), "carbon");
  }

  // buildLiveRoutingReport also excludes both gemini-5-neon and gemini-4-carbon on Tiers 1-3
  const report = buildLiveRoutingReport({
    providers: ["antigravity"],
    discoverFn: () => ({ ok: true, provider: "antigravity", models: liveCatalog.antigravity, error: null }),
  });
  for (const tier of [1, 2, 3]) {
    const agyList = report.tiers[tier].byProvider.antigravity || [];
    assert.ok(
      agyList.every((c) => !isBannedOnTier1To3(c.model)),
      `report tier ${tier} must exclude neon and carbon`
    );
    assert.equal(report.tiers[tier].primary, null);
  }
  assert.equal(report.tiers[4].primary.model, "gemini-5-neon");
  // Tier 5 security advisors include gemini-4-carbon at high (never xhigh)
  assert.equal(report.designCouncil.securityAdvisors[0].model, "gemini-4-carbon");
  assert.equal(report.designCouncil.securityAdvisors[0].effort, "high");
});

test("F3 & F6: real startRun + resumeRun re-probes live models per-provider and passes live --model to driver", () => {
  withTempDir((repo) => {
    const git = (args) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
      return res;
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# F3/F6\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f3-f6-live-wiring"]);

    const captured = [];
    const drv = createDriver("direct", {
      exec: (cmd, args) => {
        const mIdx = args.indexOf("--model");
        const model = mIdx >= 0 ? args[mIdx + 1] : null;
        const prompt = args.join(" ");
        captured.push({ cmd, model, prompt });

        if (/GRILL_QUESTIONS/i.test(prompt)) {
          return {
            status: 0,
            stdout: JSON.stringify({
              result: 'GRILL_QUESTIONS\n```json\n[{"question":"Ship live routing?","options":["Yes","No"]}]\n```',
            }),
            stderr: "",
          };
        }
        if (/Write SPEC\.md/i.test(prompt)) {
          const m = prompt.match(/exact path `([^`]+)`/);
          const abs = path.join(repo, m[1]);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(
            abs,
            "# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nF3/F6.\n\n## Files Touched\n- `src/live.mjs` — Create\n\n## Test Plan\nRun node.\n",
            "utf8"
          );
        } else if (/Execute slice/i.test(prompt)) {
          fs.mkdirSync(path.join(repo, "src"), { recursive: true });
          fs.writeFileSync(path.join(repo, "src", "live.mjs"), "export const live = true;\n", "utf8");
        } else if (/Run neon-review/i.test(prompt)) {
          fs.writeFileSync(
            path.join(repo, "REVIEW.md"),
            "VERDICT: PASS\n\nNo open findings.\n",
            "utf8"
          );
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const startState = startRun(repo, {
      runId: "f3-f6-live-wiring",
      goal: "Verify live --model wiring across start and resume",
      driver: "direct",
      driverInstance: drv,
      availableProviders: ["claude"],
      cliOverrides: {
        baseBranch: "main",
        testCmd: 'node -e "console.log(\'F3_F6_OK\')"',
      },
      discoverFn: (prov) => {
        if (prov === "claude") {
          return {
            ok: true,
            provider: prov,
            models: [
              { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
              { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
              { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
            ],
            error: null,
          };
        }
        if (prov === "codex") {
          return {
            ok: true,
            provider: prov,
            models: [{ id: "gpt-6-luna", isDefault: true }],
            error: null,
          };
        }
        return { ok: false, provider: prov, models: [], error: "offline" };
      },
    });

    assert.equal(startState.stage, "waiting_gate1", `start haltReason=${startState.haltReason}`);
    const planCall = captured.find((c) => /GRILL_QUESTIONS/i.test(c.prompt));
    assert.ok(planCall, "expected real plan_grill driver call");
    assert.equal(planCall.model, "claude-opus-5-6");

    // Seed saved codex catalog explicitly to verify per-provider merge keeps saved codex when fresh probe fails
    const persisted = loadRunState(repo, "f3-f6-live-wiring");
    persisted.liveCatalog.codex = [{ id: "gpt-6-luna", resolvedModel: "gpt-6-luna", isDefault: true }];
    saveRunState(repo, persisted);

    const resumed = resumeRun(repo, "f3-f6-live-wiring", {
      answers: { "Ship live routing?": "Yes" },
      driver: "direct",
      driverInstance: drv,
      discoverFn: (prov) => {
        if (prov === "claude") {
          return {
            ok: true,
            provider: prov,
            models: [
              { id: "claude-opus-5-7", resolvedModel: "claude-opus-5-7", isDefault: true },
              { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: false },
              { id: "claude-sonnet-5-7", resolvedModel: "claude-sonnet-5-7", isDefault: false },
              { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
            ],
            error: null,
          };
        }
        return { ok: false, provider: prov, models: [], error: "temporarily offline" };
      },
    });

    assert.equal(resumed.stage, "waiting_gate2", `resume haltReason=${resumed.haltReason}`);
    const specCall = captured.find((c) => /Write SPEC\.md/i.test(c.prompt));
    const reviewCall = captured.find((c) => /Run neon-review/i.test(c.prompt));
    assert.ok(specCall, "expected real spec_write driver call");
    assert.ok(reviewCall, "expected real review driver call");
    assert.equal(specCall.model, "claude-opus-5-7");
    assert.equal(reviewCall.model, "claude-opus-5-7");
    assert.equal(resumed.lastReviewer.model, "claude-opus-5-7");
    // Per-provider merge retained codex entry when fresh codex probe failed
    assert.deepEqual(
      resumed.liveCatalog.codex.map((m) => m.id),
      ["gpt-6-luna"]
    );
    assert.ok(resumed.liveCatalog.claude.some((m) => m.id === "claude-opus-5-7"));
  });
});

test("F4: Codex preferred families pick gpt-6.3-sol at tier 4 when live and fall back to gpt-6-luna", () => {
  const solCatalog = {
    codex: [
      { id: "gpt-6.3-sol", isDefault: true },
      { id: "gpt-6-luna", isDefault: false },
    ],
  };
  const solPick = selectModelForRole({
    tier: 4,
    availableProviders: ["codex"],
    liveCatalog: solCatalog,
  });
  assert.equal(solPick.model, "gpt-6.3-sol");

  const solAliasPick = selectModelForRole({
    tier: 4,
    availableProviders: ["codex"],
    allowedModels: ["sol"],
    liveCatalog: solCatalog,
  });
  assert.equal(solAliasPick.model, "gpt-6.3-sol");

  const solExactPick = selectModelForRole({
    tier: 4,
    availableProviders: ["codex"],
    allowedModels: ["gpt-6.3-sol"],
    liveCatalog: solCatalog,
  });
  assert.equal(solExactPick.model, "gpt-6.3-sol");

  // Explicit allowedModels: ["luna"] still works when sol is also live
  const lunaAllowedPick = selectModelForRole({
    tier: 4,
    availableProviders: ["codex"],
    allowedModels: ["luna"],
    liveCatalog: solCatalog,
  });
  assert.equal(lunaAllowedPick.model, "gpt-6-luna");

  // Today's live host (only luna) selects gpt-6-luna
  const lunaOnlyCatalog = {
    codex: [
      { id: "gpt-6-luna", isDefault: true },
      { id: "gpt-5.6-luna", isDefault: false },
    ],
  };
  assert.equal(
    selectModelForRole({ tier: 4, availableProviders: ["codex"], liveCatalog: lunaOnlyCatalog }).model,
    "gpt-6-luna"
  );
  // Offline static default remains gpt-6-luna
  assert.equal(
    selectModelForRole({ tier: 4, availableProviders: ["codex"] }).model,
    "gpt-6-luna"
  );
});

test("F5: Antigravity Gemini requests never fall through to Antigravity-hosted Claude", () => {
  const liveCatalog = {
    antigravity: [{ id: "claude-opus-5-5", isDefault: true }],
    claude: [{ id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true }],
  };

  const resolved = resolveLatestInFamily("gemini-4-neon", liveCatalog.antigravity, "antigravity");
  assert.equal(resolved.model, null);
  assert.equal(resolved.unavailable, true);

  const pick = selectModelForRole({
    tier: 4,
    availableProviders: ["antigravity", "claude"],
    liveCatalog,
  });
  assert.equal(pick.provider, "claude");
  assert.equal(pick.model, "claude-opus-5-6");

  // Antigravity-only with only claude-opus-5-5 cannot satisfy Gemini tiers
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["antigravity"],
        liveCatalog: { antigravity: [{ id: "claude-opus-5-5", isDefault: true }] },
      }),
    /available ∩ allowed is empty/
  );
});

test("F7: parseVersionTuple strips [1m], @date, -YYYYMMDD, and Bedrock -v1:0 suffixes", () => {
  assert.deepEqual(parseVersionTuple("claude-opus-5-6[1m]"), [5, 6]);
  assert.deepEqual(parseVersionTuple("claude-opus-5-6@20260101"), [5, 6]);
  assert.deepEqual(parseVersionTuple("claude-opus-5-20260101-v1:0"), [5, 0]);
});

test("F8: discoverLiveModels sets killSignal SIGKILL and formats object parsed.error cleanly", () => {
  let seenOptions = null;
  const resMsg = discoverLiveModels("claude", {
    execFn: (_cmd, _args, options) => {
      seenOptions = options;
      return JSON.stringify({ ok: false, error: { message: "provider down" } });
    },
  });
  assert.equal(seenOptions.killSignal, "SIGKILL");
  assert.equal(resMsg.ok, false);
  assert.equal(resMsg.error, "provider down");

  const resObj = discoverLiveModels("codex", {
    execFn: () => JSON.stringify({ ok: false, error: { code: "E_TIMEOUT" } }),
  });
  assert.equal(resObj.ok, false);
  assert.equal(resObj.error, '{"code":"E_TIMEOUT"}');
  assert.doesNotMatch(resObj.error, /\[object Object\]/);
});

test("F9: offline allowedModels supports family aliases without liveCatalog", () => {
  assert.equal(
    selectModelForRole({ tier: 4, availableProviders: ["antigravity"], allowedModels: ["neon"] }).model,
    "gemini-4-neon"
  );
  assert.equal(
    selectModelForRole({ tier: 1, availableProviders: ["antigravity"], allowedModels: ["helium"] }).model,
    "gemini-helium"
  );
  // Carbon is banned from Tiers 1-3 even offline, and allowed on Tier 5 security audit at high
  assert.throws(
    () => selectModelForRole({ tier: 1, availableProviders: ["antigravity"], allowedModels: ["carbon"] }),
    /available ∩ allowed is empty/
  );
  const carbonT5 = selectModelForRole({
    role: "audit",
    tier: 5,
    availableProviders: ["antigravity"],
    allowedModels: ["carbon"],
  });
  assert.equal(carbonT5.model, "gemini-4-carbon");
  assert.equal(carbonT5.effort, "high");
  assert.equal(
    selectModelForRole({ tier: 3, availableProviders: ["codex"], allowedModels: ["luna"] }).model,
    "gpt-6-luna"
  );
  assert.equal(
    selectModelForRole({ tier: 4, availableProviders: ["claude"], allowedModels: ["opus"] }).model,
    "claude-opus-5-6"
  );
  assert.equal(
    selectModelForRole({ tier: 3, availableProviders: ["claude"], allowedModels: ["sonnet"] }).model,
    "claude-sonnet-5-6"
  );
  assert.equal(
    selectModelForRole({ tier: 5, availableProviders: ["claude"], allowedModels: ["fable"] }).model,
    "claude-fable-5-2"
  );
  assert.equal(
    selectModelForRole({ tier: 1, availableProviders: ["claude"], allowedModels: ["haiku"] }).model,
    "claude-haiku-5-5"
  );
  // Offline builder-fallback matching proves sol, astra, terra aliases also work offline
  assert.equal(
    selectModelForRole({
      role: "review",
      tier: 4,
      builder: { provider: "codex", model: "gpt-6.3-sol" },
      availableProviders: ["codex"],
      allowedModels: ["sol"],
    }).model,
    "gpt-6.3-sol"
  );
  assert.equal(
    selectModelForRole({
      role: "review",
      tier: 4,
      builder: { provider: "codex", model: "gpt-6.2-astra" },
      availableProviders: ["codex"],
      allowedModels: ["astra"],
    }).model,
    "gpt-6.2-astra"
  );
  assert.equal(
    selectModelForRole({
      role: "review",
      tier: 3,
      builder: { provider: "codex", model: "gpt-6.1-terra" },
      availableProviders: ["codex"],
      allowedModels: ["terra"],
    }).model,
    "gpt-6.1-terra"
  );
  // Absent offline family alias does not match unrelated models
  assert.throws(
    () => selectModelForRole({ tier: 4, availableProviders: ["codex"], allowedModels: ["sol"] }),
    /available ∩ allowed is empty/
  );
  assert.throws(
    () => selectModelForRole({ tier: 4, availableProviders: ["codex"], allowedModels: ["astra"] }),
    /available ∩ allowed is empty/
  );
  assert.throws(
    () => selectModelForRole({ tier: 3, availableProviders: ["codex"], allowedModels: ["terra"] }),
    /available ∩ allowed is empty/
  );
});

test("F10: normalizeAllowedSet fails closed on malformed provider-only entries like codex:", () => {
  assert.throws(
    () =>
      selectModelForRole({
        tier: 3,
        availableProviders: ["codex", "antigravity", "claude"],
        allowedModels: ["codex:"],
      }),
    /available ∩ allowed is empty/
  );
  assert.throws(
    () =>
      selectModelForRole({
        tier: 4,
        availableProviders: ["codex"],
        allowedModels: ["codex:   ", "   "],
      }),
    /available ∩ allowed is empty/
  );
});

test("F11 & F14a: stripModelSuffixes handles chained suffixes in detectModelFamily and parseVersionTuple", () => {
  assert.equal(detectModelFamily("gemini-5-neon[1m]"), "neon");
  assert.deepEqual(parseVersionTuple("gemini-5-neon[1m]"), [5, 0]);
  assert.equal(detectModelFamily("gemini-5-neon@20260101"), "neon");
  assert.deepEqual(parseVersionTuple("gemini-5-neon@20260101"), [5, 0]);
  assert.equal(detectModelFamily("gemini-5-neon@latest"), "neon");
  assert.deepEqual(parseVersionTuple("gemini-5-neon@latest"), [5, 0]);
  assert.equal(detectModelFamily("claude-opus-5-6[1m]@20260101"), "opus");
  assert.deepEqual(parseVersionTuple("claude-opus-5-6[1m]@20260101"), [5, 6]);
  assert.equal(detectModelFamily("claude-opus-5-20260101-v1:0"), "opus");
  assert.deepEqual(parseVersionTuple("claude-opus-5-20260101-v1:0"), [5, 0]);
  assert.equal(detectModelFamily("orchestrator-neon@latest"), null);

  // Tiers 1-3 must never select suffixed Neon or Carbon models
  const liveCatalog = {
    antigravity: [
      { id: "gemini-5-neon[1m]", isDefault: true },
      { id: "gemini-5-neon@20260101", isDefault: false },
      { id: "gemini-5-neon@latest", isDefault: false },
      { id: "gemini-4-carbon[1m]", isDefault: false },
      { id: "gemini-helium", isDefault: false },
    ],
  };
  for (const tier of [1, 2, 3]) {
    const choice = selectModelForRole({
      tier,
      availableProviders: ["antigravity"],
      liveCatalog,
    });
    assert.equal(choice.model, "gemini-helium", `tier ${tier} must pick helium over suffixed neon/carbon`);
    assert.notEqual(detectModelFamily(choice.model), "neon");
    assert.notEqual(detectModelFamily(choice.model), "carbon");
  }
});

test("F12: review builder fallback does not return hardcoded gemini-4-neon when no live Gemini exists", () => {
  assert.throws(
    () =>
      selectModelForRole({
        role: "review",
        tier: 4,
        builder: { provider: "antigravity", model: "gemini-4-neon" },
        availableProviders: ["antigravity"],
        liveCatalog: {
          antigravity: [{ id: "claude-opus-5-5", isDefault: true }],
        },
      }),
    /available ∩ allowed is empty/
  );
});

test("F13: buildLiveRoutingReport returns structured error entry when a tier has 0 eligible models", () => {
  const report = buildLiveRoutingReport({
    providers: ["antigravity"],
    liveCatalog: {
      antigravity: [{ id: "claude-opus-5-5", isDefault: true }],
    },
  });
  for (const tier of [1, 2, 3, 4, 5]) {
    assert.equal(report.tiers[tier].primary, null);
    assert.equal(typeof report.tiers[tier].error, "string");
    assert.match(report.tiers[tier].error, /available ∩ allowed is empty/);
  }
});

test("F14b: discoverLiveModels stringifies error when parsed.error.message is non-string", () => {
  const res = discoverLiveModels("claude", {
    execFn: () =>
      JSON.stringify({
        ok: false,
        error: { message: { detail: "structured failure" }, code: "E_BAD" },
      }),
  });
  assert.equal(res.ok, false);
  assert.equal(typeof res.error, "string");
  assert.equal(res.error, '{"message":{"detail":"structured failure"},"code":"E_BAD"}');
  assert.doesNotMatch(res.error, /\[object Object\]/);
});

test("v3.2.0 routing: Carbon banned from T1-T3, T5 Security Specialist capped at high, T3 fallback sonnet high -> codex sol/latest high", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
      { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
    ],
    codex: [
      { id: "gpt-6-luna", isDefault: true },
      { id: "gpt-5.6-luna", isDefault: false },
    ],
  };

  // Carbon rejected by auditModelStaleness on Tiers 1-3
  for (const tier of [1, 2, 3]) {
    const audit = auditModelStaleness("gemini-4-carbon", liveCatalog.antigravity, "antigravity", { tier });
    assert.equal(audit.stale, true);
    assert.equal(audit.bannedOnTier, true);
  }

  // T3 fallback order: helium (medium) -> claude sonnet (high) -> codex (high, preferring sol if live)
  const t3Primary = selectModelForRole({ tier: 3, availableProviders: ["antigravity", "claude", "codex"], liveCatalog });
  assert.equal(t3Primary.provider, "antigravity");
  assert.equal(t3Primary.model, "gemini-helium");
  assert.equal(t3Primary.effort, "medium");

  const t3NoAgy = selectModelForRole({ tier: 3, availableProviders: ["claude", "codex"], liveCatalog });
  assert.equal(t3NoAgy.provider, "claude");
  assert.equal(t3NoAgy.model, "claude-sonnet-5-6");
  assert.equal(t3NoAgy.effort, "high");

  const t3CodexLuna = selectModelForRole({ tier: 3, availableProviders: ["codex"], liveCatalog });
  assert.equal(t3CodexLuna.provider, "codex");
  assert.equal(t3CodexLuna.model, "gpt-6-luna");
  assert.equal(t3CodexLuna.effort, "high");

  const codexWithSol = {
    ...liveCatalog,
    codex: [
      { id: "gpt-6.3-sol", isDefault: false },
      { id: "gpt-6-luna", isDefault: true },
    ],
  };
  const t3CodexSol = selectModelForRole({ tier: 3, availableProviders: ["codex"], liveCatalog: codexWithSol });
  assert.equal(t3CodexSol.model, "gpt-6.3-sol");
  assert.equal(t3CodexSol.effort, "high");

  // Carbon effort is ALWAYS clamped to high (never xhigh)
  assert.equal(clampEffortForModel("xhigh", "gemini-4-carbon", liveCatalog, "antigravity"), "high");
  assert.equal(clampEffortForModel("xhigh", "gemini-4-carbon", null, "antigravity"), "high");

  // Carbon is NOT in T4 routine routing table
  const report = buildLiveRoutingReport({ liveCatalog });
  assert.ok((report.tiers[4].byProvider.antigravity || []).every((c) => detectModelFamily(c.model) !== "carbon"));
  for (const tier of [1, 2, 3]) {
    assert.ok((report.tiers[tier].byProvider.antigravity || []).every((c) => detectModelFamily(c.model) !== "carbon"));
  }
  // T5 has Carbon (high) + Fable (high) + xhigh escalations
  assert.ok(report.tiers[5].byProvider.antigravity.some((c) => c.model === "gemini-4-carbon" && c.effort === "high"));
  assert.ok(report.tiers[5].byProvider.claude.some((c) => c.model === "claude-fable-5-2" && c.effort === "high"));
  assert.ok(report.tiers[5].byProvider.claude.some((c) => c.model === "claude-opus-5-6" && c.effort === "xhigh"));
});

test("v3.2.0 routing: resolveDesignCouncil handles cross-provider, soft fallback, security advisors, and fail-closed", () => {
  const catalogs = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true, efforts: [{ value: "high" }, { value: "xhigh" }] },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
    codex: [{ id: "gpt-6-luna", isDefault: true }],
  };

  // Both providers live -> Neon high Lead + Claude Opus high Challenger
  const cross = resolveDesignCouncil({ catalogs, securitySensitive: true });
  assert.equal(cross.lead.provider, "antigravity");
  assert.equal(cross.lead.model, "gemini-4-neon");
  assert.equal(cross.lead.effort, "high");
  assert.equal(cross.challenger.provider, "claude");
  assert.equal(cross.challenger.model, "claude-opus-5-6");
  assert.equal(cross.challenger.effort, "high");
  assert.equal(cross.crossProvider, true);
  assert.equal(cross.maxRounds, 2);
  assert.equal(cross.fallbackReason, null);
  assert.deepEqual(
    cross.securityAdvisors.map((a) => `${a.provider}:${a.model}:${a.effort}`),
    ["claude:claude-fable-5-2:high", "antigravity:gemini-4-carbon:high"]
  );
  assert.deepEqual(cross.carbonQuotas, CARBON_HARD_QUOTAS);

  // preferredLead = claude -> Opus Lead + Neon Challenger
  const swapped = resolveDesignCouncil({ catalogs, preferredLead: "claude:opus" });
  assert.equal(swapped.lead.provider, "claude");
  assert.equal(swapped.challenger.provider, "antigravity");
  assert.equal(swapped.challenger.model, "gemini-4-neon");
  assert.equal(swapped.crossProvider, true);

  // Soft Fallback (antigravity only, non-security default) -> fresh Neon high, NO Carbon!
  const agyOnly = resolveDesignCouncil({ catalogs, availableProviders: ["antigravity"] });
  assert.equal(agyOnly.lead.model, "gemini-4-neon");
  assert.equal(agyOnly.challenger.provider, "antigravity");
  assert.equal(agyOnly.challenger.model, "gemini-4-neon");
  assert.equal(agyOnly.challenger.effort, "high");
  assert.equal(agyOnly.challenger.freshContext, true);
  assert.equal(agyOnly.crossProvider, false);
  assert.equal(agyOnly.securitySensitive, false);
  assert.ok(agyOnly.fallbackReason);
  assert.match(agyOnly.fallbackReason, /non-security|quota|fresh/i);

  // Soft Fallback (antigravity only, securitySensitive: false explicit) -> fresh Neon high, NO Carbon!
  const agyNonSec = resolveDesignCouncil({
    catalogs,
    availableProviders: ["antigravity"],
    securitySensitive: false,
  });
  assert.equal(agyNonSec.lead.model, "gemini-4-neon");
  assert.equal(agyNonSec.challenger.provider, "antigravity");
  assert.equal(agyNonSec.challenger.model, "gemini-4-neon");
  assert.equal(agyNonSec.challenger.effort, "high");
  assert.equal(agyNonSec.challenger.freshContext, true);
  assert.equal(agyNonSec.crossProvider, false);
  assert.ok(agyNonSec.fallbackReason);

  // Soft Fallback (antigravity only, securitySensitive: true) -> Plan Challenger stays fresh Neon high (NO auto-Carbon in Plan!)
  const agySec = resolveDesignCouncil({
    catalogs,
    availableProviders: ["antigravity"],
    securitySensitive: true,
  });
  assert.equal(agySec.lead.model, "gemini-4-neon");
  assert.equal(agySec.challenger.provider, "antigravity");
  assert.equal(agySec.challenger.model, "gemini-4-neon");
  assert.equal(agySec.challenger.effort, "high");
  assert.equal(agySec.challenger.freshContext, true);
  assert.equal(agySec.crossProvider, false);
  assert.ok(agySec.fallbackReason);
  assert.deepEqual(
    agySec.securityAdvisors.map((a) => `${a.provider}:${a.model}:${a.effort}`),
    ["antigravity:gemini-4-carbon:high"]
  );

  // Soft Fallback (antigravity only, securitySensitive: true, Carbon unavailable) -> fresh Neon high
  const agySecNoCarbon = resolveDesignCouncil({
    catalogs: { antigravity: [{ id: "gemini-4-neon", isDefault: true }] },
    availableProviders: ["antigravity"],
    securitySensitive: true,
  });
  assert.equal(agySecNoCarbon.challenger.model, "gemini-4-neon");
  assert.equal(agySecNoCarbon.challenger.freshContext, true);

  // Soft Fallback (claude only, non-security default) -> fresh Opus high, NO Fable!
  const claudeOnly = resolveDesignCouncil({ catalogs, availableProviders: ["claude"] });
  assert.equal(claudeOnly.lead.model, "claude-opus-5-6");
  assert.equal(claudeOnly.challenger.model, "claude-opus-5-6");
  assert.equal(claudeOnly.challenger.effort, "high");
  assert.equal(claudeOnly.challenger.freshContext, true);
  assert.equal(claudeOnly.crossProvider, false);
  assert.ok(claudeOnly.fallbackReason);

  // Soft Fallback (claude only, securitySensitive: true) -> Plan Challenger stays fresh Opus high (no auto-Fable in Plan)
  const claudeSec = resolveDesignCouncil({
    catalogs,
    availableProviders: ["claude"],
    securitySensitive: true,
  });
  assert.equal(claudeSec.lead.model, "claude-opus-5-6");
  assert.equal(claudeSec.challenger.model, "claude-opus-5-6");
  assert.equal(claudeSec.challenger.effort, "high");
  assert.equal(claudeSec.challenger.freshContext, true);
  assert.equal(claudeSec.crossProvider, false);
  assert.ok(claudeSec.fallbackReason);
  assert.deepEqual(
    claudeSec.securityAdvisors.map((a) => `${a.provider}:${a.model}:${a.effort}`),
    ["claude:claude-fable-5-2:high"]
  );

  // Soft Fallback (single model allowed) -> same model fresh context
  const singleModel = resolveDesignCouncil({
    catalogs,
    availableProviders: ["antigravity"],
    allowedModels: ["gemini-4-neon"],
  });
  assert.equal(singleModel.lead.model, "gemini-4-neon");
  assert.equal(singleModel.challenger.model, "gemini-4-neon");
  assert.equal(singleModel.challenger.freshContext, true);
  assert.equal(singleModel.crossProvider, false);

  // Fail-closed when available ∩ allowed is empty
  assert.throws(
    () =>
      resolveDesignCouncil({
        catalogs,
        availableProviders: ["codex"],
        allowedModels: ["sol"],
      }),
    /available ∩ allowed is empty/
  );

  // F3: same-provider Tier 4 non-specialist fallback uses "same-provider Tier 4 model" label
  const codexT4Fallback = resolveDesignCouncil({
    catalogs: {
      codex: [
        { id: "gpt-6.2-sol", isDefault: true },
        { id: "gpt-6.2-astra", isDefault: false },
      ],
    },
    availableProviders: ["codex"],
    securitySensitive: false,
  });
  assert.equal(codexT4Fallback.challenger.model, "gpt-6.2-astra");
  assert.match(codexT4Fallback.fallbackReason, /same-provider Tier 4 model/);
  assert.doesNotMatch(codexT4Fallback.fallbackReason, /same-provider specialist/);
});

test("F5 (v3.2.3 audit): startRun and resumeRun propagate securityAudit to single-provider challenger model", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true, efforts: [{ value: "high" }] },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false },
    ],
  };

  // Start paused at Gate 1 with securityAudit: false -> challenger is fresh gemini-4-neon
  withTempDir((repo) => {
    const specRel = "docs/specs/f5-nonsec/SPEC.md";
    const started = startRun(repo, {
      runId: "f5-nonsec",
      goal: "Non-security single-provider council",
      specPath: specRel,
      driver: "direct",
      council: true,
      securityAudit: false,
      availableProviders: ["antigravity"],
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        plan_grill: () => ({ ok: true, grillQuestions: [{ question: "Confirm?" }] }),
      },
    });
    assert.equal(started.stage, "waiting_gate1");
    assert.equal(started.council.challenger.model, "gemini-4-neon");
    assert.equal(started.council.challenger.freshContext, true);

    // Resume with securityAudit: false preserved -> stays gemini-4-neon
    const resumedNonSec = resumeRun(repo, "f5-nonsec", {
      answers: { q1: "Yes" },
      liveCatalog,
      stepHandlers: {
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(resumedNonSec.council.challenger.model, "gemini-4-neon");
  });

  // Start paused at Gate 1 with securityAudit: false, resume with securityAudit: true -> Plan Challenger stays fresh gemini-4-neon (no auto-Carbon in Plan)
  withTempDir((repo) => {
    const specRel = "docs/specs/f5-sec/SPEC.md";
    const started = startRun(repo, {
      runId: "f5-sec",
      goal: "Security single-provider council",
      specPath: specRel,
      driver: "direct",
      council: true,
      securityAudit: false,
      availableProviders: ["antigravity"],
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        plan_grill: () => ({ ok: true, grillQuestions: [{ question: "Confirm?" }] }),
      },
    });
    assert.equal(started.council.challenger.model, "gemini-4-neon");

    const resumedSec = resumeRun(repo, "f5-sec", {
      answers: { q1: "Yes" },
      securityAudit: true,
      liveCatalog,
      stepHandlers: {
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        council_security: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(resumedSec.council.challenger.model, "gemini-4-neon");
    assert.equal(resumedSec.council.challenger.effort, "high");
    assert.equal(resumedSec.council.securityAdvisors[0].model, "gemini-4-carbon");
    assert.equal(resumedSec.council.securityAdvisors[0].effort, "high");
  });
});

test("v3.2.0 council parser: fail-closed on missing/malformed verdicts and 0-challenge CHALLENGE/DISAGREE", () => {
  // Valid CONVERGED
  const conv = parseCouncilCritique("Notes look solid.\n\nVERDICT: CONVERGED\n");
  assert.equal(conv.ok, true);
  assert.equal(conv.verdict, "CONVERGED");

  // Ignores fenced examples and template choice lines
  const fenced = parseCouncilCritique(
    "```md\nVERDICT: DISAGREE\nC1: fake\n```\nVERDICT: CONVERGED | CHALLENGE | DISAGREE\nVERDICT: CONVERGED\n"
  );
  assert.equal(fenced.ok, true);
  assert.equal(fenced.verdict, "CONVERGED");

  // Valid CHALLENGE with C1, C2
  const chal = parseCouncilCritique(
    "C1 [lib/auth.mjs:42]: Missing CSRF check\n- **C2**: Race condition on refresh\nVERDICT: CHALLENGE\n"
  );
  assert.equal(chal.ok, true);
  assert.equal(chal.verdict, "CHALLENGE");
  assert.equal(chal.challenges.length, 2);
  assert.equal(chal.challenges[0].id, "C1");
  assert.equal(chal.challenges[0].fileLine, "lib/auth.mjs:42");
  assert.equal(chal.challenges[1].id, "C2");

  // Fail-closed cases
  assert.equal(parseCouncilCritique("").ok, false);
  assert.equal(parseCouncilCritique("Looks fine, ship it.").ok, false);
  assert.equal(parseCouncilCritique("VERDICT: MAYBE\n").ok, false);
  assert.equal(parseCouncilCritique("VERDICT: CHALLENGE\nNo numbered list here.").ok, false);
  assert.equal(parseCouncilCritique("VERDICT: DISAGREE\n").ok, false);

  // Open Trade-off parser
  const tradeOffs = parseOpenTradeOffs(
    "- C1: Accept — updated spec\n- C2: Open Trade-off: eventual consistency vs strict lock\n"
  );
  assert.equal(tradeOffs.length, 1);
  assert.equal(tradeOffs[0].id, "C2");
});

test("v3.2.0 runner --council: R1 converged, R1->R2 converged, R2 disagree cap, fail-closed verdict, and --security-audit", () => {
  const validSpec = `# SPEC\n\n**Grill Status:** Completed (2 questions answered)\n\n## Goal\nCouncil test.\n\n## Files Touched\n- \`src/a.mjs\` — Create\n\n## Test Plan\nRun node.\n`;
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  // (a) Round 1 CONVERGED proceeds immediately to slice
  withTempDir((repo) => {
    let sliceCalled = false;
    const run = startRun(repo, {
      runId: "council-r1-ok",
      goal: "R1 converged",
      skipGrill: true,
      council: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: (st) => {
          const abs = path.join(repo, st.specPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, validSpec, "utf8");
          return { ok: true, specPath: st.specPath };
        },
        council_draft: () => ({ ok: true, text: "Draft refined." }),
        council_critique: () => ({ ok: true, text: "No flaws.\nVERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => {
          sliceCalled = true;
          return { ok: true };
        },
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(sliceCalled, true);
    assert.equal(run.council.status, "converged");
    assert.equal(run.council.round, 1);
    assert.equal(run.stage, "waiting_gate2");
  });

  // (b) Round 1 CHALLENGE -> Round 2 rebuttal -> CONVERGED proceeds to slice
  withTempDir((repo) => {
    let critiqueCalls = 0;
    let rebuttalCalled = false;
    let sliceCalled = false;
    const run = startRun(repo, {
      runId: "council-r2-ok",
      goal: "R2 converged",
      skipGrill: true,
      council: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: (st) => {
          const abs = path.join(repo, st.specPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, validSpec, "utf8");
          return { ok: true, specPath: st.specPath };
        },
        council_draft: () => ({ ok: true, text: "Draft v1" }),
        council_critique: () => {
          critiqueCalls += 1;
          if (critiqueCalls === 1) {
            return { ok: true, text: "C1 [src/a.mjs:10]: Clarify error contract\nVERDICT: CHALLENGE\n" };
          }
          return { ok: true, text: "Verified.\nVERDICT: CONVERGED\n" };
        },
        council_rebuttal: () => {
          rebuttalCalled = true;
          return { ok: true, text: "- C1: Accept — documented error contract.\n" };
        },
        gate_spec: () => ({ ok: true }),
        slice: () => {
          sliceCalled = true;
          return { ok: true };
        },
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(critiqueCalls, 2);
    assert.equal(rebuttalCalled, true);
    assert.equal(sliceCalled, true);
    assert.equal(run.council.status, "converged");
    assert.equal(run.council.round, 2);
  });

  // (c) Round 2 DISAGREE halts at Round 2 cap (NEVER runs Round 3) and resumes cleanly with --council-resolved
  withTempDir((repo) => {
    let critiqueCalls = 0;
    const halted = startRun(repo, {
      runId: "council-r2-disagree",
      goal: "R2 disagree",
      skipGrill: true,
      council: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: (st) => {
          const abs = path.join(repo, st.specPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, validSpec, "utf8");
          return { ok: true, specPath: st.specPath };
        },
        council_draft: () => ({ ok: true, text: "Draft v1" }),
        council_critique: () => {
          critiqueCalls += 1;
          if (critiqueCalls === 1) {
            return { ok: true, text: "C1 [src/a.mjs:5]: Single vs multi-tenant key\nVERDICT: CHALLENGE\n" };
          }
          return { ok: true, text: "C1 [src/a.mjs:5]: Still unsafe across tenants\nVERDICT: DISAGREE\n" };
        },
        council_rebuttal: () => ({ ok: true, text: "- C1: Counter — single tenant only.\n" }),
      },
    });
    assert.equal(critiqueCalls, 2, "must NEVER run Round 3");
    assert.equal(halted.status, "needs_owner");
    assert.equal(halted.haltReason, "council_disagreement");
    assert.equal(halted.council.status, "needs_owner");
    assert.equal(halted.council.unresolved.length, 1);
    assert.equal(halted.council.grillQuestions.length, 1);

    const resumed = resumeRun(repo, "council-r2-disagree", {
      councilResolved: true,
      dryRun: true,
      noLiveProbe: true,
      stepHandlers: {
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(resumed.council.status, "converged");
    assert.equal(resumed.stage, "waiting_gate2");
  });

  // (d) Malformed/missing Challenger verdict fails closed
  withTempDir((repo) => {
    const failed = startRun(repo, {
      runId: "council-bad-verdict",
      goal: "Malformed verdict",
      skipGrill: true,
      council: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: (st) => {
          const abs = path.join(repo, st.specPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, validSpec, "utf8");
          return { ok: true, specPath: st.specPath };
        },
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "Looks great overall!" }),
      },
    });
    assert.equal(failed.status, "failed");
    assert.match(failed.haltReason, /failed closed/i);
  });

  // (e) --security-audit prefers T5 Security Specialist claude:fable high ahead of gemini-4-carbon high
  withTempDir((repo) => {
    let seenAdvisor = null;
    const run = startRun(repo, {
      runId: "council-security",
      goal: "Auth security audit",
      skipGrill: true,
      council: true,
      securityAudit: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: (st) => {
          const abs = path.join(repo, st.specPath);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, validSpec, "utf8");
          return { ok: true, specPath: st.specPath };
        },
        council_draft: () => ({ ok: true, text: "Auth draft" }),
        council_critique: () => ({ ok: true, text: "Clean.\nVERDICT: CONVERGED\n" }),
        council_security: (st) => {
          seenAdvisor = st.council.securityAdvisors[0];
          return { ok: true, advisor: seenAdvisor, text: "No auth blockers.\nVERDICT: CONVERGED\n" };
        },
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.ok(seenAdvisor);
    assert.equal(seenAdvisor.model, "claude-fable-5-2");
    assert.equal(seenAdvisor.effort, "high");
    assert.equal(run.council.securityDone, true);
    assert.equal(run.council.status, "converged");
    assert.equal(run.stage, "waiting_gate2");
  });
});

// --- Round 1 Audit Regression Tests (F1-F15) ---

test("F1 & F4 (audit): Orca driver --council reads artifact file without overwriting with worker-show JSON and deletes stale artifacts before dispatch", () => {
  withTempDir((repo) => {
    const git = (args) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
      return res;
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# F1\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f1-orca-council"]);

    const specRel = "docs/specs/f1/SPEC.md";
    const specDir = path.join(repo, "docs/specs/f1");
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(
      path.join(repo, specRel),
      `# SPEC\n\n**Grill Status:** Completed (1 question)\n\n## Goal\nOrca council.\n\n## Files Touched\n- \`src/a.mjs\` — Create\n\n## Test Plan\nRun node.\n`,
      "utf8"
    );
    // Pre-plant a stale council-r1.md (F4)
    const r1Path = path.join(specDir, "council-r1.md");
    fs.writeFileSync(r1Path, "VERDICT: CONVERGED\n(stale!)\n", "utf8");

    const prompts = [];
    let staleExistedDuringDispatch = null;
    let seq = 0;
    const orcaDriver = createDriver("orca", {
      exec: (_cmd, args) => {
        if (args[1] === "worker-start") {
          seq += 1;
          const specIdx = args.indexOf("--spec");
          const prompt = specIdx >= 0 ? args[specIdx + 1] : "";
          prompts.push(prompt);
          if (/Design Council Challenger/i.test(prompt)) {
            staleExistedDuringDispatch = fs.existsSync(r1Path);
            // Simulate worker writing exact artifact file named in prompt
            fs.writeFileSync(r1Path, "Clean design.\n\nVERDICT: CONVERGED\n", "utf8");
          }
          return {
            status: 0,
            stdout: JSON.stringify({
              ok: true,
              result: { dispatchId: `ctx_council_${seq}`, workspace: `ws::${repo}`, state: "ready" },
            }),
            stderr: "",
          };
        }
        if (args[1] === "worker-show") {
          // Real worker-show returns status metadata ONLY (no response text)
          return {
            status: 0,
            stdout: JSON.stringify({
              ok: true,
              result: { dispatchId: args[3], state: "succeeded", status: "succeeded" },
            }),
            stderr: "",
          };
        }
        if (args[1] === "worker-release") {
          return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });

    const liveCatalog = {
      antigravity: [
        { id: "gemini-4-neon", isDefault: true },
        { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
        { id: "gemini-helium", isDefault: false },
      ],
      claude: [
        { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
        { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
      ],
    };

    const run = startRun(repo, {
      runId: "f1-orca-council",
      goal: "Orca council test",
      specPath: specRel,
      driver: "orca",
      driverInstance: orcaDriver,
      skipGrill: true,
      council: true,
      wait: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });

    assert.equal(staleExistedDuringDispatch, false, "F4: stale council-r1.md must be deleted before dispatch");
    assert.ok(prompts.some((p) => p.includes("council-r1.md")), "F1: prompt must name exact artifact path");
    assert.equal(run.council.status, "converged", `F1: expected converged, got haltReason=${run.haltReason}`);
    assert.equal(fs.readFileSync(r1Path, "utf8"), "Clean design.\n\nVERDICT: CONVERGED\n");
  });

  // F4: direct driver with stale artifact on disk and empty response fails closed instead of reusing stale file
  withTempDir((repo) => {
    const specRel = "docs/specs/f4/SPEC.md";
    const specDir = path.join(repo, "docs/specs/f4");
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const r1Path = path.join(specDir, "council-r1.md");
    fs.writeFileSync(r1Path, "VERDICT: CONVERGED\n(stale!)\n", "utf8");

    const run = startRun(repo, {
      runId: "f4-stale-artifact",
      goal: "Stale file check",
      specPath: specRel,
      skipGrill: true,
      council: true,
      noLiveProbe: true,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "" }),
      },
    });
    assert.equal(run.status, "failed");
    assert.match(run.haltReason, /failed closed|empty/i);
  });
});

test("F2 & F3 (audit): council verdict rejects qualified/negated CONVERGED, tilde/4-bt/indented fences, and contradictory challenges", () => {
  const badVerdicts = [
    "VERDICT: CONVERGED is not warranted",
    "VERDICT: CONVERGED - but DISAGREE on C1",
    "VERDICT: CONVERGED, DISAGREE",
    "VERDICT: CONVERGED (CHALLENGE C1 still open)",
    "VERDICT: CONVERGED / DISAGREE pending",
    "~~~\nVERDICT: CONVERGED\n~~~\n",
    "````md\n```md\nexample\n```\nVERDICT: CONVERGED\n````\n",
    "    VERDICT: CONVERGED\n",
    "\tVERDICT: CONVERGED\n",
  ];
  for (const sample of badVerdicts) {
    const res = parseCouncilCritique(sample);
    assert.equal(res.ok, false, `must reject: ${JSON.stringify(sample)}`);
  }

  // Trailing punctuation only is OK
  assert.equal(parseCouncilCritique("Looks good.\nVERDICT: CONVERGED.\n").ok, true);
  assert.equal(parseCouncilCritique("Looks good!\nVERDICT: CONVERGED!\n").ok, true);

  // F3: Round 1 / security CONVERGED with ANY challenge fails closed
  const r1Contradict = parseCouncilCritique(
    "C1 [lib/auth.mjs:42]: SQL injection\n\nVERDICT: CONVERGED\n",
    { round: 1 }
  );
  assert.equal(r1Contradict.ok, false);

  const r1ResolvedContradict = parseCouncilCritique(
    "C1 [lib/auth.mjs:42] [resolved]: fixed\n\nVERDICT: CONVERGED\n",
    { round: 1 }
  );
  assert.equal(r1ResolvedContradict.ok, false);

  // F3: Round 2 CONVERGED with unresolved C1 fails closed; with all [resolved] passes
  const r2Unresolved = parseCouncilCritique(
    "C1 [lib/auth.mjs:42]: Still open\n\nVERDICT: CONVERGED\n",
    { round: 2 }
  );
  assert.equal(r2Unresolved.ok, false);

  const r2AllResolved = parseCouncilCritique(
    "C1 [lib/auth.mjs:42] [resolved]: Addressed in SPEC.md\n\nVERDICT: CONVERGED\n",
    { round: 2 }
  );
  assert.equal(r2AllResolved.ok, true);
  assert.equal(r2AllResolved.verdict, "CONVERGED");
});

test("F5 & F6 & F15 (audit): needs_owner cannot be bypassed by converged SPEC or unchanged hash, preserves escalationCommand & preferredLead, and runs pending security audit after owner resolution", () => {
  withTempDir((repo) => {
    const specRel = "docs/specs/f5/SPEC.md";
    const absSpec = path.join(repo, specRel);
    fs.mkdirSync(path.dirname(absSpec), { recursive: true });
    // Lead already wrote Design Council: converged before Round 2 DISAGREE
    const specWithConverged = `# SPEC\n\n**Grill Status:** Completed (1 question)\n**Design Council:** converged (Lead premature)\n\n## Goal\nF5.\n\n## Files Touched\n- \`src/a.mjs\` — Create\n\n## Test Plan\nRun node.\n`;
    fs.writeFileSync(absSpec, specWithConverged, "utf8");

    const liveCatalog = {
      antigravity: [
        { id: "gemini-4-neon", isDefault: true },
        { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "high" }] },
      ],
      claude: [
        { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
        { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
      ],
    };

    let critiqueCalls = 0;
    let securityCalls = 0;
    const halted = startRun(repo, {
      runId: "f5-owner-guard",
      goal: "F5 F6 F15",
      specPath: specRel,
      skipGrill: true,
      council: true,
      securityAudit: true,
      preferredLead: "claude:opus",
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => {
          critiqueCalls += 1;
          if (critiqueCalls === 1) {
            return { ok: true, text: "C1 [src/a.mjs:1]: Risk\nVERDICT: CHALLENGE\n" };
          }
          return { ok: true, text: "C1 [src/a.mjs:1]: Still disagree\nVERDICT: DISAGREE\n" };
        },
        council_rebuttal: () => ({ ok: true, text: "C1: Counter — keep design.\n" }),
      },
    });
    assert.equal(halted.status, "needs_owner");
    assert.equal(halted.council.lead.provider, "claude");
    assert.ok(halted.escalationCommand);
    assert.ok(halted.council.specHashAtHalt, "F5: must persist specHashAtHalt");

    // Plain resume with premature Design Council: converged must stay needs_owner AND preserve escalationCommand (F15)
    const stillHalted = resumeRun(repo, "f5-owner-guard", {
      dryRun: true,
      liveCatalog,
    });
    assert.equal(stillHalted.status, "needs_owner");
    assert.equal(stillHalted.haltReason, "council_disagreement");
    assert.ok(stillHalted.escalationCommand, "F15: escalationCommand must be preserved on plain resume");
    assert.equal(stillHalted.council.lead.provider, "claude", "F15: preferredLead must persist on resume");

    // Updating SPEC to escalated-to-owner changes hash -> clears needs_owner AND runs pending security audit (F6)
    fs.writeFileSync(
      absSpec,
      specWithConverged.replace("converged (Lead premature)", "escalated-to-owner (owner picked Option A)"),
      "utf8"
    );
    const resolved = resumeRun(repo, "f5-owner-guard", {
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        council_security: () => {
          securityCalls += 1;
          return { ok: true, text: "Security verified.\nVERDICT: CONVERGED\n" };
        },
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(securityCalls, 1, "F6: must run pending T5 security audit after owner resolution");
    assert.equal(resolved.council.securityDone, true);
    assert.equal(resolved.stage, "waiting_gate2");
  });
});

test("F7 & F8 (audit): --security-audit implies --council, embeds security C1..Cn in rebuttal, and re-runs T5 specialist (never letting T4 waive)", () => {
  // F7: securityAudit: true without council: true enables council automatically
  withTempDir((repo) => {
    let securityCalls = 0;
    let rebuttalPromptSeen = null;
    const specRel = "docs/specs/f7/SPEC.md";
    const absSpec = path.join(repo, specRel);
    fs.mkdirSync(path.dirname(absSpec), { recursive: true });
    fs.writeFileSync(absSpec, "# SPEC\n", "utf8");
    const liveCatalog = {
      antigravity: [
        { id: "gemini-4-neon", isDefault: true },
        { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "high" }] },
      ],
      claude: [
        { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
        { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
      ],
    };

    let t4Calls = 0;
    const run = startRun(repo, {
      runId: "f7-f8-sec-reconfirm",
      goal: "Security reconfirm",
      specPath: specRel,
      skipGrill: true,
      securityAudit: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => {
          t4Calls += 1;
          return { ok: true, text: "Clean.\nVERDICT: CONVERGED\n" };
        },
        council_security: () => {
          securityCalls += 1;
          if (securityCalls === 1) {
            return { ok: true, text: "C1 [lib/auth.mjs:7]: Missing token rotation\nVERDICT: CHALLENGE\n" };
          }
          return { ok: true, text: "Token rotation confirmed.\nVERDICT: CONVERGED\n" };
        },
        council_rebuttal: (st) => {
          rebuttalPromptSeen = st.council.challenges.map((c) => c.id);
          return { ok: true, text: "C1: Accept — added rotation.\n" };
        },
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(run.council.enabled, true, "F7: securityAudit must imply council");
    assert.deepEqual(rebuttalPromptSeen, ["C1"], "F8: security challenges passed into rebuttal");
    assert.equal(securityCalls, 2, "F8: T5 security specialist must re-run after rebuttal");
    assert.equal(t4Calls, 1, "F8: T4 challenger must not re-run to waive security blocker");
    assert.equal(run.council.status, "converged");
    assert.equal(run.stage, "waiting_gate2");
  });
});

test("F9 & F10 & F12 & F13 & F15 (audit): strict specialist/T4 families, Codex version tie-break, Carbon guards, and empty allowlist fail-closed", () => {
  // F9: Antigravity without Carbon & Claude without Fable -> securityAdvisors must be []
  const noSpecialists = {
    antigravity: [{ id: "gemini-4-neon", isDefault: true }],
    claude: [{ id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true }],
  };
  const dcNoSec = resolveDesignCouncil({ catalogs: noSpecialists });
  assert.deepEqual(dcNoSec.securityAdvisors, [], "F9: never substitute Neon/Opus as security specialist");

  // F10: Antigravity has Helium+Carbon only (no Neon), Claude has Opus -> Tier 4 MUST pick claude:opus
  const noNeon = {
    antigravity: [
      { id: "gemini-helium", isDefault: false },
      { id: "gemini-4-carbon", isDefault: false },
    ],
    claude: [{ id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true }],
  };
  const t4Pick = selectModelForRole({ tier: 4, availableProviders: ["antigravity", "claude"], liveCatalog: noNeon });
  assert.equal(t4Pick.provider, "claude");
  assert.equal(t4Pick.model, "claude-opus-5-6");
  const t4AgyOnly = buildLiveRoutingReport({ providers: ["antigravity"], liveCatalog: { antigravity: noNeon.antigravity } });
  assert.equal(t4AgyOnly.tiers[4].primary, null, "F10: Carbon/Helium must not become routine T4 primary");

  // F12: Tier 3 Codex without sol picks highest version (gpt-6-luna beats gpt-5.6-terra)
  const codexTerraVsLuna = {
    codex: [
      { id: "gpt-5.6-terra", isDefault: false },
      { id: "gpt-6-luna", isDefault: true },
    ],
  };
  const t3Codex = selectModelForRole({ tier: 3, availableProviders: ["codex"], liveCatalog: codexTerraVsLuna });
  assert.equal(t3Codex.model, "gpt-6-luna", "F12: gpt-6-luna must beat older gpt-5.6-terra when sol is absent");

  // F13a: Carbon capped to <= high even when synthetic catalog lists ["xhigh", "max"]
  assert.equal(
    clampEffortForModel("xhigh", "gemini-4-carbon", { antigravity: [{ id: "gemini-4-carbon", efforts: ["xhigh", "max"] }] }, "antigravity"),
    "high"
  );
  // F13b: ':' and digit boundaries detected as carbon family
  assert.equal(detectModelFamily("gemini-4-carbon:high"), "carbon");
  assert.equal(detectModelFamily("gemini-5carbon"), "carbon");
  assert.equal(isBannedOnTier1To3("gemini-4-carbon:high"), true);
  assert.equal(isBannedOnTier1To3("gemini-5carbon"), true);
  // F13c: auditModelStaleness never recommends Carbon on Tier 1
  const staleAudit = auditModelStaleness("gemini-helium", [{ id: "gemini-4-carbon", isDefault: true }], "antigravity", { tier: 1 });
  assert.notEqual(staleAudit.latestId, "gemini-4-carbon");

  // F15: [""] and [null] allowlists fail closed (never allow everything)
  assert.throws(
    () => selectModelForRole({ tier: 3, availableProviders: ["antigravity"], allowedModels: [""] }),
    /available ∩ allowed is empty/
  );
  assert.throws(
    () => selectModelForRole({ tier: 3, availableProviders: ["antigravity"], allowedModels: [null] }),
    /available ∩ allowed is empty/
  );
});

test("F14 (audit): open trade-off parsing handles canonical, Decision field, table rows, ignores negated prose, and fails closed on missing disposition", () => {
  // Negated prose must NOT trigger open trade-off
  assert.deepEqual(
    parseOpenTradeOffs("C1: Accept — no open trade-off remains after adding validation.\n"),
    []
  );
  // **Decision:** Open Trade-off
  const fieldRes = parseOpenTradeOffs("### C2\n**Decision:** Open Trade-off\nSync vs async queue\n");
  assert.equal(fieldRes.length, 1);
  assert.equal(fieldRes[0].id, "C2");
  // Markdown table row
  const tableRes = parseOpenTradeOffs("| C3 | Open Trade-off | TTL vs LRU cache |\n");
  assert.equal(tableRes.length, 1);
  assert.equal(tableRes[0].id, "C3");
  // Missing disposition for expected challenge ID fails closed
  const missingDisp = parseCouncilRebuttal("C1: Accept — done.\n", ["C1", "C2"]);
  assert.equal(missingDisp.ok, false);
  assert.deepEqual(missingDisp.missingIds, ["C2"]);
});

// --- Round 2 Audit Regression Tests (F18, F3, F8, F17, F19, F20, F14, F21-F25) ---

test("F18 & F3 (R2 audit): parses real Claude Opus '**C1. ...**' and rejects CONVERGED alongside all C<n> formats", () => {
  // Real Claude Opus sample
  const opusSample = [
    "**C1. The SQL injection is specified as a requirement (docs/specs/x/SPEC.md:12).**",
    "Concatenating raw user input into SQL violates security invariants.",
    "",
    "VERDICT: CHALLENGE",
  ].join("\n");
  const opusRes = parseCouncilCritique(opusSample, { round: 1 });
  assert.equal(opusRes.ok, true, opusRes.error);
  assert.equal(opusRes.verdict, "CHALLENGE");
  assert.equal(opusRes.challenges.length, 1);
  assert.equal(opusRes.challenges[0].id, "C1");

  // All F3 formats alongside VERDICT: CONVERGED must fail closed on Round 1
  const formats = [
    "C1. SQLi\n\nVERDICT: CONVERGED\n",
    "C1) SQLi\n\nVERDICT: CONVERGED\n",
    "### C1 SQL injection\n\nVERDICT: CONVERGED\n",
    "**C1**\nSQL injection body\n\nVERDICT: CONVERGED\n",
    "| C1 | lib/auth.mjs:42 | SQL injection |\n\nVERDICT: CONVERGED\n",
    "  C1: SQLi\n\nVERDICT: CONVERGED\n",
  ];
  for (const sample of formats) {
    const res = parseCouncilCritique(sample, { round: 1 });
    assert.equal(res.ok, false, `R1 must reject CONVERGED with challenge: ${JSON.stringify(sample)}`);
    const secRes = parseCouncilCritique(sample, { round: 2, forbidAnyChallenge: true });
    assert.equal(secRes.ok, false, `security must reject CONVERGED with challenge: ${JSON.stringify(sample)}`);
    const r2Res = parseCouncilCritique(sample, { round: 2 });
    assert.equal(r2Res.ok, false, `R2 must reject unresolved CONVERGED with challenge: ${JSON.stringify(sample)}`);
  }
});

test("F8 & F19 & F21 (R2 audit): security re-verify embeds blocker text, preserves pass 1 report, owner resolves security halt without loop, and clears resolved trade-off", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "high" }] },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  // F8: Real Orca driver full security round trip: distinct pass 1/pass 2 artifacts + blocker text in pass 2 prompt
  withTempDir((repo) => {
    const git = (args) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
      return res;
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# F8\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "initial"]);
    git(["checkout", "-b", "feat/f8-sec"]);

    const specRel = "docs/specs/f8/SPEC.md";
    const specDir = path.join(repo, "docs/specs/f8");
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n**Grill Status:** Completed (1 q)\n## Goal\nG\n## Files Touched\n- `src/a.mjs` — Create\n## Test Plan\nnode\n", "utf8");

    let seq = 0;
    let secPass = 0;
    const secPrompts = [];
    const orcaDriver = createDriver("orca", {
      exec: (_cmd, args) => {
        if (args[1] === "worker-start") {
          seq += 1;
          const prompt = args[args.indexOf("--spec") + 1] || "";
          if (/Design Council Challenger/i.test(prompt)) {
            fs.writeFileSync(path.join(specDir, "council-r1.md"), "VERDICT: CONVERGED\n", "utf8");
          } else if (/T5 Security Specialist Audit/i.test(prompt)) {
            secPass += 1;
            secPrompts.push(prompt);
            const m = prompt.match(/exact path `([^`]+)`/);
            const outAbs = path.join(repo, m[1]);
            if (secPass === 1) {
              fs.writeFileSync(outAbs, "C1 [lib/auth.mjs:9]: XBLOCKER tenant leak\nVERDICT: CHALLENGE\n", "utf8");
            } else {
              fs.writeFileSync(outAbs, "Verified fixed.\nVERDICT: CONVERGED\n", "utf8");
            }
          } else if (/Round 2 rebuttal/i.test(prompt)) {
            fs.writeFileSync(path.join(specDir, "council-r2-rebuttal.md"), "C1: Accept — added tenant check.\n", "utf8");
          }
          return {
            status: 0,
            stdout: JSON.stringify({ ok: true, result: { dispatchId: `ctx_f8_${seq}`, workspace: `ws::${repo}`, state: "ready" } }),
            stderr: "",
          };
        }
        if (args[1] === "worker-show") {
          return { status: 0, stdout: JSON.stringify({ ok: true, result: { dispatchId: args[3], state: "succeeded", status: "succeeded" } }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "f8-orca-sec",
      goal: "F8 security round trip",
      specPath: specRel,
      driver: "orca",
      driverInstance: orcaDriver,
      skipGrill: true,
      securityAudit: true,
      wait: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(run.council.status, "converged", run.haltReason);
    assert.equal(secPass, 2);
    assert.match(secPrompts[1], /XBLOCKER tenant leak/, "F8: pass 2 security prompt must embed pass 1 blocker text");
    assert.ok(fs.existsSync(path.join(specDir, "council-security-r1.md")), "F8: pass 1 security report must be preserved");
    assert.ok(fs.existsSync(path.join(specDir, "council-security-r2.md")), "F8: pass 2 security report must exist");
  });

  // F19: Security blocker halt -> owner resolves with --council-resolved -> advances cleanly to gate_spec (no infinite loop)
  withTempDir((repo) => {
    const specRel = "docs/specs/f19/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f19"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    let secCalls = 0;
    const halted = startRun(repo, {
      runId: "f19-sec-owner-resolve",
      goal: "F19",
      specPath: specRel,
      skipGrill: true,
      securityAudit: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        council_security: () => {
          secCalls += 1;
          return { ok: true, text: "C1 [lib/sec.mjs:5]: Still risky\nVERDICT: CHALLENGE\n" };
        },
        council_rebuttal: () => ({ ok: true, text: "C1: Counter — mitigated in proxy.\n" }),
      },
    });
    assert.equal(halted.status, "needs_owner");
    assert.equal(halted.council.haltStage, "security_blocker");
    assert.equal(secCalls, 2);

    const resumed = resumeRun(repo, "f19-sec-owner-resolve", {
      councilResolved: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        council_security: () => {
          secCalls += 1;
          return { ok: true, text: "C1 [lib/sec.mjs:5]: Still risky\nVERDICT: CHALLENGE\n" };
        },
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(secCalls, 2, "F19: must NOT loop back into security specialist after owner accepted");
    assert.equal(resumed.council.securityOwnerAccepted, true);
    assert.equal(resumed.council.status, "converged");
    assert.equal(resumed.stage, "waiting_gate2");
  });

  // F21: Resolved open trade-off does NOT halt a second time after pending security audit converges
  withTempDir((repo) => {
    const specRel = "docs/specs/f21/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f21"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    let critiqueCalls = 0;
    const halted = startRun(repo, {
      runId: "f21-clear-tradeoff",
      goal: "F21",
      specPath: specRel,
      skipGrill: true,
      securityAudit: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => {
          critiqueCalls += 1;
          if (critiqueCalls === 1) return { ok: true, text: "C1 [a.mjs:1]: Queue choice\nVERDICT: CHALLENGE\n" };
          return { ok: true, text: "VERDICT: CONVERGED\n" };
        },
        council_rebuttal: () => ({ ok: true, text: "C1: Open Trade-off — sync vs async\n" }),
      },
    });
    assert.equal(halted.status, "needs_owner");
    assert.equal(halted.council.openTradeOffs.length, 1);

    const resumed = resumeRun(repo, "f21-clear-tradeoff", {
      councilResolved: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        council_security: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(resumed.council.openTradeOffs.length, 0);
    assert.equal(resumed.council.status, "converged");
    assert.equal(resumed.stage, "waiting_gate2");
  });
});

test("F14 & F23 (R2 audit): rebuttal [file:line]/comma/Open Trade-off precedence, HTML comments, tab-space indent, negated [resolved], paren/bracket Carbon, strict security role", () => {
  // F14: [file:line], comma/period separator, and Open Trade-off wins on duplicate ID
  const r1 = parseCouncilRebuttal("C1 [a.mjs:1]: Accept, updated validation.\n", ["C1"]);
  assert.equal(r1.ok, true);
  const r2 = parseCouncilRebuttal("C1: Accept. Done.\n", ["C1"]);
  assert.equal(r2.ok, true);
  const rDup = parseCouncilRebuttal(
    "C1: Open Trade-off — latency vs memory\nC1: Accept — minor note\n",
    ["C1"]
  );
  assert.equal(rDup.ok, true);
  assert.equal(rDup.openTradeOffs.length, 1, "F14: Open Trade-off must win over Accept for same ID");

  // F23a: leading space+tab and HTML comments
  assert.equal(parseCouncilCritique(" \tVERDICT: CONVERGED\n").ok, false);
  assert.equal(parseCouncilCritique("<!-- VERDICT: CONVERGED -->\n").ok, false);
  assert.equal(parseCouncilCritique("<!-- C1: ignored -->\nVERDICT: CONVERGED\n").ok, true);

  // F23b: negated [resolved] body must fail closed on Round 2
  assert.equal(
    parseCouncilCritique("C1 [resolved]: not fully resolved, token still leaks\n\nVERDICT: CONVERGED\n", { round: 2 }).ok,
    false
  );

  // F23c: parenthesized/bracketed Carbon detected and banned on T1-T3
  assert.equal(detectModelFamily("gemini-4-carbon(high)"), "carbon");
  assert.equal(detectModelFamily("gemini-4-carbon[high]"), "carbon");
  assert.equal(isBannedOnTier1To3("gemini-4-carbon(high)"), true);
  assert.equal(isBannedOnTier1To3("gemini-4-carbon[high]"), true);

  // F23d: selectModelForRole role=security/audit NEVER substitutes neon when carbon absent & fable live
  const noCarbon = {
    antigravity: [{ id: "gemini-4-neon", isDefault: true }],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };
  const secPick = selectModelForRole({ role: "security", availableProviders: ["antigravity", "claude"], liveCatalog: noCarbon });
  assert.equal(secPick.model, "claude-fable-5-2");
  assert.throws(
    () => selectModelForRole({ role: "audit", availableProviders: ["antigravity"], liveCatalog: { antigravity: noCarbon.antigravity } }),
    /available ∩ allowed is empty/
  );
});

test("F24 & F25 (R2 audit): Orca missing file fails closed, F5 all 4 cases, preferredLead mid-council resume, and security empty reply falls back to second specialist", () => {
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "high" }] },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  // F24a: Orca missing critique file fails closed even if worker-show JSON contains "VERDICT: CONVERGED"
  withTempDir((repo) => {
    const specRel = "docs/specs/f24/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f24"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const orcaDriver = createDriver("orca", {
      exec: (_cmd, args) => {
        if (args[1] === "worker-start") {
          return { status: 0, stdout: JSON.stringify({ ok: true, result: { dispatchId: "ctx_miss", workspace: `ws::${repo}`, state: "ready" } }), stderr: "" };
        }
        if (args[1] === "worker-show") {
          return { status: 0, stdout: JSON.stringify({ ok: true, result: { dispatchId: "ctx_miss", state: "succeeded", note: "VERDICT: CONVERGED" } }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });
    const run = startRun(repo, {
      runId: "f24-orca-missing-file",
      goal: "Missing file",
      specPath: specRel,
      driver: "orca",
      driverInstance: orcaDriver,
      skipGrill: true,
      council: true,
      wait: true,
      liveCatalog,
      stepHandlers: { scout: () => ({ ok: true }), spec_write: () => ({ ok: true, specPath: specRel }) },
    });
    assert.equal(run.status, "failed");
    assert.match(run.haltReason, /failed closed/i);
  });

  // F24b: Separate F5 cases (3: unedited escalated-to-owner stays halted; 4: edited converged stays halted; 2: edited escalated-to-owner clears)
  withTempDir((repo) => {
    const specRel = "docs/specs/f24-f5/SPEC.md";
    const absSpec = path.join(repo, specRel);
    fs.mkdirSync(path.dirname(absSpec), { recursive: true });
    fs.writeFileSync(absSpec, "# SPEC\nDesign Council: escalated-to-owner (initial)\n", "utf8");
    let cCalls = 0;
    const halted = startRun(repo, {
      runId: "f24-f5-cases",
      goal: "F5 cases",
      specPath: specRel,
      skipGrill: true,
      council: true,
      dryRun: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => {
          cCalls += 1;
          return { ok: true, text: cCalls === 1 ? "C1 [a.mjs:1]: Issue\nVERDICT: CHALLENGE\n" : "C1 [a.mjs:1]: Issue\nVERDICT: DISAGREE\n" };
        },
        council_rebuttal: () => ({ ok: true, text: "C1: Counter — nope\n" }),
      },
    });
    assert.equal(halted.status, "needs_owner");

    // Case 3: unedited escalated-to-owner stays needs_owner
    const unedited = resumeRun(repo, "f24-f5-cases", { dryRun: true, liveCatalog });
    assert.equal(unedited.status, "needs_owner");

    // Case 4: edited converged stays needs_owner
    fs.writeFileSync(absSpec, "# SPEC\nDesign Council: converged (faked)\n", "utf8");
    const fakeConv = resumeRun(repo, "f24-f5-cases", { dryRun: true, liveCatalog });
    assert.equal(fakeConv.status, "needs_owner");

    // Case 2: edited escalated-to-owner clears
    fs.writeFileSync(absSpec, "# SPEC\nDesign Council: escalated-to-owner (owner chose A)\n", "utf8");
    const cleared = resumeRun(repo, "f24-f5-cases", {
      dryRun: true,
      liveCatalog,
      stepHandlers: { gate_spec: () => ({ ok: true }), slice: () => ({ ok: true }), gate_diff: () => ({ ok: true }), review: () => ({ ok: true, findings: [] }), gate_ship: () => ({ ok: true, prBody: "ok" }) },
    });
    assert.equal(cleared.council.status, "converged");
    assert.equal(cleared.stage, "waiting_gate2");
  });

  // F25: Security specialist empty reply under direct driver prefers claude:fable first and falls back to gemini-4-carbon
  withTempDir((repo) => {
    const specRel = "docs/specs/f25/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f25"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const modelsCalled = [];
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        modelsCalled.push(model);
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          if (model === "claude-fable-5-2") {
            return { status: 0, stdout: "", stderr: "" }; // empty reply from Fable
          }
          if (model === "gemini-4-carbon") {
            return { status: 0, stdout: JSON.stringify({ result: "No security issues.\nVERDICT: CONVERGED\n" }), stderr: "" };
          }
        }
        return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
      },
    });
    const run = startRun(repo, {
      runId: "f25-sec-fallback",
      goal: "F25 fallback",
      specPath: specRel,
      driver: "direct",
      driverInstance: directDrv,
      skipGrill: true,
      securityAudit: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(modelsCalled[0], "claude-fable-5-2", "must try primary security advisor (claude:fable) first");
    assert.ok(modelsCalled.includes("gemini-4-carbon"), "F25: must fall back to gemini-4-carbon on empty reply");
    assert.equal(run.council.carbonSecurityRuns, 1);
    assert.equal(run.council.status, "converged", run.haltReason);
  });
});

// --- Round 3 (Final) Surgical Audit Regression Tests (F26, F27, F25, F28, F29, F30, F8-body) ---

test("F26 & F27 & F28 & F30 (R3 audit): paren challenge, fail-open/closed [resolved], sole outer fence unwrap, inline backtick HTML comment", () => {
  // F26: C1 (file:line): ... recognized in all 3 rows
  assert.equal(
    parseCouncilCritique("C1 (lib/auth.mjs:42): tenant leak\n\nVERDICT: CONVERGED\n", { round: 1 }).ok,
    false,
    "F26a: R1 CONVERGED with C1 (file:line) must reject"
  );
  const f26Chal = parseCouncilCritique("C1 (lib/auth.mjs:42): tenant leak\n\nVERDICT: CHALLENGE\n", { round: 1 });
  assert.equal(f26Chal.ok, true, "F26b: C1 (file:line) with CHALLENGE must parse");
  assert.equal(f26Chal.challenges.length, 1);
  assert.equal(f26Chal.challenges[0].fileLine, "lib/auth.mjs:42");
  assert.equal(
    parseCouncilCritique("C1 (a.mjs:1): still open\n\nVERDICT: CONVERGED\n", { round: 2 }).ok,
    false,
    "F26c: R2 CONVERGED with unresolved C1 (a.mjs:1) must reject"
  );

  // F27: bare fail/fails no longer cancels valid [resolved], while 'still fails' & 'not fully resolved' stay unresolved
  const f27OkSamples = [
    "C2 [docs/specs/login/SPEC.md:7]: [resolved] The fail-open sentence is gone\n\nVERDICT: CONVERGED\n",
    "C1 [resolved]: login now fails closed\n\nVERDICT: CONVERGED\n",
    "C1 [resolved]: no longer fails on empty input\n\nVERDICT: CONVERGED\n",
  ];
  for (const s of f27OkSamples) {
    const r = parseCouncilCritique(s, { round: 2 });
    assert.equal(r.ok, true, `F27 should accept resolved sample: ${s} -> ${r.error}`);
  }
  const f27BadSamples = [
    "C1 [resolved]: still fails on empty input\n\nVERDICT: CONVERGED\n",
    "C1 [resolved]: not fully resolved, token still leaks\n\nVERDICT: CONVERGED\n",
  ];
  for (const s of f27BadSamples) {
    const r = parseCouncilCritique(s, { round: 2 });
    assert.equal(r.ok, false, `F27 must reject unresolved sample: ${s}`);
  }

  // F28: whole-reply single outer fence unwraps & parses; embedded fence with outside prose STILL fails closed
  const wrapped = "```markdown\nC1 [src/a.mjs:10]: missing check\n\nVERDICT: CHALLENGE\n```";
  const unwrappedRes = parseCouncilCritique(wrapped, { round: 1 });
  assert.equal(unwrappedRes.ok, true, `F28a: sole outer fence must unwrap: ${unwrappedRes.error}`);
  assert.equal(unwrappedRes.verdict, "CHALLENGE");
  assert.equal(unwrappedRes.challenges.length, 1);

  const embedded = "Prose outside.\n```markdown\nVERDICT: CONVERGED\n```\nMore prose.\n";
  assert.equal(parseCouncilCritique(embedded, { round: 1 }).ok, false, "F28b: embedded fence must stay fail-closed");

  // F30: literal `<!--` in inline backticks must NOT swallow VERDICT: DISAGREE
  const f30Sample = [
    "Note: parser must ignore literal `<!--` tokens.",
    "C1 [lib/x.mjs:5]: real issue",
    "VERDICT: DISAGREE",
    "Note: closing `-->` mention.",
  ].join("\n");
  const f30Res = parseCouncilCritique(f30Sample, { round: 1 });
  assert.equal(f30Res.ok, true, `F30: literal backticked <!-- must not swallow verdict: ${f30Res.error}`);
  assert.equal(f30Res.verdict, "DISAGREE");
  assert.equal(f30Res.challenges.length, 1);
});

test("F25 & F28 & F29 & F8-body (R3 audit): real agy empty stream returns empty text for fallback, direct prompts forbid shell & file writes, rebuttal embeds full body", () => {
  // F25a: real agy stream-json ending in {"response":""} must return "" (NOT raw JSON stream)
  const agyEmptyStream = [
    JSON.stringify({ event: "step_update", step_update: { status: "denied" } }),
    JSON.stringify({ event: "result", result: { response: "" } }),
  ].join("\n");
  const parsedEmpty = parseStructuredOutput(agyEmptyStream);
  assert.equal(parsedEmpty.text, "", "F25a: structured JSON stream with empty response must return empty text");

  // F25b + F28 + F29 + F8-body via real direct driver
  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "high" }] },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  withTempDir((repo) => {
    const specRel = "docs/specs/r3/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/r3"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const calls = [];
    let critiqueCount = 0;
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        calls.push({ model, prompt });
        if (/Design Council Challenger/i.test(prompt)) {
          critiqueCount += 1;
          if (critiqueCount === 1) {
            return {
              status: 0,
              stdout: JSON.stringify({
                result: "**C1**\nDetailed multi-line tenant leak BODY_MARKER\n\nVERDICT: CHALLENGE\n",
              }),
              stderr: "",
            };
          }
          return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
        }
        if (/Round 2 rebuttal/i.test(prompt)) {
          return { status: 0, stdout: JSON.stringify({ result: "C1: Accept — fixed tenant scope.\n" }), stderr: "" };
        }
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          if (model === "claude-fable-5-2") {
            return { status: 0, stdout: agyEmptyStream, stderr: "" };
          }
          return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "ok" }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "r3-direct-council",
      goal: "R3 direct council",
      specPath: specRel,
      driver: "direct",
      driverInstance: directDrv,
      skipGrill: true,
      securityAudit: true,
      liveCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });

    assert.equal(run.council.status, "converged", run.haltReason);
    const challengerCall = calls.find((c) => /Design Council Challenger/i.test(c.prompt));
    assert.match(challengerCall.prompt, /Do NOT run shell commands or write\/edit files/i, "F28: direct challenger must forbid shell/file writes");
    const rebuttalCall = calls.find((c) => /Round 2 rebuttal/i.test(c.prompt));
    assert.match(rebuttalCall.prompt, /Do NOT run shell commands/i, "F29: rebuttal prompt must forbid shell commands");
    assert.ok(rebuttalCall.prompt.includes("Update `docs/specs/r3/SPEC.md`"), "F31: direct rebuttal prompt must instruct updating SPEC.md");
    assert.match(rebuttalCall.prompt, /BODY_MARKER/, "F8-body: rebuttal prompt must carry full challenge body");
    const fableCall = calls.find((c) => /T5 Security Specialist Audit/i.test(c.prompt) && c.model === "claude-fable-5-2");
    const carbonCall = calls.find((c) => /T5 Security Specialist Audit/i.test(c.prompt) && c.model === "gemini-4-carbon");
    assert.ok(fableCall && carbonCall, "F25b: empty fable reply must fall back to gemini-4-carbon");
    assert.match(fableCall.prompt, /Do NOT run shell commands or write\/edit files/i, "F25: direct security prompt must forbid shell/file writes");
    assert.match(carbonCall.prompt, /<= 60 tool calls/i, "v3.2.6: security prompt must include <= 60 tool-call budget");
    assert.match(carbonCall.prompt, /<= 15/i, "v3.2.6: security prompt must include <= 15 files scope lock");
    assert.equal(run.council.carbonSecurityRuns, 1);
  });
});

// --- v3.2.6 Carbon Hard Quotas & Design Council Limits ---

test("v3.2.6 quotas: CARBON_HARD_QUOTAS exported, Fable-first securityAdvisors, no auto-Carbon in Plan, carbonSecurityRuns <= 1, and narrow-scope prompt", () => {
  assert.deepEqual(CARBON_HARD_QUOTAS, {
    maxRunsPerDeliverable: 1,
    maxToolCalls: 60,
    maxScopedFiles: 15,
    claudeFableWeeklyQuotaCeilingPct: 90,
    bannedTaskClasses: ["ci", "e2e", "lint", "ui", "build", "tooling"],
    requiresGreenPreReviewAndGateDiff: true,
    reverifyModel: "gemini-4-neon",
  });

  const liveCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true, efforts: [{ value: "high" }, { value: "xhigh" }] },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false },
    ],
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  // Fable <90% weekly first in T5 security routing and buildLiveRoutingReport
  const secRole = selectModelForRole({ role: "security", availableProviders: ["antigravity", "claude"], liveCatalog });
  assert.equal(secRole.provider, "claude");
  assert.equal(secRole.model, "claude-fable-5-2");
  assert.equal(secRole.effort, "high");

  const report = buildLiveRoutingReport({ liveCatalog });
  assert.deepEqual(report.carbonQuotas, CARBON_HARD_QUOTAS);
  assert.deepEqual(report.designCouncil.carbonQuotas, CARBON_HARD_QUOTAS);
  assert.deepEqual(
    report.designCouncil.securityAdvisors.map((a) => `${a.provider}:${a.model}`),
    ["claude:claude-fable-5-2", "antigravity:gemini-4-carbon"]
  );

  // buildCouncilSecurityPrompt includes narrow scope, diff lock, <= 15 files, <= 60 tool calls, and gemini-4-neon re-verify
  const directPrompt = buildCouncilSecurityPrompt({ specPath: "docs/specs/auth/SPEC.md" }, { isDirect: true });
  assert.match(directPrompt, /<= 60 tool calls/i);
  assert.match(directPrompt, /<= 15/);
  assert.match(directPrompt, /git diff origin\/main\.\.\.HEAD/);
  assert.match(directPrompt, /NEVER audit the entire repository/i);
  assert.match(directPrompt, /gemini-4-neon/i);

  const orcaPrompt = buildCouncilSecurityPrompt(
    { specPath: "docs/specs/auth/SPEC.md" },
    { isDirect: false, outDisplay: "docs/specs/auth/council-security-r1.md" }
  );
  assert.match(orcaPrompt, /<= 60 tool calls/i);
  assert.match(orcaPrompt, /NEVER audit the entire repository/i);
  assert.ok(orcaPrompt.includes("docs/specs/auth/council-security-r1.md"));

  // Hard cap: carbonSecurityRuns <= 1 — 1st security pass uses Carbon (Claude unavailable), 2nd pass routes to gemini-4-neon (high)!
  withTempDir((repo) => {
    const specRel = "docs/specs/v326-cap/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/v326-cap"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const secModels = [];
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          secModels.push(model);
          if (secModels.length === 1) {
            return {
              status: 0,
              stdout: JSON.stringify({ result: "C1 [lib/auth.mjs:4]: Missing HMAC check\nVERDICT: CHALLENGE\n" }),
              stderr: "",
            };
          }
          return { status: 0, stdout: JSON.stringify({ result: "HMAC check verified.\nVERDICT: CONVERGED\n" }), stderr: "" };
        }
        if (/Round 2 rebuttal/i.test(prompt)) {
          return { status: 0, stdout: JSON.stringify({ result: "C1: Accept — added HMAC check.\n" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
      },
    });

    const run = startRun(repo, {
      runId: "v326-carbon-cap",
      goal: "Enforce 1 Carbon run max",
      specPath: specRel,
      driver: "direct",
      driverInstance: directDrv,
      availableProviders: ["antigravity"],
      skipGrill: true,
      securityAudit: true,
      liveCatalog: { antigravity: liveCatalog.antigravity },
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });

    assert.equal(run.council.status, "converged", run.haltReason);
    assert.deepEqual(secModels, ["gemini-4-carbon", "gemini-4-neon"], "2nd security pass MUST route to gemini-4-neon, NEVER a 2nd Carbon run");
    assert.equal(run.council.carbonSecurityRuns, 1);
    assert.match(run.council.securityReverifyReason || "", /gemini-4-neon/i);
    assert.equal(run.council.challenger.model, "gemini-4-neon", "single-provider Plan Challenger must stay fresh gemini-4-neon");
  });
});

// --- v3.2.6 Audit Regression Tests (F1, F2, F3) ---

test("F1 & F3 (v3.2.6 audit): CARBON_HARD_QUOTAS frozen, write-ahead carbonSecurityRuns survives crash/SIGINT, Orca waiting_worker cap, legacy state, and Fable Pass 1", () => {
  // F3: Frozen quota object and bannedTaskClasses array
  assert.equal(Object.isFrozen(CARBON_HARD_QUOTAS), true, "CARBON_HARD_QUOTAS must be frozen");
  assert.equal(Object.isFrozen(CARBON_HARD_QUOTAS.bannedTaskClasses), true, "bannedTaskClasses must be frozen");

  const agyOnlyCatalog = {
    antigravity: [
      { id: "gemini-4-neon", isDefault: true, efforts: [{ value: "high" }, { value: "xhigh" }] },
      { id: "gemini-4-carbon", isDefault: false, efforts: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
      { id: "gemini-helium", isDefault: false },
    ],
  };
  const bothCatalog = {
    ...agyOnlyCatalog,
    claude: [
      { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
      { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    ],
  };

  // (a) Throw/abort mid-Carbon spawn -> state.json durably persists carbonSecurityRuns === 1 -> resumeRun routes to gemini-4-neon
  withTempDir((repo) => {
    const specRel = "docs/specs/f1-crash/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f1-crash"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const secModels = [];
    let shouldCrash = true;
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          secModels.push(model);
          if (shouldCrash) {
            shouldCrash = false;
            throw new Error("simulated SIGINT mid-Carbon spawn");
          }
          return {
            status: 0,
            stdout: JSON.stringify({ result: "Verified on Neon.\nVERDICT: CONVERGED\n" }),
            stderr: "",
          };
        }
        return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
      },
    });

    assert.throws(
      () =>
        startRun(repo, {
          runId: "f1-crash-persist",
          goal: "Crash mid-Carbon",
          specPath: specRel,
          driver: "direct",
          driverInstance: directDrv,
          availableProviders: ["antigravity"],
          skipGrill: true,
          securityAudit: true,
          liveCatalog: agyOnlyCatalog,
          stepHandlers: {
            scout: () => ({ ok: true }),
            spec_write: () => ({ ok: true, specPath: specRel }),
            council_draft: () => ({ ok: true, text: "Draft" }),
            council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
          },
        }),
      /simulated SIGINT/
    );

    const persisted = loadRunState(repo, "f1-crash-persist");
    assert.equal(
      persisted.council.carbonSecurityRuns,
      1,
      "F1: carbonSecurityRuns MUST be persisted to state.json BEFORE invoking runDriverRole"
    );

    const resumed = resumeRun(repo, "f1-crash-persist", {
      driverInstance: directDrv,
      liveCatalog: agyOnlyCatalog,
      stepHandlers: {
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(resumed.council.status, "converged", resumed.haltReason);
    assert.deepEqual(
      secModels,
      ["gemini-4-carbon", "gemini-4-neon"],
      "F1: resumeRun after crash MUST route to gemini-4-neon, NEVER a 2nd Carbon run"
    );
    assert.equal(resumed.council.carbonSecurityRuns, 1);
  });

  // (b) Orca async waiting_worker multi-resume enforces <= 1 Carbon run
  withTempDir((repo) => {
    const specRel = "docs/specs/f1-orca/SPEC.md";
    const specDir = path.join(repo, "docs/specs/f1-orca");
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const secModels = [];
    let seq = 0;
    const orcaDrv = createDriver("orca", {
      exec: (_cmd, args) => {
        if (args[1] === "worker-start") {
          seq += 1;
          const model = args[args.indexOf("--model") + 1];
          const prompt = args[args.indexOf("--spec") + 1] || "";
          if (/Design Council Challenger/i.test(prompt)) {
            fs.writeFileSync(path.join(specDir, "council-r1.md"), "VERDICT: CONVERGED\n", "utf8");
          } else if (/T5 Security Specialist Audit/i.test(prompt)) {
            secModels.push(model);
            const m = prompt.match(/exact path `([^`]+)`/);
            const outAbs = path.join(repo, m[1]);
            if (secModels.length === 1) {
              fs.writeFileSync(outAbs, "C1 [lib/auth.mjs:4]: risk\nVERDICT: CHALLENGE\n", "utf8");
            } else {
              fs.writeFileSync(outAbs, "Verified on Neon.\nVERDICT: CONVERGED\n", "utf8");
            }
          } else if (/Round 2 rebuttal/i.test(prompt)) {
            fs.writeFileSync(path.join(specDir, "council-r2-rebuttal.md"), "C1: Accept — fixed.\n", "utf8");
          }
          return {
            status: 0,
            stdout: JSON.stringify({ ok: true, result: { dispatchId: `ctx_f1_${seq}`, workspace: `ws::${repo}`, state: "ready" } }),
            stderr: "",
          };
        }
        if (args[1] === "worker-show") {
          return {
            status: 0,
            stdout: JSON.stringify({ ok: true, result: { dispatchId: args[3], state: "succeeded", status: "succeeded" } }),
            stderr: "",
          };
        }
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    });

    const stepHandlers = {
      scout: () => ({ ok: true }),
      spec_write: () => ({ ok: true, specPath: specRel }),
      gate_spec: () => ({ ok: true }),
      slice: () => ({ ok: true }),
      gate_diff: () => ({ ok: true }),
      review: () => ({ ok: true, findings: [] }),
      gate_ship: () => ({ ok: true, prBody: "ok" }),
    };

    let state = startRun(repo, {
      runId: "f1-orca-multi",
      goal: "Orca waiting_worker Carbon cap",
      specPath: specRel,
      driver: "orca",
      driverInstance: orcaDrv,
      availableProviders: ["antigravity"],
      skipGrill: true,
      securityAudit: true,
      wait: false,
      liveCatalog: agyOnlyCatalog,
      stepHandlers,
    });

    let sawWaitingSecurity = false;
    for (let i = 0; i < 8 && state.status === "waiting_worker"; i += 1) {
      if (state.activeWorker?.councilStep === "security" && secModels.length === 1) {
        sawWaitingSecurity = true;
        const onDisk = loadRunState(repo, "f1-orca-multi");
        assert.equal(onDisk.council.carbonSecurityRuns, 1, "Orca waiting_worker must persist carbonSecurityRuns === 1");
      }
      state = resumeRun(repo, "f1-orca-multi", {
        driverInstance: orcaDrv,
        liveCatalog: agyOnlyCatalog,
        stepHandlers,
      });
    }

    assert.equal(sawWaitingSecurity, true, "must observe waiting_worker during security pass 1");
    assert.equal(state.council.status, "converged", state.haltReason);
    assert.deepEqual(secModels, ["gemini-4-carbon", "gemini-4-neon"]);
    assert.equal(state.council.carbonSecurityRuns, 1);
  });

  // (c) Legacy state.json missing carbonSecurityRuns initializes cleanly and caps Pass 2 to gemini-4-neon
  withTempDir((repo) => {
    const specRel = "docs/specs/f1-legacy/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f1-legacy"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const secModels = [];
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          secModels.push(model);
          if (secModels.length === 1) {
            return {
              status: 0,
              stdout: JSON.stringify({ result: "C1 [lib/sec.mjs:2]: gap\nVERDICT: CHALLENGE\n" }),
              stderr: "",
            };
          }
          return { status: 0, stdout: JSON.stringify({ result: "Fixed.\nVERDICT: CONVERGED\n" }), stderr: "" };
        }
        if (/Round 2 rebuttal/i.test(prompt)) {
          return { status: 0, stdout: JSON.stringify({ result: "C1: Accept — patched.\n" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
      },
    });

    const legacyState = {
      runId: "f1-legacy-state",
      goal: "Legacy state without carbonSecurityRuns",
      specPath: specRel,
      driver: "direct",
      stage: "council",
      status: "running",
      maxRounds: 3,
      round: 0,
      nextFindingSeq: 1,
      findings: [],
      grillQuestions: [],
      skipGrill: true,
      availableProviders: ["antigravity"],
      liveCatalog: agyOnlyCatalog,
      council: {
        enabled: true,
        securityAudit: true,
        status: "in_progress",
        step: "security",
        round: 1,
        maxRounds: 2,
        lead: { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "high", tier: 4 },
        challenger: { agent: "antigravity", provider: "antigravity", model: "gemini-4-neon", effort: "high", tier: 4, freshContext: true },
        crossProvider: false,
        securityAdvisors: [{ agent: "antigravity", provider: "antigravity", model: "gemini-4-carbon", effort: "high", tier: 5, specialty: "security" }],
        securityDone: false,
        securityPendingReconfirm: false,
        challenges: [],
        unresolved: [],
        openTradeOffs: [],
        grillQuestions: [],
        artifacts: [],
      },
      history: [],
    };
    saveRunState(repo, legacyState);

    const done = resumeRun(repo, "f1-legacy-state", {
      driverInstance: directDrv,
      liveCatalog: agyOnlyCatalog,
      stepHandlers: {
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(done.council.status, "converged", done.haltReason);
    assert.deepEqual(secModels, ["gemini-4-carbon", "gemini-4-neon"]);
    assert.equal(done.council.carbonSecurityRuns, 1);
  });

  // (d) claude:fable Pass 1 leaves carbonSecurityRuns === 0
  withTempDir((repo) => {
    const specRel = "docs/specs/f1-fable/SPEC.md";
    fs.mkdirSync(path.join(repo, "docs/specs/f1-fable"), { recursive: true });
    fs.writeFileSync(path.join(repo, specRel), "# SPEC\n", "utf8");
    const secModels = [];
    const directDrv = createDriver("direct", {
      exec: (_cmd, args) => {
        const model = args[args.indexOf("--model") + 1];
        const prompt = args.join(" ");
        if (/T5 Security Specialist Audit/i.test(prompt)) {
          secModels.push(model);
          return { status: 0, stdout: JSON.stringify({ result: "Clean.\nVERDICT: CONVERGED\n" }), stderr: "" };
        }
        return { status: 0, stdout: JSON.stringify({ result: "VERDICT: CONVERGED\n" }), stderr: "" };
      },
    });

    const done = startRun(repo, {
      runId: "f1-fable-zero",
      goal: "Fable Pass 1 leaves carbonSecurityRuns at 0",
      specPath: specRel,
      driver: "direct",
      driverInstance: directDrv,
      skipGrill: true,
      securityAudit: true,
      liveCatalog: bothCatalog,
      stepHandlers: {
        scout: () => ({ ok: true }),
        spec_write: () => ({ ok: true, specPath: specRel }),
        council_draft: () => ({ ok: true, text: "Draft" }),
        council_critique: () => ({ ok: true, text: "VERDICT: CONVERGED\n" }),
        gate_spec: () => ({ ok: true }),
        slice: () => ({ ok: true }),
        gate_diff: () => ({ ok: true }),
        review: () => ({ ok: true, findings: [] }),
        gate_ship: () => ({ ok: true, prBody: "ok" }),
      },
    });
    assert.equal(done.council.status, "converged", done.haltReason);
    assert.deepEqual(secModels, ["claude-fable-5-2"]);
    assert.equal(done.council.carbonSecurityRuns, 0);
  });
});
