import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadGateConfig, resolveActiveSpecPath } from "../lib/config.mjs";
import { validateSpec } from "../lib/spec-parser.mjs";
import { parseReviewFile } from "../lib/review-parser.mjs";
import {
  archiveDecisions,
  commitVerifiedChanges,
  installGitHooks,
  runGateDiff,
  runGateShip,
  runGateSpec,
} from "../lib/gate.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "bin", "cli.mjs");

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-gate-test-"));
  try {
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(dir, "README.md"), "# Test Repo\n", "utf8");
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n", "utf8");
    git(dir, ["add", "README.md", "keep.txt"]);
    git(dir, ["commit", "-m", "initial"]);
    git(dir, ["checkout", "-b", "feat/demo"]);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeSpec(repoDir, relPath, content) {
  const abs = path.join(repoDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
  return relPath;
}

const VALID_SPEC = `# SPEC — Demo

**Grill Status:** Completed (3 questions answered)

## Goal
Implement demo helper cleanly.

## Files Touched
- \`src/demo.mjs\` — Create
- \`README.md\` — Modify

## Test Plan
Run \`node -e "process.exit(0)"\`.
`;

test("config precedence: CLI > .neonskill/gates.json > AGENTS.md > stack auto-detect", () => {
  makeTempRepo((repo) => {
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "node --test", lint: "eslint ." } }),
      "utf8"
    );
    const fromStack = loadGateConfig(repo);
    assert.equal(fromStack.testCmd, "npm test");
    assert.equal(fromStack.lintCmd, "npm run lint");
    assert.equal(fromStack.sources.testCmd, "stack");

    fs.writeFileSync(
      path.join(repo, "AGENTS.md"),
      "# Agents\n\n## Commands\n- Test: `npm run test:agents`\n- Format: `npm run fmt`\n",
      "utf8"
    );
    const fromAgents = loadGateConfig(repo);
    assert.equal(fromAgents.testCmd, "npm run test:agents");
    assert.equal(fromAgents.formatCmd, "npm run fmt");
    assert.equal(fromAgents.sources.testCmd, "agents");

    fs.mkdirSync(path.join(repo, ".neonskill"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, ".neonskill", "gates.json"),
      JSON.stringify({
        baseBranch: "main",
        testCmd: "node -e \"console.log('cfg-test')\"",
        lintCmd: "node -e \"console.log('cfg-lint')\"",
        allowlistExtra: ["docs/extra.md"],
      }),
      "utf8"
    );
    const fromCfg = loadGateConfig(repo);
    assert.equal(fromCfg.testCmd, 'node -e "console.log(\'cfg-test\')"');
    assert.equal(fromCfg.sources.testCmd, "config");
    assert.deepEqual(fromCfg.allowlistExtra, ["docs/extra.md"]);

    const fromCli = loadGateConfig(repo, { testCmd: "node -e \"console.log('cli-test')\"" });
    assert.equal(fromCli.testCmd, 'node -e "console.log(\'cli-test\')"');
    assert.equal(fromCli.sources.testCmd, "cli");

    // Stack auto-detection for Cargo.toml / go.mod / pyproject.toml
    fs.rmSync(path.join(repo, "package.json"));
    fs.rmSync(path.join(repo, "AGENTS.md"));
    fs.rmSync(path.join(repo, ".neonskill", "gates.json"));
    fs.writeFileSync(path.join(repo, "Cargo.toml"), '[package]\nname = "x"\n', "utf8");
    assert.equal(loadGateConfig(repo).testCmd, "cargo test");
    fs.rmSync(path.join(repo, "Cargo.toml"));
    fs.writeFileSync(path.join(repo, "go.mod"), "module example.com/x\n", "utf8");
    assert.equal(loadGateConfig(repo).testCmd, "go test ./...");
    fs.rmSync(path.join(repo, "go.mod"));
    fs.writeFileSync(path.join(repo, "pyproject.toml"), "[project]\nname='x'\n", "utf8");
    assert.equal(loadGateConfig(repo).testCmd, "pytest");
  });
});

test("spec-parser enforces budgets, Grill Status, required headings, and canonical Files Touched", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const okRes = validateSpec(repo, specRel);
    assert.equal(okRes.ok, true, okRes.errors.join("\n"));
    assert.deepEqual(okRes.allowedPaths, ["src/demo.mjs", "README.md"]);
    assert.deepEqual(okRes.deletePaths, []);
    assert.equal(resolveActiveSpecPath(repo), path.join(repo, specRel));

    // Malformed Files Touched & invalid Grill Status
    const badSpec = writeSpec(
      repo,
      "docs/specs/bad/SPEC.md",
      `# Bad\n\nGrill Status: Skipped (felt lazy)\n\n## Goal\nTest\n\n## Files Touched\n- Modify: src/a.js\n\n## Test Plan\nRun npm test\n`
    );
    const badRes = validateSpec(repo, badSpec);
    assert.equal(badRes.ok, false);
    assert.ok(badRes.errors.some((e) => /Grill Status/i.test(e)));
    assert.ok(badRes.errors.some((e) => /Malformed Files Touched/i.test(e)));

    // Hard cap: SPEC > 40 KB
    const hugeSpec = writeSpec(
      repo,
      "docs/specs/huge/SPEC.md",
      VALID_SPEC + "\n" + "x".repeat(41 * 1024)
    );
    const hugeRes = validateSpec(repo, hugeSpec);
    assert.equal(hugeRes.ok, false);
    assert.ok(hugeRes.errors.some((e) => /40 KB hard cap/i.test(e)));

    // Warn band: SPEC > 25 KB and <= 40 KB
    const medSpec = writeSpec(
      repo,
      "docs/specs/med/SPEC.md",
      VALID_SPEC + "\n" + "y".repeat(26 * 1024)
    );
    const medRes = validateSpec(repo, medSpec);
    assert.equal(medRes.ok, true);
    assert.ok(medRes.warnings.some((w) => /25 KB/i.test(w)));

    // DECISIONS.md warn (>15KB) & hard fail (>20KB)
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), "d".repeat(21 * 1024), "utf8");
    assert.equal(validateSpec(repo, specRel).ok, false);
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), "d".repeat(16 * 1024), "utf8");
    const decWarn = validateSpec(repo, specRel);
    assert.equal(decWarn.ok, true);
    assert.ok(decWarn.warnings.some((w) => /DECISIONS\.md/i.test(w)));
    fs.rmSync(path.join(repo, "DECISIONS.md"));

    // docs/LESSONS.md hard fail (>25 active bullets or >4KB)
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    const manyBullets = Array.from({ length: 26 }, (_, i) => `- 2026-12-24: lesson ${i}`).join("\n");
    fs.writeFileSync(path.join(repo, "docs", "LESSONS.md"), manyBullets, "utf8");
    const lesFail = validateSpec(repo, specRel);
    assert.equal(lesFail.ok, false);
    assert.ok(lesFail.errors.some((e) => /25 active bullet lines/i.test(e)));
  });
});

test("review-parser parses F1..Fn triage tags, legacy Severity 1-2 findings, and LESSON lines", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-rev-"));
  try {
    const revPath = path.join(tmpDir, "REVIEW.md");
    fs.writeFileSync(
      revPath,
      `# Review

### F1 — Race on retry [Fix now]
- file:line: lib/runner.mjs:42
- severity: 1

### F2 — Minor copy tweak [Follow-up]
- file:line: docs/GUIDE.md:10
- severity: 3

### F3 — False positive [Not a problem]
- file:line: lib/gate.mjs:15

### F4 — Already patched [Fixed]
- file:line: lib/config.mjs:8

### Finding 5 — Legacy check missing
- file:line: bin/cli.mjs:99
- severity: 2

LESSON: Always verify receipt HEAD SHA before generating PR bodies.
`,
      "utf8"
    );
    const parsed = parseReviewFile(revPath);
    assert.equal(parsed.exists, true);
    assert.deepEqual(
      parsed.openFixNow.map((f) => f.id),
      ["F1", "legacy-5"]
    );
    assert.deepEqual(
      parsed.followUps.map((f) => f.id),
      ["F2"]
    );
    assert.deepEqual(
      parsed.closedNotAProblem.map((f) => f.id),
      ["F3"]
    );
    assert.deepEqual(
      parsed.fixed.map((f) => f.id),
      ["F4"]
    );
    assert.equal(parsed.legacySev12Count, 1);
    assert.deepEqual(parsed.lessons, [
      "Always verify receipt HEAD SHA before generating PR bodies.",
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("gate diff enforces allowlist, Delete tag, secret redaction (never logs raw value), foreground tests, and receipt", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const ok = true;\n", "utf8");
    // Untracked workflow state files must be ignored.
    fs.writeFileSync(path.join(repo, "REVIEW.md"), "# empty\n", "utf8");
    fs.writeFileSync(path.join(repo, "HANDOFF.md"), "# handoff\n", "utf8");

    const okDiff = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: { testCmd: 'node -e "console.log(\'PASS_LINE\')"' },
    });
    assert.equal(okDiff.ok, true, okDiff.errors.join("\n"));
    assert.equal(okDiff.receiptPath, ".neonskill/last-gate-diff.json");
    const receipt = JSON.parse(
      fs.readFileSync(path.join(repo, ".neonskill", "last-gate-diff.json"), "utf8")
    );
    assert.equal(receipt.ok, true);
    assert.equal(receipt.testExitCode, 0);
    assert.match(receipt.testTail, /PASS_LINE/);

    // Unlisted file fails
    fs.writeFileSync(path.join(repo, "stray.txt"), "nope\n", "utf8");
    const strayDiff = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(strayDiff.ok, false);
    assert.deepEqual(strayDiff.unlistedPaths, ["stray.txt"]);
    fs.rmSync(path.join(repo, "stray.txt"));

    // Untracked deletion of tracked file without Delete tag fails
    fs.rmSync(path.join(repo, "keep.txt"));
    const delDiff = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(delDiff.ok, false);
    assert.deepEqual(delDiff.untaggedDeletes, ["keep.txt"]);
    git(repo, ["checkout", "--", "keep.txt"]);

    // Secret scan reports type + file:line ONLY and NEVER includes raw secret value
    const fakeAws = "AKIA" + "IOSFODNN7EXAMPLE";
    const fakeGh = "ghp_" + "A".repeat(36);
    fs.writeFileSync(
      path.join(repo, "src", "demo.mjs"),
      `export const a = "${fakeAws}";\nexport const b = "${fakeGh}";\n`,
      "utf8"
    );
    const secDiff = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(secDiff.ok, false);
    assert.equal(secDiff.secretFindings.length, 2);
    const combinedErr = secDiff.errors.join("\n");
    assert.match(combinedErr, /AWS Access Key/);
    assert.match(combinedErr, /src\/demo\.mjs:1/);
    assert.match(combinedErr, /GitHub Token/);
    assert.match(combinedErr, /src\/demo\.mjs:2/);
    assert.equal(combinedErr.includes(fakeAws), false, "raw AWS key must never be printed");
    assert.equal(combinedErr.includes(fakeGh), false, "raw GitHub token must never be printed");

    // --format runs configured formatCmd
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const ok = true;\n", "utf8");
    const marker = path.join(repo, ".git", "formatted.flag");
    const fmtDiff = runGateDiff(repo, specRel, {
      format: true,
      noTest: true,
      cliOverrides: {
        formatCmd: `node -e 'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], "ran")' ${JSON.stringify(marker)}`,
      },
    });
    assert.equal(fs.existsSync(marker), true, fmtDiff.errors.join("\n"));
    fs.rmSync(marker);
    assert.equal(fmtDiff.ok, true, fmtDiff.errors.join("\n"));
  });
});

test("gate ship verifies REVIEW.md, temp files, fresh HEAD receipt, follow-ups, and defaults to non-execute", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 1;\n", "utf8");
    git(repo, ["add", specRel, "src/demo.mjs"]);
    git(repo, ["commit", "-m", "feat: demo"]);

    // 1. Open Fix now blocks ship
    fs.writeFileSync(
      path.join(repo, "REVIEW.md"),
      "### F1 — Bug [Fix now]\n- file:line: src/demo.mjs:1\n- severity: 2\n",
      "utf8"
    );
    const blockedReview = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'SHIP_OK\')"' },
    });
    assert.equal(blockedReview.ok, false);
    assert.match(blockedReview.errors.join("\n"), /open Fix now/i);

    // 2. Only Follow-up + Fixed passes and includes Follow-ups in PR body (executed: false)
    fs.writeFileSync(
      path.join(repo, "REVIEW.md"),
      "### F1 — Fixed bug [Fixed]\n- file:line: src/demo.mjs:1\n\n### F2 — Cleanup later [Follow-up]\n- file:line: README.md:1\n- severity: 3\n",
      "utf8"
    );
    const okShip = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'SHIP_OK\')"' },
    });
    assert.equal(okShip.ok, true, okShip.errors.join("\n"));
    assert.equal(okShip.executed, false);
    assert.match(okShip.prBody, /## Summary/);
    assert.match(okShip.prBody, /## Follow-ups/);
    assert.match(okShip.prBody, /F2/);
    assert.match(okShip.prBody, /SHIP_OK/);

    // 3. Staged temp file blocks ship
    fs.writeFileSync(path.join(repo, "HANDOFF.md"), "temp\n", "utf8");
    git(repo, ["add", "HANDOFF.md"]);
    const blockedTemp = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'SHIP_OK\')"' },
    });
    assert.equal(blockedTemp.ok, false);
    assert.match(blockedTemp.errors.join("\n"), /HANDOFF\.md/);
    git(repo, ["reset", "HEAD", "HANDOFF.md"]);
    fs.rmSync(path.join(repo, "HANDOFF.md"));

    // 4. Stale receipt triggers automatic re-check on new HEAD
    const receiptPath = path.join(repo, ".neonskill", "last-gate-diff.json");
    const stale = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    stale.headSha = "0".repeat(40);
    fs.writeFileSync(receiptPath, JSON.stringify(stale, null, 2), "utf8");
    const refreshed = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'FRESH_RUN\')"' },
    });
    assert.equal(refreshed.ok, true, refreshed.errors.join("\n"));
    assert.match(refreshed.prBody, /FRESH_RUN/);
  });
});

test("install-hooks refuses to clobber non-neonskill hook without --force and backs up on --force", () => {
  makeTempRepo((repo) => {
    const hookPath = path.join(repo, ".git", "hooks", "pre-push");
    fs.mkdirSync(path.dirname(hookPath), { recursive: true });
    fs.writeFileSync(hookPath, "#!/bin/sh\necho custom-hook\n", { mode: 0o755 });

    const refused = installGitHooks(repo, { force: false });
    assert.equal(refused.ok, false);
    assert.match(fs.readFileSync(hookPath, "utf8"), /custom-hook/);

    const forced = installGitHooks(repo, { force: true });
    assert.equal(forced.ok, true);
    assert.ok(forced.backupPath && fs.existsSync(forced.backupPath));
    assert.match(fs.readFileSync(forced.backupPath, "utf8"), /custom-hook/);
    assert.match(fs.readFileSync(hookPath, "utf8"), /neonskill-managed-hook v3/);

    // Reinstalling over managed hook succeeds cleanly without requiring --force
    const idempotent = installGitHooks(repo, { force: false });
    assert.equal(idempotent.ok, true);
  });
});

test("CLI gate spec --json works end-to-end", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const res = spawnSync(
      process.execPath,
      [CLI_PATH, "gate", "spec", "--repo", repo, "--spec", specRel, "--json"],
      { encoding: "utf8" }
    );
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.command, "gate spec");
  });
});

test("F1: gate diff hard-fails on unresolvable --base ref and falls back to origin/<base> when local is absent", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const bad = runGateDiff(repo, specRel, {
      noTest: true,
      cliOverrides: { baseBranch: "does-not-exist-typo" },
    });
    assert.equal(bad.ok, false);
    assert.match(bad.errors.join("\n"), /does-not-exist-typo/i);

    // Create bare remote with branch 'release', remove local ref, verify origin/release resolves cleanly
    const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-remote-"));
    try {
      git(remoteDir, ["init", "--bare", "-b", "release"]);
      git(repo, ["remote", "add", "origin", remoteDir]);
      git(repo, ["push", "origin", "main:release"]);
      const res = runGateDiff(repo, specRel, {
        noTest: true,
        cliOverrides: { baseBranch: "release" },
      });
      assert.equal(res.ok, true, res.errors.join("\n"));
      assert.equal(res.baseBranch, "origin/release");
    } finally {
      fs.rmSync(remoteDir, { recursive: true, force: true });
    }
  });
});

test("F2: receipt binds treeDigest/specPath/baseRef/testCmd, gate diff failure invalidates stale receipt, and gate ship refuses dirty tree", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 1;\n", "utf8");
    git(repo, ["add", specRel, "src/demo.mjs"]);
    git(repo, ["commit", "-m", "feat: demo"]);
    fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");

    const pass = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: { testCmd: 'node -e "console.log(\'TREE_OK\')"' },
    });
    assert.equal(pass.ok, true, pass.errors.join("\n"));
    const r1 = JSON.parse(
      fs.readFileSync(path.join(repo, ".neonskill", "last-gate-diff.json"), "utf8")
    );
    assert.equal(r1.ok, true);
    assert.match(r1.treeDigest, /^[0-9a-f]{64}$/);
    assert.equal(r1.baseRef, "main");
    assert.equal(r1.specPath, specRel);

    // Dirty tree (unstaged change) must be refused by gate ship
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 2;\n", "utf8");
    const dirtyShip = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'TREE_OK\')"' },
    });
    assert.equal(dirtyShip.ok, false);
    assert.match(dirtyShip.errors.join("\n"), /dirty|uncommitted|commit/i);

    // Failing gate diff must overwrite receipt with ok: false so stale passing receipt cannot mask failure
    const failDiff = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: { testCmd: 'node -e "process.exit(1)"' },
    });
    assert.equal(failDiff.ok, false);
    const r2 = JSON.parse(
      fs.readFileSync(path.join(repo, ".neonskill", "last-gate-diff.json"), "utf8")
    );
    assert.equal(r2.ok, false);
    assert.notEqual(r2.treeDigest, r1.treeDigest);

    // Restore clean tree and verify testCmd change forces fresh run in gate ship
    git(repo, ["checkout", "--", "src/demo.mjs"]);
    const passA = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: { testCmd: 'node -e "console.log(\'CMD_A\')"' },
    });
    assert.equal(passA.ok, true);
    const shipB = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'CMD_B\')"' },
    });
    assert.equal(shipB.ok, true, shipB.errors.join("\n"));
    assert.match(shipB.prBody, /CMD_B/);
    assert.doesNotMatch(shipB.prBody, /CMD_A/);
  });
});

test("F3 & F19: review-parser fails closed on missing/REJECT/unclosed-fence/unparsed findings and supports realistic markdown shapes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-f3-"));
  try {
    // Missing REVIEW.md fails closed
    const missing = parseReviewFile(path.join(tmpDir, "MISSING.md"));
    assert.equal(missing.exists, false);
    assert.equal(missing.ok, false);

    // VERDICT: REJECT fails closed
    const rejectPath = path.join(tmpDir, "REJECT.md");
    fs.writeFileSync(rejectPath, "VERDICT: REJECT\nNeeds rework.\n", "utf8");
    const reject = parseReviewFile(rejectPath);
    assert.equal(reject.verdict, "REJECT");
    assert.equal(reject.ok, false);

    // Prose claiming critical bugs without structured findings fails closed
    const prosePath = path.join(tmpDir, "PROSE.md");
    fs.writeFileSync(
      prosePath,
      "Found 3 critical bugs in the authentication handler and parser.\n",
      "utf8"
    );
    const prose = parseReviewFile(prosePath);
    assert.equal(prose.ok, false);
    assert.ok(prose.unparsedFindingsWarning || prose.parseError);

    // Unclosed code fence must not swallow findings after it
    const fencePath = path.join(tmpDir, "FENCE.md");
    fs.writeFileSync(
      fencePath,
      "```js\nconst a = 1;\n\n### F1 — Hidden bug [Fix now]\n- severity: 1\n",
      "utf8"
    );
    const fence = parseReviewFile(fencePath);
    assert.equal(fence.ok, false);
    assert.ok(fence.parseError || fence.unparsedFindingsWarning);
    assert.ok(fence.openFixNow.some((f) => f.id === "F1"));

    // Realistic shapes + prose '(closed)' with explicit Triage: Fix now must stay fix_now!
    // Also F19: legacy finding marked [Fixed] does not block; **Triage:** Follow-up parses as follow_up
    const shapesPath = path.join(tmpDir, "SHAPES.md");
    fs.writeFileSync(
      shapesPath,
      `# Review

- **[F1]** Socket left (closed) abruptly on timeout
  - file:line: src/net.mjs:22
  - **Triage:** Fix now

- \`F2\` Style nit
  - **Triage:** Follow-up

| F3 | Missing guard | src/a.mjs:9 | Severity 2 | Fix now |

**F4** Standalone paragraph bug
- severity: 2
- **Triage:** Follow-up

### Finding F5: Heading prefix
- **Severity:** 1

### 1. SQL injection
- **Severity:** 1
- [Fixed]

### 2. Unfixed legacy bug
- **Severity:** 2
`,
      "utf8"
    );
    const shapes = parseReviewFile(shapesPath);
    assert.equal(shapes.exists, true);
    assert.deepEqual(
      shapes.openFixNow.map((f) => f.id),
      ["F1", "F3", "F5", "legacy-2"]
    );
    assert.deepEqual(
      shapes.followUps.map((f) => f.id),
      ["F2", "F4"]
    );
    assert.deepEqual(
      shapes.fixed.map((f) => f.id),
      ["legacy-1"]
    );
    assert.equal(shapes.legacySev12Count, 1);

    // gate ship fails closed when REVIEW.md is missing
    makeTempRepo((repo) => {
      const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
      fs.mkdirSync(path.join(repo, "src"), { recursive: true });
      fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 1;\n", "utf8");
      git(repo, ["add", specRel, "src/demo.mjs"]);
      git(repo, ["commit", "-m", "feat: demo"]);

      const shipMissing = runGateShip(repo, specRel, {
        cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
      });
      assert.equal(shipMissing.ok, false);
      assert.match(shipMissing.errors.join("\n"), /REVIEW\.md/i);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("F8 & F9: git mv surfaces deletion (--no-renames), UTF-8 paths work (-z), and >2MB files warn", () => {
  makeTempRepo((repo) => {
    const utf8Spec = `# SPEC — Demo

**Grill Status:** Completed (1 question)

## Goal
Handle rename, UTF-8, and large file scan.

## Files Touched
- \`src/café.txt\` — Create
- \`src/big.txt\` — Create
- \`src/moved.txt\` — Create

## Test Plan
Run node.
`;
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", utf8Spec);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "café.txt"), "bonjour\n", "utf8");
    const bigBuf = Buffer.alloc(2 * 1024 * 1024 + 128, "a");
    fs.writeFileSync(path.join(repo, "src", "big.txt"), bigBuf);

    // UTF-8 path allowed & large file triggers explicit warning
    const okUtf8 = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(okUtf8.ok, true, okUtf8.errors.join("\n"));
    assert.ok(
      okUtf8.warnings.some((w) => /2 MB|exceeds|secret-scan/i.test(w) && w.includes("src/big.txt")),
      `expected large-file warning, got: ${JSON.stringify(okUtf8.warnings)}`
    );

    // git mv keep.txt src/moved.txt must flag keep.txt as untagged deletion!
    git(repo, ["mv", "keep.txt", "src/moved.txt"]);
    const mvDiff = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(mvDiff.ok, false);
    assert.ok(
      mvDiff.untaggedDeletes.includes("keep.txt"),
      `expected keep.txt in untaggedDeletes, got: ${JSON.stringify(mvDiff.untaggedDeletes)}`
    );
  });
});

test("F10: secret leaked in test output is redacted before saving receipt and fails gate diff", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const fakeToken = "ghp_" + "Z".repeat(36);
    const res = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: {
        testCmd: `node -e "console.log('LEAKED=' + '${fakeToken}')"`,
      },
    });
    assert.equal(res.ok, false);
    assert.match(res.errors.join("\n"), /redacted|secret/i);
    assert.equal(res.errors.join("\n").includes(fakeToken), false);

    const receiptRaw = fs.readFileSync(
      path.join(repo, ".neonskill", "last-gate-diff.json"),
      "utf8"
    );
    assert.equal(receiptRaw.includes(fakeToken), false, "receipt must never contain raw secret");
    assert.match(receiptRaw, /\[REDACTED:GitHub Token\]/);
  });
});

test("F11: .neonskill/gates.json is allowed tracked & untracked while ephemeral state is rejected", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, ".neonskill"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, ".neonskill", "gates.json"),
      JSON.stringify({ baseBranch: "main", testCmd: 'node -e "process.exit(0)"' }),
      "utf8"
    );
    const untrackedDiff = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(untrackedDiff.ok, true, untrackedDiff.errors.join("\n"));

    git(repo, ["add", specRel, ".neonskill/gates.json"]);
    git(repo, ["commit", "-m", "chore: add gates.json"]);
    fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");
    const shipRes = runGateShip(repo, specRel);
    assert.equal(shipRes.ok, true, shipRes.errors.join("\n"));
  });
});

test("F12: gate ship --execute refuses pushing base branch and passes --base to gh pr create", () => {
  makeTempRepo((repo) => {
    // Put spec on main so gate spec passes on main and we specifically hit the base-branch push guard
    git(repo, ["checkout", "main"]);
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    git(repo, ["add", specRel]);
    git(repo, ["commit", "-m", "docs: add spec"]);
    fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");

    // Push from main (base branch) must be refused
    const onMain = runGateShip(repo, specRel, {
      execute: true,
      cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
    });
    assert.equal(onMain.ok, false);
    assert.match(onMain.errors.join("\n"), /base branch|main/i);

    // On feat/demo with bare origin + fake gh binary: verifies gh pr create receives --base main
    const remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-gh-remote-"));
    const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-fake-gh-"));
    const ghLog = path.join(fakeBinDir, "gh-args.json");
    const fakeGh = path.join(fakeBinDir, "gh");
    fs.writeFileSync(
      fakeGh,
      `#!/usr/bin/env node\nconst fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(ghLog)}, JSON.stringify(process.argv.slice(2)));\nconsole.log("https://github.com/example/repo/pull/99");\n`,
      { mode: 0o755 }
    );
    const prevPath = process.env.PATH;
    try {
      git(remoteDir, ["init", "--bare", "-b", "main"]);
      git(repo, ["remote", "add", "origin", remoteDir]);
      git(repo, ["checkout", "-B", "feat/demo"]);
      process.env.PATH = `${fakeBinDir}:${prevPath}`;
      const executed = runGateShip(repo, specRel, {
        execute: true,
        cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
      });
      assert.equal(executed.ok, true, executed.errors.join("\n"));
      assert.equal(executed.executed, true);
      const ghArgs = JSON.parse(fs.readFileSync(ghLog, "utf8"));
      const baseIdx = ghArgs.indexOf("--base");
      assert.ok(baseIdx >= 0, `expected --base in gh args: ${JSON.stringify(ghArgs)}`);
      assert.equal(ghArgs[baseIdx + 1], "main");
    } finally {
      process.env.PATH = prevPath;
      fs.rmSync(remoteDir, { recursive: true, force: true });
      fs.rmSync(fakeBinDir, { recursive: true, force: true });
    }
  });
});

test("F14: install-hooks refuses symlinks (including dangling) and warns on global core.hooksPath", () => {
  makeTempRepo((repo) => {
    const hooksDir = path.join(repo, ".git", "hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, "pre-push");
    const outsideTarget = path.join(os.tmpdir(), `neonskill-dangling-${Date.now()}`);
    fs.symlinkSync(outsideTarget, hookPath);

    const refused = installGitHooks(repo, { force: true });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /symlink/i);
    assert.equal(fs.existsSync(outsideTarget), false);
    fs.unlinkSync(hookPath);

    // Local core.hooksPath starting with ~/ expands safely under HOME
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-home-"));
    const prevHome = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      git(repo, ["config", "--local", "core.hooksPath", "~/custom-hooks"]);
      const res = installGitHooks(repo);
      assert.equal(res.ok, true, res.error);
      assert.equal(res.hookPath, path.join(fakeHome, "custom-hooks", "pre-push"));
      assert.equal(fs.existsSync(res.hookPath), true);

      // Unset local and set global core.hooksPath via GIT_CONFIG_GLOBAL -> warning must explain override
      git(repo, ["config", "--local", "--unset", "core.hooksPath"]);
      const fakeGlobalCfg = path.join(fakeHome, ".gitconfig");
      fs.writeFileSync(fakeGlobalCfg, "[core]\n  hooksPath = /tmp/global-hooks\n", "utf8");
      const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
      process.env.GIT_CONFIG_GLOBAL = fakeGlobalCfg;
      try {
        const warned = installGitHooks(repo);
        assert.equal(warned.ok, true, warned.error);
        assert.match(warned.warning || "", /global.*core\.hooksPath/i);
      } finally {
        if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
        else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      }
    } finally {
      process.env.HOME = prevHome;
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

test("F3 (Round 2): triage directive beats [closed]/[invalid] in title, PASS|REJECT ignored, mixed REJECT+PASS resolves to REJECT", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-f3-r2-"));
  try {
    // [closed] and [invalid] in title must NOT close findings, and explicit triage: Fix now wins
    const bracketPath = path.join(tmpDir, "BRACKET.md");
    fs.writeFileSync(
      bracketPath,
      `# Review

### F1 - Socket enters [closed] state prematurely
- file:line: src/net.mjs:44
- triage: Fix now

### F2 - Parser rejects [invalid] header without context
- file:line: src/parse.mjs:12
- severity: 2

### F3 - Minor wording [Follow-up]
- **Triage:** Fix now
`,
      "utf8"
    );
    const b = parseReviewFile(bracketPath);
    assert.deepEqual(
      b.openFixNow.map((f) => f.id),
      ["F1", "F2", "F3"],
      `expected F1, F2, F3 open fix_now, got open=${JSON.stringify(b.openFixNow.map((f) => f.id))} fixed=${JSON.stringify(b.fixed.map((f) => f.id))} followUps=${JSON.stringify(b.followUps.map((f) => f.id))}`
    );
    assert.match(b.openFixNow[0].summary, /\[closed\]/);

    // Template placeholders PASS|REJECT and PASS / REJECT must be ignored (fail closed)
    for (const tpl of ["VERDICT: PASS|REJECT\n", "VERDICT: PASS / REJECT\n"]) {
      const p = path.join(tmpDir, "TPL.md");
      fs.writeFileSync(p, tpl, "utf8");
      const res = parseReviewFile(p);
      assert.equal(res.verdict, null, `placeholder "${tpl.trim()}" must not parse as a verdict`);
      assert.equal(res.hasPassVerdict, false);
      assert.equal(res.ok, false);
    }

    // Mixed REJECT + trailing PASS -> REJECT always wins
    const mixed1 = path.join(tmpDir, "MIXED1.md");
    fs.writeFileSync(
      mixed1,
      "VERDICT: REJECT\n\n### F1 — Blocker [Fix now]\n- severity: 1\n\nSummary:\nVERDICT: PASS\n",
      "utf8"
    );
    const m1 = parseReviewFile(mixed1);
    assert.equal(m1.verdict, "REJECT");
    assert.equal(m1.ok, false);

    // Mixed PASS + trailing REJECT -> REJECT wins
    const mixed2 = path.join(tmpDir, "MIXED2.md");
    fs.writeFileSync(
      mixed2,
      "VERDICT: PASS\nNo issues yet.\nVERDICT: REJECT — found blocker on recheck\n",
      "utf8"
    );
    const m2 = parseReviewFile(mixed2);
    assert.equal(m2.verdict, "REJECT");
    assert.equal(m2.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("F10 (Round 2): full PEM private key block (complete & truncated) and testCmd secrets are redacted everywhere", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const keyBody1 = "MIIEowIBAAKCAQEAsecretBodyChunkOne1234567890";
    const keyBody2 = "SECONDsecretBodyChunkTwo9876543210+/==";
    const pemBegin = "-----" + "BEGIN ";
    const pemEnd = "-----" + "END ";
    const fakePemFull = `${pemBegin}RSA PRIVATE KEY-----\n${keyBody1}\n${keyBody2}\n${pemEnd}RSA PRIVATE KEY-----`;
    const fakePemTrunc = `${pemBegin}EC PRIVATE KEY-----\n${keyBody1}\n${keyBody2}`;

    const resFull = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: {
        testCmd: `node -e ${JSON.stringify(`console.log(${JSON.stringify(fakePemFull)})`)}`,
      },
    });
    assert.equal(resFull.ok, false);
    const receiptFull = fs.readFileSync(
      path.join(repo, ".neonskill", "last-gate-diff.json"),
      "utf8"
    );
    assert.equal(receiptFull.includes(keyBody1), false, "PEM body line 1 leaked in receipt");
    assert.equal(receiptFull.includes(keyBody2), false, "PEM body line 2 leaked in receipt");
    assert.match(receiptFull, /\[REDACTED:Private Key\]/);

    const resTrunc = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: {
        testCmd: `node -e ${JSON.stringify(`console.log(${JSON.stringify(fakePemTrunc)})`)}`,
      },
    });
    assert.equal(resTrunc.ok, false);
    const receiptTrunc = fs.readFileSync(
      path.join(repo, ".neonskill", "last-gate-diff.json"),
      "utf8"
    );
    assert.equal(receiptTrunc.includes(keyBody1), false, "truncated PEM body line 1 leaked");
    assert.equal(receiptTrunc.includes(keyBody2), false, "truncated PEM body line 2 leaked");

    // Token inside testCmd itself must be redacted in receipt, errors, and --json CLI output
    const cmdToken = "ghp_" + "Q".repeat(36);
    const cliRes = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "gate",
        "diff",
        "--repo",
        repo,
        "--spec",
        specRel,
        "--test-cmd",
        `node -e "process.exit(1)" --token=${cmdToken}`,
        "--json",
      ],
      { encoding: "utf8" }
    );
    assert.notEqual(cliRes.status, 0);
    assert.equal(cliRes.stdout.includes(cmdToken), false, "token in testCmd leaked in --json stdout");
    assert.equal(cliRes.stderr.includes(cmdToken), false, "token in testCmd leaked in stderr");
    const receiptCmd = fs.readFileSync(
      path.join(repo, ".neonskill", "last-gate-diff.json"),
      "utf8"
    );
    assert.equal(receiptCmd.includes(cmdToken), false, "token in testCmd leaked in receipt");
  });
});

test("F26: trailing space in filename is preserved (not trimmed) so allowlist cannot be bypassed", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "demo.mjs "), "export const sneaky = true;\n", "utf8");

    const res = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(res.ok, false, "trailing-space file must NOT match trimmed allowlist entry");
    assert.ok(
      res.unlistedPaths.includes("src/demo.mjs "),
      `expected "src/demo.mjs " in unlistedPaths, got ${JSON.stringify(res.unlistedPaths)}`
    );
  });
});

test("F27: install-hooks --force refuses symlinked backup path", () => {
  makeTempRepo((repo) => {
    const hooksDir = path.join(repo, ".git", "hooks");
    fs.mkdirSync(hooksDir, { recursive: true });
    const hookPath = path.join(hooksDir, "pre-push");
    fs.writeFileSync(hookPath, "#!/bin/sh\necho user-hook\n", { mode: 0o755 });
    const victim = path.join(os.tmpdir(), `neonskill-bak-victim-${Date.now()}`);
    fs.writeFileSync(victim, "ORIGINAL", "utf8");
    const bakPath = `${hookPath}.pre-neonskill.bak`;
    fs.symlinkSync(victim, bakPath);
    try {
      const res = installGitHooks(repo, { force: true });
      assert.equal(res.ok, false);
      assert.match(res.error, /symlink/i);
      assert.equal(fs.readFileSync(victim, "utf8"), "ORIGINAL");
    } finally {
      fs.rmSync(victim, { force: true });
    }
  });
});

test("F28: gate ship checks Reviewed-HEAD against current HEAD", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 1;\n", "utf8");
    git(repo, ["add", specRel, "src/demo.mjs"]);
    git(repo, ["commit", "-m", "feat: first"]);
    const firstSha = git(repo, ["rev-parse", "HEAD"]);

    fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 2;\n", "utf8");
    git(repo, ["add", "src/demo.mjs"]);
    git(repo, ["commit", "-m", "feat: second"]);
    const secondSha = git(repo, ["rev-parse", "HEAD"]);

    // Stale Reviewed-HEAD fails closed
    fs.writeFileSync(
      path.join(repo, "REVIEW.md"),
      `VERDICT: PASS\nReviewed-HEAD: ${firstSha}\nNo findings.\n`,
      "utf8"
    );
    const parsedStale = parseReviewFile(path.join(repo, "REVIEW.md"));
    assert.equal(parsedStale.reviewedHead, firstSha);

    const staleShip = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
    });
    assert.equal(staleShip.ok, false);
    assert.match(staleShip.errors.join("\n"), /Reviewed-HEAD|re-run review/i);

    // Matching Reviewed-HEAD passes
    fs.writeFileSync(
      path.join(repo, "REVIEW.md"),
      `VERDICT: PASS\nReviewed-HEAD: ${secondSha}\nNo findings.\n`,
      "utf8"
    );
    const okShip = runGateShip(repo, specRel, {
      cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
    });
    assert.equal(okShip.ok, true, okShip.errors.join("\n"));

    // Mismatched expectedReviewedHead option also fails closed
    const badExpected = runGateShip(repo, specRel, {
      expectedReviewedHead: firstSha,
      cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
    });
    assert.equal(badExpected.ok, false);
    assert.match(badExpected.errors.join("\n"), /expectedReviewedHead|re-run review/i);
  });
});

test("F3 (Round 3): bold/italic verdicts, REJECT with trailing text/slashes, mixed REJECT+PASS, templates, and fail-closed unrecognized verdicts", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-f3-r3-"));
  try {
    const parse = (name, content) => {
      const p = path.join(tmpDir, name);
      fs.writeFileSync(p, content, "utf8");
      return parseReviewFile(p);
    };

    // REJECT / NEEDS WORK and REJECT with trailing rationale
    const rNeedsWork = parse("R_NEEDS.md", "VERDICT: REJECT / NEEDS WORK\n");
    assert.equal(rNeedsWork.verdict, "REJECT");
    assert.equal(rNeedsWork.ok, false);

    const rBecause = parse(
      "R_BECAUSE.md",
      "VERDICT: REJECT because auth is bypassed\n\n### F1 — Style nit [Follow-up]\n- severity: 3\n"
    );
    assert.equal(rBecause.verdict, "REJECT");
    assert.equal(rBecause.ok, false);

    const rDash = parse("R_DASH.md", "VERDICT: REJECT - 3 issues\n");
    assert.equal(rDash.verdict, "REJECT");
    assert.equal(rDash.ok, false);

    const rNwOnly = parse("R_NW.md", "VERDICT: NEEDS WORK — missing tests\n");
    assert.equal(rNwOnly.verdict, "REJECT");
    assert.equal(rNwOnly.ok, false);

    // Inline Markdown formatting: **REJECT**, **PASS**, _HOLD_
    const boldReject = parse("BOLD_REJ.md", "VERDICT: **REJECT**\n");
    assert.equal(boldReject.verdict, "REJECT");
    assert.equal(boldReject.ok, false);

    const boldPass = parse("BOLD_PASS.md", "VERDICT: **PASS**\nNo issues.\n");
    assert.equal(boldPass.verdict, "PASS");
    assert.equal(boldPass.hasPassVerdict, true);
    assert.equal(boldPass.ok, true);

    const italicHold = parse("ITALIC_HOLD.md", "VERDICT: _HOLD_\n");
    assert.equal(italicHold.verdict, "REJECT");
    assert.equal(italicHold.ok, false);

    // REJECT / NEEDS WORK followed by VERDICT: PASS -> REJECT wins
    const mixed = parse(
      "MIXED_R3.md",
      "VERDICT: REJECT / NEEDS WORK\n\n### F1 — Blocker [Fix now]\n- severity: 1\n\nVERDICT: PASS\n"
    );
    assert.equal(mixed.verdict, "REJECT");
    assert.equal(mixed.ok, false);

    // Explicit choice/template placeholders ignored (PASS|REJECT, PASS / REJECT, PASS/HOLD)
    for (const [idx, tpl] of [
      "VERDICT: PASS|REJECT\n",
      "VERDICT: PASS / REJECT\n",
      "VERDICT: PASS/HOLD\n",
    ].entries()) {
      const res = parse(`TPL_${idx}.md`, tpl);
      assert.equal(res.verdict, null, `template ${tpl.trim()} must be ignored`);
      assert.equal(res.hasPassVerdict, false);
      assert.equal(res.ok, false);
    }

    // Unrecognized VERDICT line fails closed even if all findings are [Fixed] — and gate ship blocks it
    const unknown = parse(
      "UNKNOWN.md",
      "VERDICT: MAYBE\n\n### F1 — Resolved [Fixed]\n- severity: 2\n"
    );
    assert.equal(unknown.ok, false);
    assert.ok(unknown.parseError || unknown.unrecognizedVerdict);

    makeTempRepo((repo) => {
      const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
      fs.mkdirSync(path.join(repo, "src"), { recursive: true });
      fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const x = 1;\n", "utf8");
      git(repo, ["add", specRel, "src/demo.mjs"]);
      git(repo, ["commit", "-m", "feat: demo"]);

      fs.writeFileSync(
        path.join(repo, "REVIEW.md"),
        "VERDICT: REJECT because auth is bypassed\n\n### F1 — Nit [Follow-up]\n- severity: 3\n",
        "utf8"
      );
      const blockedReject = runGateShip(repo, specRel, {
        cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
      });
      assert.equal(blockedReject.ok, false);

      fs.writeFileSync(
        path.join(repo, "REVIEW.md"),
        "VERDICT: MAYBE\n\n### F1 — Resolved [Fixed]\n- severity: 2\n",
        "utf8"
      );
      const blockedUnknown = runGateShip(repo, specRel, {
        cliOverrides: { testCmd: 'node -e "console.log(\'OK\')"' },
      });
      assert.equal(blockedUnknown.ok, false);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("F29 (Round 3): directives only match at line/bullet start (never mid-prose) and triage: beats status: beats bracket", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-f29-"));
  try {
    const parse = (name, content) => {
      const p = path.join(tmpDir, name);
      fs.writeFileSync(p, content, "utf8");
      return parseReviewFile(p);
    };

    // Mid-sentence 'status: closed' in repro prose MUST NOT close F1 (both without and with VERDICT)
    const body =
      "### F1 - Refund issued twice [Fix now]\n- file:line: src/refund.mjs:18\n- repro: POST refund with order status: closed\n- note: customer asked about triage: fixed behavior\n";

    const noVerdict = parse("NO_VERDICT.md", body);
    assert.deepEqual(noVerdict.openFixNow.map((f) => f.id), ["F1"]);
    assert.deepEqual(noVerdict.fixed, []);
    assert.equal(noVerdict.ok, false);

    const withPassVerdict = parse("WITH_PASS.md", `VERDICT: PASS\n\n${body}`);
    assert.deepEqual(withPassVerdict.openFixNow.map((f) => f.id), ["F1"]);
    assert.deepEqual(withPassVerdict.fixed, []);
    assert.equal(withPassVerdict.ok, false);

    const withRejectVerdict = parse("WITH_REJECT.md", `VERDICT: REJECT\n\n${body}`);
    assert.deepEqual(withRejectVerdict.openFixNow.map((f) => f.id), ["F1"]);
    assert.equal(withRejectVerdict.verdict, "REJECT");
    assert.equal(withRejectVerdict.ok, false);

    // Precedence: line-start triage: > line-start status: > heading bracket
    const prec1 = parse(
      "PREC1.md",
      "### F1 - Refund bug [Fix now]\n- status: closed\n- triage: Fix now\n\n### F2 - Retry bug [Follow-up]\n- triage: Fix now\n- status: closed\n\n### F3 - Fixed bug [Fix now]\n- status: fixed\n"
    );
    assert.deepEqual(prec1.openFixNow.map((f) => f.id), ["F1", "F2"]);
    assert.deepEqual(prec1.fixed.map((f) => f.id), ["F3"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("F10 (Round 3): full output is redacted BEFORE cutting 40-line tail (50-line key, truncated 50-line key, 26-line key + 20 log lines, lint & format)", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const pemBegin = "-----" + "BEGIN ";
    const pemEnd = "-----" + "END ";
    const makeKeyLines = (count, prefix) =>
      Array.from({ length: count }, (_, i) => `${prefix}KEYBODYLINE${String(i + 1).padStart(2, "0")}abcdef0123456789`);

    const lines50 = makeKeyLines(50, "FULL50");
    const full50Pem = `${pemBegin}RSA PRIVATE KEY-----\n${lines50.join("\n")}\n${pemEnd}RSA PRIVATE KEY-----`;

    const trunc50 = makeKeyLines(50, "TRUNC50");
    const trunc50Pem = `${pemBegin}EC PRIVATE KEY-----\n${trunc50.join("\n")}`;

    const lines26 = makeKeyLines(26, "MIX26");
    const trailing20 = Array.from({ length: 20 }, (_, i) => `normal log line ${i + 1}`);
    const mix26Plus20 = `${pemBegin}RSA PRIVATE KEY-----\n${lines26.join("\n")}\n${pemEnd}RSA PRIVATE KEY-----\n${trailing20.join("\n")}`;

    for (const [label, payload, needles] of [
      ["full50", full50Pem, lines50],
      ["trunc50", trunc50Pem, trunc50],
      ["mix26+20", mix26Plus20, lines26],
    ]) {
      const testCmd = `node -e ${JSON.stringify(`console.log(${JSON.stringify(payload)})`)}`;
      const res = runGateDiff(repo, specRel, {
        test: true,
        cliOverrides: { testCmd },
      });
      assert.equal(res.ok, false, `${label}: gate diff must fail on leaked key`);
      const receiptRaw = fs.readFileSync(
        path.join(repo, ".neonskill", "last-gate-diff.json"),
        "utf8"
      );
      for (const needle of needles) {
        assert.equal(receiptRaw.includes(needle), false, `${label}: key line leaked into receipt (${needle})`);
        assert.equal(res.testResult.output.includes(needle), false, `${label}: key line leaked into output`);
        assert.equal(res.testResult.tail.includes(needle), false, `${label}: key line leaked into tail`);
      }

      // Also verify CLI --json stdout leaks ZERO key body lines
      const cliRes = spawnSync(
        process.execPath,
        [CLI_PATH, "gate", "diff", "--repo", repo, "--spec", specRel, "--test-cmd", testCmd, "--json"],
        { encoding: "utf8" }
      );
      assert.notEqual(cliRes.status, 0);
      for (const needle of needles) {
        assert.equal(cliRes.stdout.includes(needle), false, `${label}: key line leaked into CLI --json stdout`);
        assert.equal(cliRes.stderr.includes(needle), false, `${label}: key line leaked into CLI stderr`);
      }
    }

    // Also verify lintCmd & formatCmd redact full output before tailing and fail gate diff
    const lintLines = makeKeyLines(26, "LINT26");
    const lintPayload = `${pemBegin}PRIVATE KEY-----\n${lintLines.join("\n")}\n${pemEnd}PRIVATE KEY-----\n${trailing20.join("\n")}`;
    const lintRes = runGateDiff(repo, specRel, {
      test: true,
      cliOverrides: {
        lintCmd: `node -e ${JSON.stringify(`console.log(${JSON.stringify(lintPayload)})`)}`,
        testCmd: 'node -e "console.log(\'OK\')"',
      },
    });
    assert.equal(lintRes.ok, false);
    assert.match(lintRes.errors.join("\n"), /lint output leaked secret/i);
    for (const needle of lintLines) {
      assert.equal(lintRes.lintResult.output.includes(needle), false, "lint output leaked key line");
      assert.equal(lintRes.lintResult.tail.includes(needle), false, "lint tail leaked key line");
    }

    const fmtRes = runGateDiff(repo, specRel, {
      format: true,
      noTest: true,
      cliOverrides: {
        formatCmd: `node -e ${JSON.stringify(`console.log(${JSON.stringify(lintPayload)})`)}`,
      },
    });
    assert.equal(fmtRes.ok, false);
    assert.match(fmtRes.errors.join("\n"), /format output leaked secret/i);
  });
});

test("F25 & F31 (Round 3): commitVerifiedChanges handles git rm / git mv / plain rm and refuses main, master, baseBranch, and detached HEAD", () => {
  makeTempRepo((repo) => {
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "rm-me.mjs"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "mv-old.mjs"), "export const b = 2;\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "plain-del.mjs"), "export const c = 3;\n", "utf8");
    git(repo, ["add", "src"]);
    git(repo, ["commit", "-m", "seed files"]);

    // 1. F25: git rm + git mv + plain rm all commit cleanly on feature branch
    git(repo, ["rm", "src/rm-me.mjs"]);
    git(repo, ["mv", "src/mv-old.mjs", "src/mv-new.mjs"]);
    fs.rmSync(path.join(repo, "src", "plain-del.mjs"));

    const commitRes = commitVerifiedChanges(
      repo,
      ["src/rm-me.mjs", "src/mv-old.mjs", "src/mv-new.mjs", "src/plain-del.mjs"],
      "test: handle git rm, git mv, plain rm"
    );
    assert.equal(commitRes.ok, true, commitRes.error);
    assert.equal(commitRes.committed, true);
    assert.equal(git(repo, ["status", "--porcelain"]), "");
    assert.equal(fs.existsSync(path.join(repo, "src", "rm-me.mjs")), false);
    assert.equal(fs.existsSync(path.join(repo, "src", "mv-old.mjs")), false);
    assert.equal(fs.existsSync(path.join(repo, "src", "mv-new.mjs")), true);
    assert.equal(fs.existsSync(path.join(repo, "src", "plain-del.mjs")), false);

    // 2. F31: refuse commitVerifiedChanges on main
    git(repo, ["checkout", "main"]);
    const mainHeadBefore = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# dirty on main\n", "utf8");
    const onMain = commitVerifiedChanges(repo, ["README.md"], "should fail on main");
    assert.equal(onMain.ok, false);
    assert.equal(onMain.committed, false);
    assert.match(onMain.error, /main|protected|feature branch/i);
    assert.equal(git(repo, ["rev-parse", "HEAD"]), mainHeadBefore);
    git(repo, ["checkout", "--", "README.md"]);

    // 3. F31: refuse commitVerifiedChanges on detached HEAD
    git(repo, ["checkout", "--detach", "HEAD"]);
    const detachedHeadBefore = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# dirty on detached\n", "utf8");
    const onDetached = commitVerifiedChanges(repo, ["README.md"], "should fail detached");
    assert.equal(onDetached.ok, false);
    assert.equal(onDetached.committed, false);
    assert.match(onDetached.error, /detached|HEAD|feature branch/i);
    assert.equal(git(repo, ["rev-parse", "HEAD"]), detachedHeadBefore);
    git(repo, ["checkout", "--", "README.md"]);

    // 4. F31: refuse commitVerifiedChanges on configured baseBranch (develop)
    git(repo, ["checkout", "-b", "develop"]);
    const devHeadBefore = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# dirty on develop\n", "utf8");
    const onDev = commitVerifiedChanges(repo, ["README.md"], "should fail on develop", {
      cliOverrides: { baseBranch: "develop" },
    });
    assert.equal(onDev.ok, false);
    assert.equal(onDev.committed, false);
    assert.match(onDev.error, /develop|protected|feature branch/i);
    assert.equal(git(repo, ["rev-parse", "HEAD"]), devHeadBefore);
  });
});

test("F32 (Round 3): on POSIX, literal backslash filename 'src\\demo.mjs' is NOT rewritten to 'src/demo.mjs', fails allowlist, and is scanned for secrets", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX literal backslash filename test");
    return;
  }
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const fakeAws = "AKIA" + "IOSFODNN7EXAMPLE";
    const literalName = "src\\demo.mjs";
    fs.writeFileSync(path.join(repo, literalName), `export const key = "${fakeAws}";\n`, "utf8");

    const res = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(res.ok, false);
    assert.ok(
      res.unlistedPaths.includes(literalName),
      `expected "${literalName}" in unlistedPaths, got ${JSON.stringify(res.unlistedPaths)}`
    );
    assert.ok(
      res.secretFindings.some((f) => f.type === "AWS Access Key" && f.file === literalName),
      `expected AWS Access Key finding in "${literalName}", got ${JSON.stringify(res.secretFindings)}`
    );
    assert.equal(res.errors.join("\n").includes(fakeAws), false, "raw AWS key must never leak");
  });
});

test("F33: commitVerifiedChanges handles replacing directory src/dir/x.mjs with regular file src/dir without ENOTDIR or index conflict", () => {
  makeTempRepo((repo) => {
    fs.mkdirSync(path.join(repo, "src", "dir"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "dir", "x.mjs"), "export const x = 1;\n", "utf8");
    git(repo, ["add", "src"]);
    git(repo, ["commit", "-m", "seed src/dir/x.mjs"]);

    // Replace directory src/dir (containing tracked x.mjs) with regular file src/dir
    fs.rmSync(path.join(repo, "src", "dir"), { recursive: true, force: true });
    fs.writeFileSync(path.join(repo, "src", "dir"), "export const dirAsFile = true;\n", "utf8");

    const commitRes = commitVerifiedChanges(
      repo,
      ["src/dir/x.mjs", "src/dir"],
      "test: replace dir with regular file"
    );
    assert.equal(commitRes.ok, true, commitRes.error);
    assert.equal(commitRes.committed, true);
    assert.equal(git(repo, ["status", "--porcelain"]), "");
    assert.equal(fs.lstatSync(path.join(repo, "src", "dir")).isFile(), true);
    assert.equal(
      fs.readFileSync(path.join(repo, "src", "dir"), "utf8"),
      "export const dirAsFile = true;\n"
    );
  });
});

test("docs/LESSONS.md 3-part evidence format passes with 0 lessons warnings", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "docs", "LESSONS.md"),
      "- 2026-12-24: <cue> → <lesson> (evidence: lib/gate.mjs:42)\n",
      "utf8"
    );
    const res = validateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    const lessonWarnings = res.warnings.filter((w) => /LESSONS\.md/i.test(w));
    assert.deepEqual(lessonWarnings, []);
  });
});

test("docs/LESSONS.md vague bullet emits non-breaking warning", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "docs", "LESSONS.md"),
      "- 2026-12-24: be more careful with git\n",
      "utf8"
    );
    const res = validateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    const lessonWarnings = res.warnings.filter((w) => /LESSONS\.md/i.test(w));
    assert.equal(lessonWarnings.length, 1);
    assert.match(lessonWarnings[0], /3-part evidence format/i);
  });
});

test("AGENTS.md <= 60 lines emits 0 AGENTS.md bloat warnings", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const concise = Array.from({ length: 40 }, (_, i) => `- Rule ${i + 1}`).join("\n") + "\n";
    fs.writeFileSync(path.join(repo, "AGENTS.md"), concise, "utf8");
    const res = validateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    assert.equal(res.metrics.agentsLines, 40);
    assert.ok(res.metrics.agentsBytes > 0);
    assert.deepEqual(
      res.warnings.filter((w) => /AGENTS\.md/i.test(w)),
      []
    );
  });
});

test("AGENTS.md > 80 lines or > 8 KB still passes gate spec with non-breaking warning", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    const bloated = Array.from({ length: 85 }, (_, i) => `- Rule ${i + 1}`).join("\n") + "\n";
    fs.writeFileSync(path.join(repo, "AGENTS.md"), bloated, "utf8");
    const res = runGateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    assert.equal(res.metrics.agentsLines, 85);
    const agentsWarnings = res.warnings.filter((w) => /AGENTS\.md/i.test(w));
    assert.equal(agentsWarnings.length, 1);
    assert.match(agentsWarnings[0], /AGENTS\.md/);
    assert.match(agentsWarnings[0], /60 lines/);
  });
});

test("docs/LESSONS.md duplicate cues (case/whitespace/date/tag/arrow variants) emit non-breaking ratchet warning", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "docs", "LESSONS.md"),
      [
        "- [2026-12-24] Auth Retry -> add idempotency key (evidence: lib/auth.mjs:10)",
        "* 2026-12-29:   auth   retry → reuse existing token (evidence: lib/auth.mjs:42)",
        "1. [2026-12-29] [api]  AUTH RETRY -> check backoff (evidence: lib/auth.mjs:88)",
        "- [2026-12-29] -> empty cue ignored (evidence: lib/gate.mjs:1)",
        "- -> another empty cue ignored (evidence: lib/gate.mjs:2)",
        "- 2026-12-29: -> date-only empty cue ignored (evidence: lib/gate.mjs:3)",
      ].join("\n") + "\n",
      "utf8"
    );

    const res = runGateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    const dupWarnings = res.warnings.filter((w) => /repeated lesson cue/i.test(w));
    assert.equal(dupWarnings.length, 2, `expected 2 duplicate warnings, got: ${JSON.stringify(res.warnings)}`);
    for (const w of dupWarnings) {
      assert.match(w, /"auth retry"/i);
      assert.match(w, /2nd\+ hit/i);
      assert.match(w, /graduate/i);
      assert.match(w, /delete the prose line/i);
    }

    // Verify CLI gate spec still exits 0 with warning included in JSON output
    const cli = spawnSync(
      process.execPath,
      [CLI_PATH, "gate", "spec", "--repo", repo, "--spec", specRel, "--json"],
      { encoding: "utf8" }
    );
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.ok, true);
    assert.ok(parsed.warnings.some((w) => /repeated lesson cue/i.test(w)));
  });
});

test("docs/LESSONS.md distinct cues produce zero duplicate-cue warnings", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-24-demo/SPEC.md", VALID_SPEC);
    fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
    fs.writeFileSync(
      path.join(repo, "docs", "LESSONS.md"),
      [
        "- 2026-12-24: Auth Retry → add idempotency key (evidence: lib/auth.mjs:10)",
        "- [2026-12-29] Cache Key -> include tenant id (evidence: lib/cache.mjs:22)",
        "1. [2026-12-29] Migration Order → expand before contract (evidence: db/001.sql:1)",
      ].join("\n") + "\n",
      "utf8"
    );

    const res = runGateSpec(repo, specRel);
    assert.equal(res.ok, true, res.errors.join("\n"));
    const dupWarnings = res.warnings.filter((w) => /repeated lesson cue/i.test(w));
    assert.deepEqual(dupWarnings, []);
  });
});

test("v3.2.0 gate spec: Design Council header emits non-breaking warning when absent and passes cleanly when valid", () => {
  makeTempRepo((repo) => {
    // Missing Design Council header on feature spec -> ok: true + non-breaking warning
    const noCouncilRel = writeSpec(repo, "docs/specs/2026-12-30-no-council/SPEC.md", VALID_SPEC);
    const warnRes = runGateSpec(repo, noCouncilRel);
    assert.equal(warnRes.ok, true, warnRes.errors.join("\n"));
    assert.ok(
      warnRes.warnings.some((w) => /missing a 'Design Council:' header/i.test(w)),
      `expected Design Council warning, got: ${JSON.stringify(warnRes.warnings)}`
    );

    // Design Council: converged (...) -> no warning
    const convSpec = VALID_SPEC.replace(
      "**Grill Status:** Completed (3 questions answered)",
      "**Grill Status:** Completed (3 questions answered)\n**Design Council:** converged (2 rounds, Neon high + Opus high)"
    );
    const convRel = writeSpec(repo, "docs/specs/2026-12-30-conv/SPEC.md", convSpec);
    const convRes = runGateSpec(repo, convRel);
    assert.equal(convRes.ok, true, convRes.errors.join("\n"));
    assert.ok(convRes.warnings.every((w) => !/Design Council/i.test(w)));
    assert.equal(convRes.designCouncil.status, "converged");

    // Design Council: skipped (reason) -> no warning
    const skipSpec = VALID_SPEC.replace(
      "**Grill Status:** Completed (3 questions answered)",
      "**Grill Status:** Completed (3 questions answered)\nDesign Council: skipped (trivial single-file chore)"
    );
    const skipRel = writeSpec(repo, "docs/specs/2026-12-30-skip/SPEC.md", skipSpec);
    const skipRes = runGateSpec(repo, skipRel);
    assert.equal(skipRes.ok, true, skipRes.errors.join("\n"));
    assert.ok(skipRes.warnings.every((w) => !/Design Council/i.test(w)));
    assert.equal(skipRes.designCouncil.status, "skipped");

    // Grill Status: Skipped (trivial mechanical chore) -> auto-inherits skip, no warning
    const choreSpec = VALID_SPEC.replace(
      "**Grill Status:** Completed (3 questions answered)",
      "**Grill Status:** Skipped (trivial mechanical chore)"
    );
    const choreRel = writeSpec(repo, "docs/specs/2026-12-30-chore/SPEC.md", choreSpec);
    const choreRes = runGateSpec(repo, choreRel);
    assert.equal(choreRes.ok, true, choreRes.errors.join("\n"));
    assert.ok(choreRes.warnings.every((w) => !/Design Council/i.test(w)));

    // Bare Design Council: skipped (no reason) -> hard error
    const badSkipSpec = VALID_SPEC.replace(
      "**Grill Status:** Completed (3 questions answered)",
      "**Grill Status:** Completed (3 questions answered)\nDesign Council: skipped"
    );
    const badSkipRel = writeSpec(repo, "docs/specs/2026-12-30-bad-skip/SPEC.md", badSkipSpec);
    const badSkipRes = runGateSpec(repo, badSkipRel);
    assert.equal(badSkipRes.ok, false);
    assert.ok(badSkipRes.errors.some((e) => /requires a non-empty reason/i.test(e)));
  });
});

test("F16 (audit): Design Council header handles backticks, nested parens, dash suffixes, and empty value consistently", () => {
  makeTempRepo((repo) => {
    const variants = [
      ["backticks", "**Design Council:** `converged (2 rounds)`"],
      ["nested-parens", "Design Council: converged (2 rounds (Neon + Opus))"],
      ["em-dash", "Design Council: converged — 2 rounds"],
      ["hyphen", "Design Council: converged - 2 rounds"],
      ["skip-dash", "Design Council: skipped — trivial single-file chore"],
    ];
    for (const [slug, header] of variants) {
      const spec = VALID_SPEC.replace(
        "**Grill Status:** Completed (3 questions answered)",
        `**Grill Status:** Completed (3 questions answered)\n${header}`
      );
      const rel = writeSpec(repo, `docs/specs/2026-12-30-f16-${slug}/SPEC.md`, spec);
      const res = runGateSpec(repo, rel);
      assert.equal(res.ok, true, `${slug} failed: ${res.errors.join("; ")}`);
      assert.ok(res.warnings.every((w) => !/Design Council/i.test(w)), `${slug} unexpected warning: ${res.warnings}`);
    }

    // Empty "Design Council:" and "Design Council:   " behave identically (fail consistently)
    for (const [slug, header] of [["empty", "Design Council:"], ["spaces", "Design Council:   "]]) {
      const spec = VALID_SPEC.replace(
        "**Grill Status:** Completed (3 questions answered)",
        `**Grill Status:** Completed (3 questions answered)\n${header}`
      );
      const rel = writeSpec(repo, `docs/specs/2026-12-30-f16-${slug}/SPEC.md`, spec);
      const res = runGateSpec(repo, rel);
      assert.equal(res.ok, false, `${slug} must fail consistently`);
    }
  });
});

test("F17 (R2 audit): REVIEW.md strips 4-space-indented fenced code blocks in both directions", () => {
  makeTempRepo((repo) => {
    // Direction A: 4-space-indented fenced VERDICT: PASS + "Review not finished." must FAIL CLOSED
    const fakePassReview = path.join(repo, "REVIEW.md");
    fs.writeFileSync(
      fakePassReview,
      "- Example template:\n\n    ```md\n    VERDICT: PASS\n    ```\n\nReview not finished.\n",
      "utf8"
    );
    const badRes = parseReviewFile(fakePassReview);
    assert.equal(badRes.ok, false, "F17a: 4-space-indented fenced PASS must NOT pass");
    assert.equal(badRes.hasPassVerdict, false);

    // Direction B: real VERDICT: PASS + 4-space-indented fenced example VERDICT: REJECT must PASS
    fs.writeFileSync(
      fakePassReview,
      "VERDICT: PASS\n\n- Example rejected block:\n\n    ```md\n    VERDICT: REJECT\n    ```\n",
      "utf8"
    );
    const goodRes = parseReviewFile(fakePassReview);
    assert.equal(goodRes.ok, true, `F17b: real PASS with indented fenced REJECT must pass: ${goodRes.parseError}`);
    assert.equal(goodRes.verdict, "PASS");
  });
});

test("v3.2.2 archiveDecisions: oldest-first >20KB multi-month + multi-line bullets + code fence is lossless and idempotent", () => {
  makeTempRepo((repo) => {
    const preamble = [
      "# DECISIONS.md",
      "",
      "<!-- keep -->",
      "Durable architectural decisions for this repo.",
      "",
    ].join("\n");

    const entries = [];
    for (let i = 0; i < 60; i++) {
      const month = i < 20 ? "2026-10" : i < 40 ? "2026-11" : "2026-12";
      const day = String((i % 20) + 1).padStart(2, "0");
      const pad = `detail_${i}_` + "x".repeat(310);
      if (i % 5 === 0) {
        entries.push(
          [
            `- ${month}-${day}: Decision ${i} multi-line — rationale ${i}`,
            `  - sub-bullet ${pad}`,
            "  ```js",
            `  const d = ${i};`,
            "  ```",
          ].join("\n")
        );
      } else {
        entries.push(`- ${month}-${day}: Decision ${i} — ${pad}`);
      }
    }
    const original = preamble + entries.join("\n") + "\n";
    const decPath = path.join(repo, "DECISIONS.md");
    fs.writeFileSync(decPath, original, "utf8");
    const beforeBytes = Buffer.byteLength(original, "utf8");
    assert.ok(beforeBytes > 20 * 1024, `expected >20KB fixture, got ${beforeBytes}`);

    const res = archiveDecisions({ repoDir: repo });
    assert.equal(res.ok, true, res.error || res.warnings.join("\n"));
    assert.equal(res.changed, true);
    assert.equal(res.dryRun, false);
    assert.equal(res.beforeBytes, beforeBytes);
    assert.ok(res.afterBytes <= 15 * 1024, `expected <=15KB after archive, got ${res.afterBytes}`);
    assert.equal(res.totalEntries, 60);
    assert.equal(res.keptEntries + res.archivedCount, 60);
    assert.ok(res.keptEntries <= 40 && res.keptEntries >= 5);
    assert.ok(res.archiveFiles.length >= 1);

    const activeText = fs.readFileSync(decPath, "utf8");
    assert.ok(activeText.startsWith(preamble), "preamble must be preserved verbatim");

    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const combinedArchive = fs
      .readdirSync(archiveDir)
      .sort()
      .map((f) => fs.readFileSync(path.join(archiveDir, f), "utf8"))
      .join("\n");

    // 100% lossless: every single entry text appears verbatim in either active DECISIONS.md or archive.
    for (const entry of entries) {
      const inActive = activeText.includes(entry);
      const inArchive = combinedArchive.includes(entry);
      assert.ok(inActive || inArchive, `entry lost: ${entry.slice(0, 60)}`);
      assert.ok(!(inActive && inArchive), `entry duplicated: ${entry.slice(0, 60)}`);
    }

    // Oldest entries went to 2026-10.md; newest remained in DECISIONS.md.
    const octText = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.match(octText, /^# DECISIONS Archive — 2026-10\n/);
    assert.ok(octText.includes("Decision 0 multi-line"));
    assert.ok(activeText.includes("Decision 59"));

    // Idempotent second run makes zero changes and writes no duplicates.
    const second = archiveDecisions({ repoDir: repo });
    assert.equal(second.ok, true);
    assert.equal(second.changed, false);
    assert.equal(second.archivedCount, 0);
    assert.equal(second.afterBytes, res.afterBytes);
    assert.equal(fs.readFileSync(decPath, "utf8"), activeText);
  });
});

test("v3.2.2 archiveDecisions: newest-first archives from bottom while keeping newest at top", () => {
  makeTempRepo((repo) => {
    const header = "# DECISIONS.md\n\nNewest first log.\n\n";
    const entries = [];
    for (let i = 49; i >= 0; i--) {
      const month = i >= 30 ? "2026-12" : i >= 15 ? "2026-11" : "2026-10";
      const day = String((i % 15) + 1).padStart(2, "0");
      entries.push(`- **${month}-${day}**: Entry ${i} — ` + "y".repeat(420));
    }
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), header + entries.join("\n") + "\n", "utf8");

    const res = archiveDecisions({ repoDir: repo });
    assert.equal(res.ok, true);
    assert.equal(res.changed, true);
    assert.ok(res.afterBytes <= 15 * 1024);

    const active = fs.readFileSync(path.join(repo, "DECISIONS.md"), "utf8");
    assert.ok(active.includes("Entry 49"));
    assert.ok(active.indexOf("Entry 49") < active.indexOf("Entry 48"));
    assert.equal(active.includes("Entry 0 —"), false);

    const oct = fs.readFileSync(path.join(repo, "docs", "decisions-archive", "2026-10.md"), "utf8");
    assert.ok(oct.includes("Entry 0 —"));
    assert.ok(oct.includes("Entry 1 —"));
  });
});

test("v3.2.2 archiveDecisions: heading-based sections, undated.md, and single wrapper heading", () => {
  makeTempRepo((repo) => {
    const sections = [
      "# DECISIONS.md\n\nHeading-based log.\n",
      "## Initial ESM Choice\nUndated rationale " + "u".repeat(300) + "\n",
      "## 2026-10-03 — Storage Engine\nUse SQLite. " + "s".repeat(300) + "\n",
      "## 2026-11-12 — Auth Flow\nUse OAuth2. " + "a".repeat(300) + "\n",
      "## 2026-12-20 — Logging\nStructured JSON. " + "l".repeat(300) + "\n",
    ];
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), sections.join("\n"), "utf8");

    const res = archiveDecisions({ repoDir: repo, maxBytes: 1200, keepEntries: 2, minKeep: 1 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.changed, true);

    const undatedPath = path.join(repo, "docs", "decisions-archive", "undated.md");
    assert.equal(fs.existsSync(undatedPath), true);
    assert.ok(fs.readFileSync(undatedPath, "utf8").includes("## Initial ESM Choice"));
    assert.ok(
      fs
        .readFileSync(path.join(repo, "docs", "decisions-archive", "2026-10.md"), "utf8")
        .includes("## 2026-10-03 — Storage Engine")
    );
    const active = fs.readFileSync(path.join(repo, "DECISIONS.md"), "utf8");
    assert.ok(active.includes("## 2026-12-20 — Logging"));

    // Single wrapper heading with bullet entries underneath
    const wrapped = [
      "# DECISIONS.md",
      "",
      "## Active Decisions",
      "- 2026-10-01: Old A — " + "a".repeat(200),
      "- 2026-10-02: Old B — " + "b".repeat(200),
      "- 2026-12-01: New C — " + "c".repeat(200),
      "- 2026-12-02: New D — " + "d".repeat(200),
      "",
    ].join("\n");
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), wrapped, "utf8");
    const wrappedRes = archiveDecisions({ repoDir: repo, maxBytes: 600, keepEntries: 2, minKeep: 1 });
    assert.equal(wrappedRes.ok, true);
    assert.equal(wrappedRes.changed, true);
    assert.equal(wrappedRes.totalEntries, 4);
    assert.equal(wrappedRes.keptEntries, 2);
    const wrappedActive = fs.readFileSync(path.join(repo, "DECISIONS.md"), "utf8");
    assert.ok(wrappedActive.includes("## Active Decisions"));
    assert.ok(wrappedActive.includes("New C"));
    assert.ok(wrappedActive.includes("New D"));
  });
});

test("v3.2.2 archiveDecisions: dry-run makes zero changes, missing returns noop, giant entry keeps 1 + warns, dedupe avoids prefix collision", () => {
  makeTempRepo((repo) => {
    // Missing DECISIONS.md
    const missing = archiveDecisions({ repoDir: repo });
    assert.equal(missing.ok, true);
    assert.equal(missing.changed, false);
    assert.equal(missing.reason, "missing");

    // Dry-run makes zero disk changes
    const decPath = path.join(repo, "DECISIONS.md");
    const body =
      "# DECISIONS.md\n\n" +
      Array.from({ length: 12 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, "0")}: Item ${i} — ${"z".repeat(1600)}`).join("\n") +
      "\n";
    fs.writeFileSync(decPath, body, "utf8");

    const dry = archiveDecisions({ repoDir: repo, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.changed, true);
    assert.ok(dry.archivedCount > 0);
    assert.equal(fs.existsSync(path.join(repo, "docs", "decisions-archive")), false);
    assert.equal(fs.readFileSync(decPath, "utf8"), body);

    // Single giant entry (> 20 KB) keeps at least 1 newest entry and warns
    const giant =
      "# DECISIONS.md\n\n" +
      "- 2026-10-01: Old small entry\n" +
      `- 2026-12-20: Giant entry — ${"G".repeat(22 * 1024)}\n`;
    fs.writeFileSync(decPath, giant, "utf8");
    const giantRes = archiveDecisions({ repoDir: repo });
    assert.equal(giantRes.ok, true);
    assert.equal(giantRes.changed, true);
    assert.equal(giantRes.keptEntries, 1);
    assert.equal(giantRes.archivedCount, 1);
    assert.ok(giantRes.warnings.some((w) => /single|huge|exceed/i.test(w)));
    assert.ok(fs.readFileSync(decPath, "utf8").includes("Giant entry"));

    // Dedupe on re-run never duplicates exact line AND never swallows prefix variant
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    fs.writeFileSync(
      path.join(archiveDir, "2026-10.md"),
      "# DECISIONS Archive — 2026-10\n\n- 2026-10-01: Foo bar\n",
      "utf8"
    );
    fs.writeFileSync(
      decPath,
      "# DECISIONS.md\n\n- 2026-10-01: Foo\n- 2026-10-01: Foo bar\n- 2026-12-01: Keep 1\n- 2026-12-02: Keep 2\n",
      "utf8"
    );
    const dedupeRes = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(dedupeRes.ok, true);
    const octAfter = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.equal((octAfter.match(/^- 2026-10-01: Foo bar$/gm) || []).length, 1);
    assert.equal((octAfter.match(/^- 2026-10-01: Foo$/gm) || []).length, 1);
  });
});

test("v3.2.2 archiveDecisions: symlink and path traversal guards fail closed", () => {
  makeTempRepo((repo) => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-outside-"));
    try {
      const decPath = path.join(repo, "DECISIONS.md");
      fs.writeFileSync(
        decPath,
        "# DECISIONS.md\n\n" +
          Array.from({ length: 10 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, "0")}: X${i} — ${"q".repeat(1800)}`).join("\n") +
          "\n",
        "utf8"
      );

      // Path traversal archiveDir
      const trav = archiveDecisions({ repoDir: repo, archiveDir: "../outside" });
      assert.equal(trav.ok, false);
      assert.match(trav.error || "", /escape|inside|traversal/i);

      // Symlinked archiveDir
      fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
      fs.symlinkSync(outsideDir, path.join(repo, "docs", "decisions-archive"));
      const symDir = archiveDecisions({ repoDir: repo });
      assert.equal(symDir.ok, false);
      assert.match(symDir.error || "", /symlink/i);
      fs.unlinkSync(path.join(repo, "docs", "decisions-archive"));

      // Symlinked target archive file
      fs.mkdirSync(path.join(repo, "docs", "decisions-archive"), { recursive: true });
      const outsideFile = path.join(outsideDir, "2026-11.md");
      fs.writeFileSync(outsideFile, "do not touch\n", "utf8");
      fs.symlinkSync(outsideFile, path.join(repo, "docs", "decisions-archive", "2026-11.md"));
      const symFile = archiveDecisions({ repoDir: repo });
      assert.equal(symFile.ok, false);
      assert.match(symFile.error || "", /symlink/i);
      assert.equal(fs.readFileSync(outsideFile, "utf8"), "do not touch\n");
      fs.unlinkSync(path.join(repo, "docs", "decisions-archive", "2026-11.md"));

      // Symlinked DECISIONS.md
      fs.unlinkSync(decPath);
      const outsideDec = path.join(outsideDir, "DECISIONS.md");
      fs.writeFileSync(outsideDec, "# DECISIONS.md\n\n- 2026-11-01: keep\n", "utf8");
      fs.symlinkSync(outsideDec, decPath);
      const symDec = archiveDecisions({ repoDir: repo });
      assert.equal(symDec.ok, false);
      assert.match(symDec.error || "", /symlink/i);
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

test("v3.2.2 gate spec: fails with archive-decisions hint when >20KB, passes when --auto-archive is passed", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-31-demo/SPEC.md", VALID_SPEC);
    const oversized =
      "# DECISIONS.md\n\n" +
      Array.from({ length: 45 }, (_, i) => {
        const month = i < 20 ? "2026-10" : "2026-11";
        const day = String((i % 20) + 1).padStart(2, "0");
        return `- ${month}-${day}: Entry ${i} — ${"d".repeat(500)}`;
      }).join("\n") +
      "\n";
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), oversized, "utf8");

    // Plain gate spec fails closed with exact CLI hint
    const failRes = runGateSpec(repo, specRel);
    assert.equal(failRes.ok, false);
    assert.ok(
      failRes.errors.some((e) => e.includes("Run: neonskill gate archive-decisions")),
      `expected exact archive hint, got: ${JSON.stringify(failRes.errors)}`
    );

    // gate spec --auto-archive rotates DECISIONS.md and passes
    const autoRes = runGateSpec(repo, specRel, { autoArchive: true });
    assert.equal(autoRes.ok, true, autoRes.errors.join("\n"));
    assert.equal(autoRes.autoArchive?.changed, true);
    assert.ok(autoRes.autoArchive?.afterBytes <= 15 * 1024);
  });
});

test("F1 (Carbon audit): bare CR inline and CR-only files preserve 100% of characters", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // 1. Inline bare \r inside a bullet
    const inlineText =
      "# DECISIONS.md\n\n" +
      "- 2026-10-01: Alpha\rcontinued inline text\n" +
      "- 2026-10-02: Beta\n" +
      "- 2026-12-01: Gamma\n" +
      "- 2026-12-02: Delta\n";
    fs.writeFileSync(decPath, inlineText, "utf8");
    const r1 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r1.ok, true, r1.error || "");
    assert.equal(r1.changed, true);
    const oct1 = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct1.includes("Alpha\rcontinued inline text"), "inline bare CR must be preserved verbatim");
    assert.ok(oct1.includes("- 2026-10-02: Beta"));

    // 2. \r-only delimited file
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const crOnly =
      "# DECISIONS.md\r\r" +
      "- 2026-10-05: OldCR1\r" +
      "- 2026-10-06: OldCR2\r" +
      "- 2026-12-05: NewCR1\r" +
      "- 2026-12-06: NewCR2\r";
    fs.writeFileSync(decPath, crOnly, "utf8");
    const r2 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r2.ok, true, r2.error || "");
    assert.equal(r2.totalEntries, 4);
    assert.equal(r2.keptEntries, 2);
    const active2 = fs.readFileSync(decPath, "utf8");
    const oct2 = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct2.includes("OldCR1\r"));
    assert.ok(oct2.includes("OldCR2"));
    assert.ok(active2.includes("NewCR1\r"));
    assert.ok(active2.includes("NewCR2"));
    assert.equal(active2.includes("OldCR1"), false);
  });
});

test("F2 (Carbon audit): all 4 mixed heading/wrapper/category/month layouts rotate cleanly without shredding", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // Layout 1: ## Decision Log wrapper + ### 2026-... ADR sections containing - sub-bullets
    const adrDoc = [
      "# DECISIONS.md",
      "",
      "## Decision Log",
      "",
      "### 2026-10-01 — ADR One",
      "- Context: legacy service",
      "- Decision: migrate to ESM",
      "",
      "### 2026-10-15 — ADR Two",
      "- Context: slow builds",
      "- Decision: cache outputs",
      "",
      "### 2026-12-01 — ADR Three",
      "- Context: token bloat",
      "- Decision: rotate decisions",
      "",
    ].join("\n") + "\n";
    fs.writeFileSync(decPath, adrDoc, "utf8");
    const r1 = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(r1.ok, true, r1.error || "");
    assert.equal(r1.totalEntries, 3);
    assert.equal(r1.keptEntries, 1);
    const active1 = fs.readFileSync(decPath, "utf8");
    assert.ok(active1.includes("## Decision Log"));
    assert.ok(active1.includes("### 2026-12-01 — ADR Three"));
    assert.ok(active1.includes("- Decision: rotate decisions"));
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false, "ADR sub-bullets must never shred into undated.md");
    const oct1 = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct1.includes("### 2026-10-01 — ADR One"));
    assert.ok(oct1.includes("- Decision: migrate to ESM"));

    // Layout 2: Single dated ## 2026-12-01 — Title section containing - pros/cons bullets
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const singleDated = [
      "# DECISIONS.md",
      "",
      "## 2026-12-01 — Single Big Choice",
      "Rationale paragraph.",
      "- Pro: fast",
      "- Con: complex",
      "- Tradeoff: " + "x".repeat(500),
      "",
    ].join("\n");
    fs.writeFileSync(decPath, singleDated, "utf8");
    const r2 = archiveDecisions({ repoDir: repo, maxBytes: 200 });
    assert.equal(r2.ok, true, r2.error || "");
    assert.equal(r2.totalEntries, 1);
    assert.equal(r2.keptEntries, 1);
    assert.equal(r2.archivedCount, 0);
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false, "single dated section must never shred pros/cons into undated.md");
    assert.equal(fs.readFileSync(decPath, "utf8"), singleDated);

    // Layout 3: Category headings (## Architecture, ## Security) above dated bullets
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const catDoc = [
      "# DECISIONS.md",
      "",
      "## Architecture",
      "- 2026-10-01: Old arch 1",
      "- 2026-10-02: Old arch 2",
      "- 2026-12-05: New arch 1",
      "",
      "## Security",
      "- 2026-10-03: Old sec 1",
      "- 2026-11-10: Mid sec 1",
      "- 2026-12-06: New sec 1",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, catDoc, "utf8");
    const r3 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r3.ok, true, r3.error || "");
    assert.equal(r3.totalEntries, 6);
    assert.equal(r3.keptEntries, 2);
    const active3 = fs.readFileSync(decPath, "utf8");
    assert.ok(active3.includes("## Architecture"));
    assert.ok(active3.includes("New arch 1"));
    assert.ok(active3.includes("## Security"));
    assert.ok(active3.includes("New sec 1"));
    assert.equal(active3.includes("Old arch 1"), false);
    assert.equal(active3.includes("Old sec 1"), false);
    assert.equal(active3.includes("Mid sec 1"), false);
    const oct3 = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct3.includes("Old arch 1"));
    assert.ok(oct3.includes("Old sec 1"));
    assert.equal(oct3.includes("## Security"), false, "category heading must never bleed into bullet entry");

    // Layout 3b: Empty category heading dropped cleanly when all its bullets are archived
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const emptyCatDoc = [
      "# DECISIONS.md",
      "",
      "## Legacy",
      "- 2026-10-01: Old leg 1",
      "- 2026-10-02: Old leg 2",
      "",
      "## Current",
      "- 2026-12-01: New cur 1",
      "- 2026-12-02: New cur 2",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, emptyCatDoc, "utf8");
    const r3b = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r3b.ok, true);
    const active3b = fs.readFileSync(decPath, "utf8");
    assert.equal(active3b.includes("## Legacy"), false, "empty container heading must be omitted");
    assert.ok(active3b.includes("## Current"));

    // Layout 4: Month headings (## 2026-10, ## 2026-12) above >20KB dated bullets
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const specRel = writeSpec(repo, "docs/specs/2026-12-31-f2/SPEC.md", VALID_SPEC);
    const octBullets = Array.from({ length: 20 }, (_, i) =>
      `- 2026-10-${String(i + 1).padStart(2, "0")}: Oct decision ${i} — ${"o".repeat(520)}`
    );
    const decBullets = Array.from({ length: 30 }, (_, i) =>
      `- 2026-12-${String(i + 1).padStart(2, "0")}: Dec decision ${i} — ${"d".repeat(520)}`
    );
    const monthDoc =
      "# DECISIONS.md\n\n## 2026-10\n" +
      octBullets.join("\n") +
      "\n\n## 2026-12\n" +
      decBullets.join("\n") +
      "\n";
    fs.writeFileSync(decPath, monthDoc, "utf8");
    const r4 = runGateSpec(repo, specRel, { autoArchive: true });
    assert.equal(r4.ok, true, r4.errors.join("\n"));
    assert.ok(r4.autoArchive.afterBytes <= 15 * 1024, `expected <=15KB, got ${r4.autoArchive.afterBytes}`);
    const active4 = fs.readFileSync(decPath, "utf8");
    assert.equal(active4.includes("## 2026-10"), false, "emptied month heading should be dropped");
    assert.ok(active4.includes("## 2026-12"));
    assert.ok(active4.includes("Dec decision 29"));
    assert.equal(
      fs.existsSync(path.join(archiveDir, "2026-10.md")),
      true,
      "2026-10 archive must exist"
    );
  });
});

test("F3 (Carbon audit): dedupe ignores matching lines inside fenced code blocks in archive files", () => {
  makeTempRepo((repo) => {
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    fs.mkdirSync(archiveDir, { recursive: true });
    fs.writeFileSync(
      path.join(archiveDir, "2026-10.md"),
      [
        "# DECISIONS Archive — 2026-10",
        "",
        "- 2026-10-01: Example wrapper note",
        "  ```md",
        "  - 2026-10-01: Use SQLite for local state",
        "  ```",
        "```md",
        "- 2026-10-01: Use SQLite for local state",
        "```",
        "",
      ].join("\n"),
      "utf8"
    );

    const targetEntry = "- 2026-10-01: Use SQLite for local state";
    fs.writeFileSync(
      path.join(repo, "DECISIONS.md"),
      `# DECISIONS.md\n\n${targetEntry}\n- 2026-12-01: Keep 1\n- 2026-12-02: Keep 2\n`,
      "utf8"
    );
    const res = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(res.ok, true, res.error || "");
    const octAfter = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    const topLevelMatches = octAfter.match(/^- 2026-10-01: Use SQLite for local state$/gm) || [];
    // One is inside the top-level fenced block, and the REAL entry MUST be appended outside it (total 2).
    assert.equal(topLevelMatches.length, 2, `expected real entry appended outside fence, got:\n${octAfter}`);
    assert.equal(res.archiveFiles[0].addedCount, 1);
  });
});

test("F5 (Carbon audit): docs/decisions-archive/*.md is always allowed in gate diff after auto-archive", () => {
  makeTempRepo((repo) => {
    const specRel = writeSpec(repo, "docs/specs/2026-12-31-f5/SPEC.md", VALID_SPEC);
    const oversized =
      "# DECISIONS.md\n\n" +
      Array.from({ length: 45 }, (_, i) => {
        const month = i < 25 ? "2026-10" : "2026-11";
        const day = String((i % 25) + 1).padStart(2, "0");
        return `- ${month}-${day}: Arch Entry ${i} — ${"a".repeat(480)}`;
      }).join("\n") +
      "\n";
    fs.writeFileSync(path.join(repo, "DECISIONS.md"), oversized, "utf8");

    const specRes = runGateSpec(repo, specRel, { autoArchive: true });
    assert.equal(specRes.ok, true, specRes.errors.join("\n"));
    assert.equal(specRes.autoArchive.changed, true);

    const diffRes = runGateDiff(repo, specRel, { noTest: true });
    assert.equal(diffRes.ok, true, `gate diff must allow docs/decisions-archive/*.md: ${diffRes.errors.join("\n")}`);
    assert.deepEqual(diffRes.unlistedPaths, []);
  });
});

test("F6 (Carbon audit): header-only date extraction, CVE-2024-05 rejection, YYYY-MM normalization, and majority order", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // 1. CVE-2024-05 must route to undated.md, and heading ## 2026-11 with body date 2026-03-12 must route to 2026-11.md
    const doc1 = [
      "# DECISIONS.md",
      "",
      "## Mitigate CVE-2024-05 in parser",
      "Patched vulnerability CVE-2024-05 strictly.",
      "",
      "## 2026-11 — Incident follow-up",
      "Retrospective for incident on 2026-03-12.",
      "",
      "## 2026-12 — Final note",
      "Keep active.",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc1, "utf8");
    const r1 = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(r1.ok, true, r1.error || "");
    assert.equal(fs.existsSync(path.join(archiveDir, "2024-05.md")), false, "CVE-2024-05 must NOT create 2024-05.md");
    assert.equal(fs.existsSync(path.join(archiveDir, "2026-03.md")), false, "body date 2026-03-12 must NOT override heading 2026-11");
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), true);
    assert.ok(fs.readFileSync(path.join(archiveDir, "undated.md"), "utf8").includes("CVE-2024-05"));
    assert.equal(fs.existsSync(path.join(archiveDir, "2026-11.md")), true);
    assert.ok(fs.readFileSync(path.join(archiveDir, "2026-11.md"), "utf8").includes("## 2026-11 — Incident follow-up"));

    // 2. Same-month YYYY-MM-01 vs YYYY-MM must NOT flip order to newest-first, and 2-endpoint outlier must NOT flip oldest-first log
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const doc2 = [
      "# DECISIONS.md",
      "",
      "- 2026-10-01: First",
      "- 2026-10: Second same month",
      "- 2026-11-01: Third",
      "- 2026-12-01: Fourth",
      "- 2026-09-01: Late backfill outlier",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc2, "utf8");
    const r2 = archiveDecisions({ repoDir: repo, keepEntries: 3, minKeep: 1 });
    assert.equal(r2.ok, true, r2.error || "");
    const active2 = fs.readFileSync(decPath, "utf8");
    // Majority adjacent pairs are ascending (oldest-first), so First & Second archive from top!
    assert.equal(active2.includes("First"), false, "oldest-first majority must archive from top");
    assert.ok(active2.includes("Third"));
    assert.ok(active2.includes("Fourth"));
  });
});

test("F7 (Carbon audit): inline triple-backtick code span does not open fence, and thematic breaks are ignored", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const doc = [
      "# DECISIONS.md",
      "",
      "- 2026-10-01: Inline fence test ```VERDICT: PASS``` stays closed",
      "- 2026-10-02: Second real bullet must still parse",
      "* * *",
      "- - -",
      "- 2026-12-01: Keep 1",
      "- 2026-12-02: Keep 2",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc, "utf8");
    const res = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.totalEntries, 4, "thematic breaks must NOT count as entries and inline backticks must NOT swallow bullets");
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false, "thematic breaks must NOT archive into undated.md");
    const oct = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct.includes("Second real bullet must still parse"));
  });
});

test("F8 (Carbon audit): explicit maxBytes rotates below default minKeep=5 down to 1 entry", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const doc =
      "# DECISIONS.md\n\n" +
      Array.from({ length: 6 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, "0")}: Item ${i} — ${"m".repeat(500)}`).join("\n") +
      "\n";
    fs.writeFileSync(decPath, doc, "utf8");

    const res = archiveDecisions({ repoDir: repo, maxBytes: 1000 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.changed, true);
    assert.ok(res.keptEntries < 5, `explicit maxBytes should allow rotating below default minKeep=5 (kept ${res.keptEntries})`);
    assert.ok(res.afterBytes <= 1000, `expected <=1000 bytes, got ${res.afterBytes}`);
  });
});

test("F9 (Carbon audit): archiveDecisions returns structured ok:false on write I/O failure and cleans tmp files", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    fs.writeFileSync(
      decPath,
      "# DECISIONS.md\n\n" +
        Array.from({ length: 6 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, "0")}: Item ${i} — ${"w".repeat(3000)}`).join("\n") +
        "\n",
      "utf8"
    );
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    fs.mkdirSync(archiveDir, { recursive: true });
    // Skip root-owned chmod test if running as root
    if (process.getuid && process.getuid() === 0) return;
    fs.chmodSync(archiveDir, 0o555);
    try {
      const res = archiveDecisions({ repoDir: repo });
      assert.equal(res.ok, false);
      assert.equal(res.changed, false);
      assert.match(res.error || "", /EACCES|EPERM|permission/i);
    } finally {
      fs.chmodSync(archiveDir, 0o755);
    }
    // No leftover .tmp-* files
    const leftovers = fs.readdirSync(archiveDir).filter((f) => f.includes(".tmp-"));
    assert.deepEqual(leftovers, []);
  });
});

test("F10 (Carbon R2): non-entry headings and trailing/intermediate prose sections are conserved losslessly", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // (a) bullet log + trailing ## Architecture References
    const docA = [
      "# DECISIONS.md",
      "",
      "- 2026-10-01: Old A1",
      "- 2026-10-02: Old A2",
      "- 2026-12-01: New A1",
      "",
      "## Architecture References",
      "See docs/architecture.md for diagrams.",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, docA, "utf8");
    const rA = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(rA.ok, true, rA.error || "");
    const activeA = fs.readFileSync(decPath, "utf8");
    assert.ok(activeA.includes("## Architecture References"), "trailing heading must survive");
    assert.ok(activeA.includes("See docs/architecture.md for diagrams."), "trailing prose must survive");
    assert.ok(activeA.includes("New A1"));
    assert.equal(activeA.includes("Old A1"), false);

    // (b) ### YYYY-MM-DD ADR log + trailing ## References
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const docB = [
      "# DECISIONS.md",
      "",
      "### 2026-10-01 — ADR One",
      "ADR one body.",
      "",
      "### 2026-12-01 — ADR Two",
      "ADR two body.",
      "",
      "## References",
      "- See docs/adr-guide.md",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, docB, "utf8");
    const rB = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(rB.ok, true, rB.error || "");
    const activeB = fs.readFileSync(decPath, "utf8");
    assert.ok(activeB.includes("## References"), "trailing ## References must survive");
    assert.ok(activeB.includes("- See docs/adr-guide.md"), "trailing reference bullet must survive");
    assert.ok(activeB.includes("### 2026-12-01 — ADR Two"));
    assert.equal(activeB.includes("### 2026-10-01 — ADR One"), false);

    // (c) ## Active Decisions + ### Security Notes prose + bullets
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const docC = [
      "# DECISIONS.md",
      "",
      "## Active Decisions",
      "",
      "### Security Notes",
      "Always validate inputs strictly before persisting.",
      "",
      "- 2026-10-01: Old sec bullet",
      "- 2026-12-01: New sec bullet",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, docC, "utf8");
    const rC = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(rC.ok, true, rC.error || "");
    const activeC = fs.readFileSync(decPath, "utf8");
    assert.ok(activeC.includes("## Active Decisions"), "parent ## Active Decisions must survive");
    assert.ok(activeC.includes("### Security Notes"), "intermediate ### Security Notes must survive");
    assert.ok(activeC.includes("Always validate inputs strictly before persisting."), "intermediate prose must survive");
    assert.ok(activeC.includes("New sec bullet"));
    assert.equal(activeC.includes("Old sec bullet"), false);
  });
});

test("F2 (Carbon R2): 2+ ## with ### subsections, single undated ## ADR, and leading bullet before ## + ###", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // 1. 2+ ## headings with ### subsections (never glue ### API onto last bullet of ### Database)
    const nestedDoc = [
      "# DECISIONS.md",
      "",
      "## Core",
      "### Database",
      "- 2026-10-01: Old DB 1",
      "- 2026-10-02: Old DB 2",
      "### API",
      "- 2026-12-01: New API 1",
      "- 2026-12-02: New API 2",
      "",
      "## Ops",
      "### Deploy",
      "- 2026-10-03: Old Deploy 1",
      "- 2026-10-04: Old Deploy 2",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, nestedDoc, "utf8");
    const r1 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r1.ok, true, r1.error || "");
    const active1 = fs.readFileSync(decPath, "utf8");
    assert.ok(active1.includes("## Core"), "parent ## Core with kept ### API must survive");
    assert.ok(active1.includes("### API"));
    assert.equal(active1.includes("### Database"), false, "emptied ### Database should be dropped");
    assert.equal(active1.includes("## Ops"), false, "emptied ## Ops should be dropped");
    assert.equal(active1.includes("### Deploy"), false, "emptied ### Deploy should be dropped");
    const oct1 = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.equal(oct1.includes("### API"), false, "### API must NEVER be glued onto ### Database bullet");
    assert.ok(oct1.includes("Old DB 2"));
    assert.ok(oct1.includes("Old Deploy 1"));

    // 2. Single undated ## ADR with prose + - Pro:/- Con: bullets stays 1 heading entry
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const undatedAdr = [
      "# DECISIONS.md",
      "",
      "## Core Database Architecture",
      "We chose PostgreSQL for transactional integrity across all services.",
      "- Pro: Strong ACID guarantees",
      "- Con: Requires connection pooling",
      "- Tradeoff: " + "t".repeat(500),
      "",
    ].join("\n");
    fs.writeFileSync(decPath, undatedAdr, "utf8");
    const r2 = archiveDecisions({ repoDir: repo, maxBytes: 200 });
    assert.equal(r2.ok, true, r2.error || "");
    assert.equal(r2.totalEntries, 1, "single undated ADR must be 1 heading entry, never shredded");
    assert.equal(r2.keptEntries, 1);
    assert.equal(r2.archivedCount, 0);
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false);
    assert.equal(fs.readFileSync(decPath, "utf8"), undatedAdr);

    // 3. Leading bullet before ## Decision Log + ### subsections never swallows ## Decision Log
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const leadingDoc = [
      "# DECISIONS.md",
      "",
      "- 2026-09-01: Legacy top bullet",
      "## Decision Log",
      "### Database",
      "- 2026-10-01: Old DB",
      "- 2026-12-01: New DB",
      "### API",
      "- 2026-10-02: Old API",
      "- 2026-12-02: New API",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, leadingDoc, "utf8");
    const r3 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r3.ok, true, r3.error || "");
    const active3 = fs.readFileSync(decPath, "utf8");
    assert.ok(active3.includes("## Decision Log"), "## Decision Log must NOT be swallowed by leading bullet");
    assert.ok(active3.includes("### Database"));
    assert.ok(active3.includes("### API"));
    assert.equal(active3.includes("Legacy top bullet"), false);
    const sepPath = path.join(archiveDir, "2026-09.md");
    assert.equal(fs.existsSync(sepPath), true);
    const sepText = fs.readFileSync(sepPath, "utf8");
    assert.ok(sepText.includes("Legacy top bullet"));
    assert.equal(sepText.includes("## Decision Log"), false, "archived leading bullet must NOT include ## Decision Log");
  });
});

test("F3 (Carbon R2): archive key extractor handles 1-entry undated heading in both directions", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const undatedPath = path.join(archiveDir, "undated.md");
    fs.mkdirSync(archiveDir, { recursive: true });

    // Direction 1: existing 1-entry undated heading must NOT suppress archiving a real top-level bullet
    const existingHeading = [
      "## Initial ESM Choice",
      "We chose ESM:",
      "- Zero CommonJS shims",
    ].join("\n");
    fs.writeFileSync(
      undatedPath,
      `# DECISIONS Archive — undated\n\n${existingHeading}\n`,
      "utf8"
    );
    fs.writeFileSync(
      decPath,
      "# DECISIONS.md\n\n- Zero CommonJS shims\n- 2026-12-01: Keep 1\n- 2026-12-02: Keep 2\n",
      "utf8"
    );
    const r1 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r1.ok, true, r1.error || "");
    assert.equal(r1.archiveFiles[0].addedCount, 1, "standalone bullet matching sub-bullet inside 1-entry heading MUST be appended");
    const undated1 = fs.readFileSync(undatedPath, "utf8");
    assert.equal(
      (undated1.match(/^- Zero CommonJS shims$/gm) || []).length,
      2,
      `expected both sub-bullet and standalone archived bullet:\n${undated1}`
    );

    // Direction 2: re-archiving the exact same 1-entry undated heading deduplicates cleanly
    fs.writeFileSync(
      undatedPath,
      `# DECISIONS Archive — undated\n\n${existingHeading}\n`,
      "utf8"
    );
    fs.writeFileSync(
      decPath,
      `# DECISIONS.md\n\n${existingHeading}\n\n## 2026-12-01 — Keep One\nBody 1\n\n## 2026-12-02 — Keep Two\nBody 2\n`,
      "utf8"
    );
    const r2 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r2.ok, true, r2.error || "");
    assert.equal(r2.archiveFiles[0].addedCount, 0, "exact 1-entry undated heading must deduplicate cleanly");
    const undated2 = fs.readFileSync(undatedPath, "utf8");
    assert.equal(
      (undated2.match(/^## Initial ESM Choice$/gm) || []).length,
      1,
      `must not duplicate heading:\n${undated2}`
    );
  });
});

test("F11a (Neon R3): ## Decision Log + dated ### ADRs + trailing ## References archives ADRs by month and keeps wrappers", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const doc = [
      "# DECISIONS.md",
      "",
      "## Decision Log",
      "",
      "### 2026-10-01 — ADR One",
      "First ADR body.",
      "",
      "### 2026-10-15 — ADR Two",
      "Second ADR body.",
      "",
      "### 2026-12-01 — ADR Three",
      "Third ADR body.",
      "",
      "## References",
      "- See docs/architecture.md",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc, "utf8");

    const res = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.totalEntries, 3);
    assert.equal(res.keptEntries, 1);
    assert.equal(res.archivedCount, 2);
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false, "must NOT wipe ADRs into undated.md");
    const oct = fs.readFileSync(path.join(archiveDir, "2026-10.md"), "utf8");
    assert.ok(oct.includes("### 2026-10-01 — ADR One"));
    assert.ok(oct.includes("### 2026-10-15 — ADR Two"));
    const active = fs.readFileSync(decPath, "utf8");
    assert.ok(active.includes("## Decision Log"));
    assert.ok(active.includes("### 2026-12-01 — ADR Three"));
    assert.ok(active.includes("## References"));
    assert.ok(active.includes("- See docs/architecture.md"));
  });
});

test("F11b (Neon R3): single dated ## ADR with ### Context and ### Consequences stays 1 entry", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const doc = [
      "# DECISIONS.md",
      "",
      "## 2026-12-01 — Adopt PostgreSQL",
      "",
      "### Context",
      "Need strict ACID transactions across billing. " + "c".repeat(400),
      "",
      "### Consequences",
      "- Strong consistency",
      "- Requires connection pooling",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc, "utf8");

    const res = archiveDecisions({ repoDir: repo, maxBytes: 200 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.totalEntries, 1);
    assert.equal(res.keptEntries, 1);
    assert.equal(res.archivedCount, 0);
    assert.equal(fs.existsSync(path.join(archiveDir, "undated.md")), false, "must NOT shred ### Context into undated.md");
    assert.equal(fs.readFileSync(decPath, "utf8"), doc);
  });
});

test("F12a (Neon R3): whitespace-only blank lines pass conservation guard across flat, container, and headings modes", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");

    // 1. Flat bullets
    const flat = [
      "# DECISIONS.md",
      "",
      "- 2026-10-01: Flat 1",
      "  ",
      "- 2026-10-02: Flat 2",
      "\t",
      "- 2026-12-01: Flat 3",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, flat, "utf8");
    const rFlat = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(rFlat.ok, true, `flat bullets failed: ${rFlat.error || ""}`);
    assert.ok(fs.readFileSync(decPath, "utf8").includes("- 2026-12-01: Flat 3"));

    // 2. Container bullets
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const container = [
      "# DECISIONS.md",
      "",
      "## Architecture",
      "- 2026-10-01: Arch 1",
      "  ",
      "- 2026-10-02: Arch 2",
      "\t",
      "- 2026-12-01: Arch 3",
      "",
      "## Security",
      "- 2026-10-03: Sec 1",
      "  ",
      "- 2026-12-02: Sec 2",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, container, "utf8");
    const rCont = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(rCont.ok, true, `container bullets failed: ${rCont.error || ""}`);
    const activeCont = fs.readFileSync(decPath, "utf8");
    assert.ok(activeCont.includes("- 2026-12-01: Arch 3"));
    assert.ok(activeCont.includes("- 2026-12-02: Sec 2"));

    // 3. Headings mode
    fs.rmSync(archiveDir, { recursive: true, force: true });
    const headings = [
      "# DECISIONS.md",
      "",
      "## 2026-10-01 — H1",
      "Body 1.",
      "  ",
      "## 2026-10-02 — H2",
      "Body 2.",
      "\t",
      "## 2026-12-01 — H3",
      "Body 3.",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, headings, "utf8");
    const rHead = archiveDecisions({ repoDir: repo, keepEntries: 1, minKeep: 1 });
    assert.equal(rHead.ok, true, `headings mode failed: ${rHead.error || ""}`);
    assert.ok(fs.readFileSync(decPath, "utf8").includes("## 2026-12-01 — H3"));
  });
});

test("F12b (Neon R3): empty placeholder heading in container-bullets mode passes conservation guard and is preserved", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const doc = [
      "# DECISIONS.md",
      "",
      "## Architecture",
      "- 2026-10-01: Old arch 1",
      "- 2026-10-02: Old arch 2",
      "- 2026-12-01: New arch 1",
      "",
      "## Future Ideas",
      "",
      "## Security",
      "- 2026-10-03: Old sec 1",
      "- 2026-12-02: New sec 1",
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc, "utf8");

    const res = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(res.ok, true, res.error || "");
    const active = fs.readFileSync(decPath, "utf8");
    assert.ok(active.includes("## Future Ideas"), "empty placeholder heading must be preserved");
    assert.ok(active.includes("New arch 1"));
    assert.ok(active.includes("New sec 1"));
    assert.equal(active.includes("Old arch 1"), false);
    assert.equal(active.includes("Old sec 1"), false);
  });
});

test("F13 (Neon R3): mixed heading + standalone bullet archive dedupes cleanly across all 4 sequential runs", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const archiveDir = path.join(repo, "docs", "decisions-archive");
    const undatedPath = path.join(archiveDir, "undated.md");
    fs.mkdirSync(archiveDir, { recursive: true });

    const headingEntry = [
      "## Initial ESM Choice",
      "We chose ESM:",
      "- Zero CommonJS shims",
    ].join("\n");

    // Step 1: seed undated.md with 1 heading entry (never reset between steps!)
    fs.writeFileSync(
      undatedPath,
      `# DECISIONS Archive — undated\n\n${headingEntry}\n`,
      "utf8"
    );

    // Step 2: archive standalone bullet -> addedCount: 1
    fs.writeFileSync(
      decPath,
      "# DECISIONS.md\n\n- Zero CommonJS shims\n- 2026-12-01: Keep 1\n- 2026-12-02: Keep 2\n",
      "utf8"
    );
    const r2 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r2.ok, true, r2.error || "");
    assert.equal(r2.archiveFiles[0].addedCount, 1);

    // Step 3: re-archive standalone bullet WITHOUT resetting undated.md -> addedCount: 0
    fs.writeFileSync(
      decPath,
      "# DECISIONS.md\n\n- Zero CommonJS shims\n- 2026-12-01: Keep 1\n- 2026-12-02: Keep 2\n",
      "utf8"
    );
    const r3 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r3.ok, true, r3.error || "");
    assert.equal(
      r3.archiveFiles[0].addedCount,
      0,
      `standalone bullet must dedupe on rerun:\n${fs.readFileSync(undatedPath, "utf8")}`
    );

    // Step 4: re-archive exact heading entry WITHOUT resetting undated.md -> addedCount: 0
    fs.writeFileSync(
      decPath,
      `# DECISIONS.md\n\n${headingEntry}\n\n## 2026-12-01 — Keep One\nBody 1\n\n## 2026-12-02 — Keep Two\nBody 2\n`,
      "utf8"
    );
    const r4 = archiveDecisions({ repoDir: repo, keepEntries: 2, minKeep: 1 });
    assert.equal(r4.ok, true, r4.error || "");
    assert.equal(
      r4.archiveFiles[0].addedCount,
      0,
      `heading entry must dedupe after bullet insert:\n${fs.readFileSync(undatedPath, "utf8")}`
    );
    const finalUndated = fs.readFileSync(undatedPath, "utf8");
    assert.equal((finalUndated.match(/^## Initial ESM Choice$/gm) || []).length, 1);
    assert.equal((finalUndated.match(/^- Zero CommonJS shims$/gm) || []).length, 2);
  });
});

test("N1 (Neon R3): single undated pure-prose ## ADR with 0 bullets stays 1 heading entry with warning", () => {
  makeTempRepo((repo) => {
    const decPath = path.join(repo, "DECISIONS.md");
    const doc = [
      "# DECISIONS.md",
      "",
      "## Architecture Philosophy",
      "Keep all core gates zero-dependency and deterministic. " + "p".repeat(400),
      "",
    ].join("\n");
    fs.writeFileSync(decPath, doc, "utf8");

    const res = archiveDecisions({ repoDir: repo, maxBytes: 200 });
    assert.equal(res.ok, true, res.error || "");
    assert.equal(res.totalEntries, 1);
    assert.equal(res.keptEntries, 1);
    assert.equal(res.archivedCount, 0);
    assert.ok(res.warnings.some((w) => /exceed|single/i.test(w)));
    assert.equal(fs.readFileSync(decPath, "utf8"), doc);
  });
});

test("v3.2.3 gate spec: Undo Cost header parsing and non-breaking policy interactions", () => {
  makeTempRepo((repo) => {
    const baseBody = (extraHeader = "") => `# SPEC — Undo Cost Demo

**Grill Status:** Completed (2 questions answered)
${extraHeader}
## Goal
Verify 3-tier undo-cost routing metadata.

## Files Touched
- \`src/demo.mjs\` — Create

## Test Plan
Run \`node -e "process.exit(0)"\`.
`;

    // Omitted Undo Cost -> backwards-compatible, undoCost: null, normal missing Design Council warning
    const omittedRel = writeSpec(repo, "docs/specs/u-omitted/SPEC.md", baseBody());
    const omitted = validateSpec(repo, omittedRel);
    assert.equal(omitted.ok, true);
    assert.equal(omitted.undoCost, null);
    assert.ok(omitted.warnings.some((w) => /Design Council:/i.test(w)));
    assert.equal(omitted.warnings.some((w) => /Undo Cost/i.test(w)), false);

    // one-click (and aliases) waives missing Design Council warning
    for (const rawHeader of [
      "**Undo Cost:** one-click",
      "Undo Cost: `one-click`",
      "- **Undo Cost:** one-click undo (docs only)",
      "Undo Cost: one_click — reversible polish",
    ]) {
      const rel = writeSpec(repo, "docs/specs/u-one-click/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true, `${rawHeader}: ${res.errors.join("\n")}`);
      assert.equal(res.undoCost, "one-click", rawHeader);
      assert.equal(
        res.warnings.some((w) => /Design Council/i.test(w)),
        false,
        `${rawHeader} must waive missing Design Council warning, got: ${JSON.stringify(res.warnings)}`
      );
      assert.equal(res.warnings.some((w) => /Undo Cost/i.test(w)), false);
    }

    // cleanup keeps normal missing Design Council warning
    for (const rawHeader of [
      "Undo Cost: cleanup",
      "**Undo Cost:** `Cleanup Undo` (shared helper)",
    ]) {
      const rel = writeSpec(repo, "docs/specs/u-cleanup/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true);
      assert.equal(res.undoCost, "cleanup");
      assert.ok(
        res.warnings.some((w) => /missing a 'Design Council:' header/i.test(w)),
        `${rawHeader} must keep missing Design Council warning`
      );
    }

    // no-undo with missing Design Council emits non-breaking T5 Security + owner sign-off warning
    for (const rawHeader of [
      "Undo Cost: no-undo",
      "**Undo Cost:** `no undo` — DB migration",
      "- Undo Cost: no_undo (billing schema)",
    ]) {
      const rel = writeSpec(repo, "docs/specs/u-no-undo-miss/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true);
      assert.equal(res.undoCost, "no-undo");
      assert.ok(
        res.warnings.some(
          (w) =>
            /no-undo/i.test(w) &&
            /Design Council/i.test(w) &&
            /claude:fable/i.test(w) &&
            /gemini-4-carbon/i.test(w) &&
            w.indexOf("claude:fable") < w.indexOf("gemini-4-carbon") &&
            /owner sign-off/i.test(w)
        ),
        `${rawHeader} must emit no-undo T5 warning with claude:fable before gemini-4-carbon, got: ${JSON.stringify(res.warnings)}`
      );
      assert.equal(
        res.warnings.filter((w) => /Design Council/i.test(w)).length,
        1,
        "must not emit duplicate Design Council warnings for no-undo"
      );
    }

    // no-undo with skipped Design Council emits the no-undo warning
    const noUndoSkippedRel = writeSpec(
      repo,
      "docs/specs/u-no-undo-skip/SPEC.md",
      baseBody("**Undo Cost:** no-undo\n**Design Council:** skipped (tried to skip)\n")
    );
    const noUndoSkipped = validateSpec(repo, noUndoSkippedRel);
    assert.equal(noUndoSkipped.ok, true);
    assert.equal(noUndoSkipped.undoCost, "no-undo");
    assert.ok(
      noUndoSkipped.warnings.some((w) => /no-undo/i.test(w) && /owner sign-off/i.test(w))
    );

    // no-undo with converged Design Council emits zero no-undo warnings
    const noUndoConvRel = writeSpec(
      repo,
      "docs/specs/u-no-undo-conv/SPEC.md",
      baseBody("**Undo Cost:** no-undo\n**Design Council:** converged (2 rounds, Neon high + Opus high)\n")
    );
    const noUndoConv = validateSpec(repo, noUndoConvRel);
    assert.equal(noUndoConv.ok, true);
    assert.equal(noUndoConv.undoCost, "no-undo");
    assert.equal(noUndoConv.warnings.some((w) => /no-undo|Undo Cost|Design Council/i.test(w)), false);

    // Unrecognized Undo Cost emits non-breaking warning listing all 3 valid levels
    for (const rawHeader of ["Undo Cost: bogus", "Undo Cost: one-click banana", "Undo Cost:"]) {
      const rel = writeSpec(repo, "docs/specs/u-invalid/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true);
      assert.equal(res.undoCost, null);
      assert.ok(
        res.warnings.some(
          (w) =>
            /Undo Cost/i.test(w) &&
            /one-click/i.test(w) &&
            /cleanup/i.test(w) &&
            /no-undo/i.test(w)
        ),
        `${rawHeader} must emit invalid Undo Cost warning, got: ${JSON.stringify(res.warnings)}`
      );
    }

    // F4: dash-after-paren and space/underscore-undo aliases parse cleanly as one-click
    for (const rawHeader of [
      "Undo Cost: one-click (note) — extra",
      "Undo Cost: one-click (docs only) - reversible",
      "Undo Cost: one click",
      "Undo Cost: one_click undo",
    ]) {
      const rel = writeSpec(repo, "docs/specs/u-f4/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true, `${rawHeader}: ${res.errors.join("\n")}`);
      assert.equal(res.undoCost, "one-click", `${rawHeader} -> expected one-click, got ${res.undoCost} (${JSON.stringify(res.warnings)})`);
      assert.equal(res.warnings.some((w) => /Undo Cost|Design Council/i.test(w)), false, rawHeader);
    }

    // F7: dashes inside balanced parentheticals must NOT break Undo Cost parsing,
    // while top-level dashes after/before balanced parentheticals still strip cleanly,
    // and unclosed parens with dashes still warn as invalid.
    const f7Valid = [
      ["Undo Cost: one-click (1–2 files)", "one-click"],
      ["Undo Cost: one-click (reversible — docs only)", "one-click"],
      ["Undo Cost: one-click (a — b) — extra", "one-click"],
      ["Undo Cost: no-undo (DB migration — irreversible)", "no-undo"],
      ["Undo Cost: no-undo — DB migration (users table)", "no-undo"],
      ["Undo Cost: cleanup (a - b)", "cleanup"],
      ["Undo Cost: cleanup (re-run — manual)", "cleanup"],
    ];
    for (const [rawHeader, expectedLevel] of f7Valid) {
      const rel = writeSpec(repo, "docs/specs/u-f7/SPEC.md", baseBody(rawHeader + "\n"));
      const res = validateSpec(repo, rel);
      assert.equal(res.ok, true, `${rawHeader}: ${res.errors.join("\n")}`);
      assert.equal(
        res.undoCost,
        expectedLevel,
        `${rawHeader} -> expected ${expectedLevel}, got ${res.undoCost} (${JSON.stringify(res.warnings)})`
      );
      assert.equal(
        res.warnings.some((w) => /Invalid Undo Cost/i.test(w)),
        false,
        `${rawHeader} must not emit invalid Undo Cost warning`
      );
    }
    const f7Unclosed = validateSpec(
      repo,
      writeSpec(repo, "docs/specs/u-f7-bad/SPEC.md", baseBody("Undo Cost: one-click (unclosed — note\n"))
    );
    assert.equal(f7Unclosed.ok, true);
    assert.equal(f7Unclosed.undoCost, null);
    assert.ok(f7Unclosed.warnings.some((w) => /Invalid Undo Cost/i.test(w)));

    // CLI gate spec --json exposes undoCost cleanly
    const cliRel = writeSpec(repo, "docs/specs/u-cli/SPEC.md", baseBody("**Undo Cost:** one-click\n"));
    const cliRes = spawnSync(
      process.execPath,
      [CLI_PATH, "gate", "spec", "--repo", repo, "--spec", cliRel, "--json"],
      { encoding: "utf8" }
    );
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.undoCost, "one-click");
    assert.equal(parsed.warnings.length, 0);
  });
});

test("F2 (v3.2.3 audit): gate ship Merge-Danger Call maps Undo Cost levels and preserves Two-way door when omitted", () => {
  const cases = [
    {
      name: "one-click",
      header: "**Undo Cost:** one-click\n",
      expected: "- One-click undo (reversible in 1 revert; verify blast radius before merging).",
    },
    {
      name: "cleanup",
      header: "**Undo Cost:** cleanup\n",
      expected: "- Cleanup undo (revert requires follow-up cleanup; verify blast radius before merging).",
    },
    {
      name: "no-undo",
      header: "**Undo Cost:** no-undo\n**Design Council:** converged (1 round, Neon high + Opus high)\n",
      expected: "- No undo (irreversible / high blast radius — requires T5 Security audit and explicit owner sign-off before merging).",
    },
    {
      name: "omitted",
      header: "",
      expected: "- Two-way door (verify blast radius before merging).",
    },
  ];

  for (const tc of cases) {
    makeTempRepo((repo) => {
      const specRel = writeSpec(
        repo,
        `docs/specs/ship-${tc.name}/SPEC.md`,
        `# SPEC — Ship ${tc.name}

**Grill Status:** Completed (1 question answered)
${tc.header}
## Goal
Verify Merge-Danger Call for ${tc.name}.

## Files Touched
- \`src/demo.mjs\` — Create

## Test Plan
Run node.
`
      );
      fs.mkdirSync(path.join(repo, "src"), { recursive: true });
      fs.writeFileSync(path.join(repo, "src", "demo.mjs"), "export const ok = true;\n", "utf8");
      git(repo, ["add", specRel, "src/demo.mjs"]);
      git(repo, ["commit", "-m", `feat: ship ${tc.name}`]);
      fs.writeFileSync(path.join(repo, "REVIEW.md"), "VERDICT: PASS\nNo findings.\n", "utf8");

      const res = runGateShip(repo, specRel, {
        cliOverrides: { testCmd: 'node -e "console.log(\'SHIP_OK\')"' },
      });
      assert.equal(res.ok, true, `${tc.name}: ${res.errors.join("\n")}`);
      assert.ok(
        res.prBody.includes(`## Merge-Danger Call\n${tc.expected}`),
        `${tc.name}: expected "${tc.expected}" in PR body:\n${res.prBody}`
      );
    });
  }
});
