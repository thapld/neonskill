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
