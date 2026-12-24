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

test("F5: orca driver pauses in waiting_worker, reuses single worktreeId, releases on completion, and fails closed on missing itemId", () => {
  withTempDir((repo) => {
    const orcaCalls = [];
    let showState = "ready";
    const fakeOrcaExec = (_cmd, args) => {
      orcaCalls.push(args);
      if (args[0] === "orchestration" && args[1] === "worker-start") {
        return {
          status: 0,
          stdout: JSON.stringify({
            dispatchId: "ctx_abc123",
            worktree: "wt_run_1",
            worktreePath: repo,
            state: "ready",
          }),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "worker-show") {
        return {
          status: 0,
          stdout: JSON.stringify({ dispatchId: "ctx_abc123", state: showState }),
          stderr: "",
        };
      }
      if (args[0] === "orchestration" && args[1] === "worker-release") {
        return {
          status: 0,
          stdout: JSON.stringify({ status: "released" }),
          stderr: "",
        };
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "set") {
        return { status: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      return { status: 0, stdout: "{}", stderr: "" };
    };

    const driver = createDriver("orca", { exec: fakeOrcaExec });

    // Missing itemId fails closed on surfaceGate (no bogus <runId>-gate2 invented)
    const missingItem = driver.surfaceGate({ gateType: "gate2", ask: "Approve?" });
    assert.equal(missingItem.ok, false);

    // startRun pauses in waiting_worker after worker-start returns ready
    const started = startRun(repo, {
      runId: "orca-async-1",
      goal: "Async orca test",
      driver: "orca",
      itemId: "42",
      driverInstance: driver,
    });
    assert.equal(started.status, "waiting_worker");
    assert.equal(started.activeWorker.dispatchId, "ctx_abc123");
    assert.equal(started.worktreeId, "wt_run_1");

    // Resume while still ready stays waiting_worker
    const stillWaiting = resumeRun(repo, "orca-async-1", { driverInstance: driver });
    assert.equal(stillWaiting.status, "waiting_worker");

    // Once worker completes, it releases ctx_abc123 and reuses --worktree wt_run_1 (no --repo)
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
    assert.equal(secondStart[wtIdx + 1], "wt_run_1");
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
