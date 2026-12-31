import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runGateMeditate, formatMeditateReport } from "../lib/meditate.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, "..", "bin", "cli.mjs");

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-meditate-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
  return full;
}

function runCli(args, cwd = process.cwd()) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function snapshotTree(root) {
  const entries = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        entries.push({ rel, type: "symlink", target: fs.readlinkSync(full) });
      } else if (stat.isDirectory()) {
        entries.push({ rel, type: "dir" });
        walk(full);
      } else {
        const hash = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
        entries.push({ rel, type: "file", size: stat.size, mtimeMs: stat.mtimeMs, hash });
      }
    }
  }
  walk(root);
  return entries;
}

test("clean repo triggers early exit (<3 findings, 0 hard breaches)", () => {
  withTempRepo((repo) => {
    writeFile(repo, "lib/app.mjs", "export const ok = true;\n");
    writeFile(
      repo,
      "AGENTS.md",
      "# AGENTS\n\n- Entrypoint: `lib/app.mjs`\n- Verify: `npm test`\n"
    );
    writeFile(
      repo,
      "DECISIONS.md",
      "# DECISIONS\n\n- 2027-01-01: Use ESM — zero build step.\n"
    );
    writeFile(
      repo,
      "docs/LESSONS.md",
      "# LESSONS\n\n- ESM imports → always include .mjs extension (evidence: `lib/app.mjs:1`)\n"
    );

    const result = runGateMeditate(repo);
    assert.equal(result.ok, true);
    assert.equal(result.status, "clean");
    assert.equal(result.earlyExit, true);
    assert.equal(result.hardBreaches.length, 0);
    assert.ok(result.findings.length < 3);

    const report = formatMeditateReport(result);
    assert.match(report, /clean/i);
    assert.match(report, /early[- ]exit/i);
  });
});

test("2 non-hard warnings still allow early exit; 3 warnings trigger needs_meditate", () => {
  withTempRepo((repo) => {
    writeFile(repo, "AGENTS.md", "# AGENTS\n" + Array(62).fill("rule line").join("\n") + "\n");
    writeFile(repo, "DECISIONS.md", "# DECISIONS\n\n" + "x".repeat(16 * 1024) + "\n");

    const twoWarn = runGateMeditate(repo);
    assert.equal(twoWarn.ok, true);
    assert.equal(twoWarn.hardBreaches.length, 0);
    assert.equal(twoWarn.findings.length, 2);
    assert.equal(twoWarn.earlyExit, true);
    assert.equal(twoWarn.status, "clean");

    // Add 3rd warning: duplicate steering NEON.md
    writeFile(repo, "NEON.md", "# NEON\n");
    const threeWarn = runGateMeditate(repo);
    assert.equal(threeWarn.findings.length, 3);
    assert.equal(threeWarn.earlyExit, false);
    assert.equal(threeWarn.status, "needs_meditate");
  });
});

test("hard budget breaches prevent early exit even with 1 finding", () => {
  withTempRepo((repo) => {
    writeFile(repo, "AGENTS.md", Array.from({ length: 82 }, (_, i) => `Line ${i + 1}`).join("\n") + "\n");
    const res = runGateMeditate(repo);
    assert.equal(res.ok, true);
    assert.equal(res.hardBreaches.length, 1);
    assert.equal(res.hardBreaches[0].file, "AGENTS.md");
    assert.equal(res.earlyExit, false);
    assert.equal(res.status, "needs_meditate");
  });

  withTempRepo((repo) => {
    writeFile(repo, "DECISIONS.md", "# DECISIONS\n" + "d".repeat(21 * 1024) + "\n");
    const res = runGateMeditate(repo);
    assert.equal(res.ok, true);
    assert.equal(res.hardBreaches.length, 1);
    assert.equal(res.hardBreaches[0].file, "DECISIONS.md");
    assert.match(res.hardBreaches[0].suggestion || "", /neonskill gate archive-decisions/);
    assert.equal(res.earlyExit, false);
    assert.equal(res.status, "needs_meditate");
  });
});

test("LESSONS budget (>25 bullets or >4 KB) and HANDOFF (>10 KB or >14d stale)", () => {
  const now = Date.parse("2027-01-20T00:00:00Z");

  withTempRepo((repo) => {
    const bullets = Array.from({ length: 26 }, (_, i) => `- Cue${i} → Lesson ${i} (evidence: a.mjs:${i + 1})`).join("\n");
    writeFile(repo, "docs/LESSONS.md", `# LESSONS\n\n${bullets}\n`);
    const handoffPath = writeFile(repo, "HANDOFF.md", "# HANDOFF\n" + "h".repeat(11 * 1024) + "\n");
    const oldTime = new Date(now - 20 * 24 * 60 * 60 * 1000);
    fs.utimesSync(handoffPath, oldTime, oldTime);

    const res = runGateMeditate(repo, { now });
    assert.equal(res.ok, true);
    assert.ok(res.findings.some((f) => f.file === "docs/LESSONS.md" && f.code === "budget_warning"));
    assert.ok(res.findings.some((f) => f.file === "HANDOFF.md" && f.code === "budget_warning"));
    assert.ok(res.findings.some((f) => f.file === "HANDOFF.md" && f.code === "stale_handoff"));
    assert.equal(res.hardBreaches.length, 0);
    assert.equal(res.status, "needs_meditate");
  });

  // LESSONS > 4 KB even with <= 25 bullets
  withTempRepo((repo) => {
    writeFile(repo, "docs/LESSONS.md", `# LESSONS\n\n- big → ${"z".repeat(4200)} (evidence: a.mjs:1)\n`);
    const res = runGateMeditate(repo, { now });
    assert.ok(res.findings.some((f) => f.file === "docs/LESSONS.md" && f.code === "budget_warning"));
  });

  // Fresh small HANDOFF emits zero HANDOFF warnings
  withTempRepo((repo) => {
    const handoffPath = writeFile(repo, "HANDOFF.md", "# HANDOFF\n\nShort note.\n");
    const recentTime = new Date(now - 3 * 24 * 60 * 60 * 1000);
    fs.utimesSync(handoffPath, recentTime, recentTime);
    const res = runGateMeditate(repo, { now });
    assert.equal(res.findings.filter((f) => f.file === "HANDOFF.md").length, 0);
  });
});

test("stale_path detects missing repo paths outside fences and ignores false positives", () => {
  withTempRepo((repo) => {
    writeFile(repo, "lib/real.mjs", "export {};\n");
    writeFile(repo, "docs/real.md", "# real\n");
    writeFile(
      repo,
      "AGENTS.md",
      [
        "# AGENTS",
        "",
        "Real paths: `lib/real.mjs`, `./docs/real.md:10`, `docs/real.md#intro`.",
        "Dead paths: `lib/missing.mjs`, `src/gone.ts`, `skills/old/SKILL.md`, `scripts/nope.sh`, `docs/lost.md`, `tests/absent.mjs`, `.agents/skills/ghost/SKILL.md`.",
        "Ignore URLs: `https://example.com/lib/foo.mjs`, `http://localhost:3000/api/v1`.",
        "Ignore globs: `lib/*.mjs`, `src/?.ts`, `docs/{a,b}.md`, `src/[a-z].js`.",
        "Ignore placeholders: `skills/<name>/SKILL.md`, `docs/decisions-archive/YYYY-MM.md`, `.agents/...`.",
        "Ignore CLI flags/commands: `--strict`, `node lib/missing-cmd.mjs`, `npm run test`.",
        "Ignore dotted names/versions/ratios: `fs.readFileSync`, `process.env.HOME`, `v3.2.2`, `3.2.1`, `origin/main`, `application/json`, `pass/fail`.",
        "```md",
        "Inside backtick fence: `lib/fenced-missing.mjs`",
        "```",
        "````md",
        "```",
        "Inside 4-backtick fence: `src/nested-fenced.ts`",
        "```",
        "````",
        "~~~sh",
        "Inside tilde fence: `scripts/tilde-missing.sh`",
        "~~~",
      ].join("\n") + "\n"
    );
    writeFile(
      repo,
      "docs/LESSONS.md",
      "# LESSONS\n\n- Check → verify `lib/lesson-dead.mjs` (evidence: `lib/real.mjs:1`)\n"
    );

    const res = runGateMeditate(repo);
    const stalePaths = res.findings.filter((f) => f.code === "stale_path").map((f) => f.value);
    assert.deepEqual(stalePaths.sort(), [
      ".agents/skills/ghost/SKILL.md",
      "docs/lost.md",
      "lib/lesson-dead.mjs",
      "lib/missing.mjs",
      "scripts/nope.sh",
      "skills/old/SKILL.md",
      "src/gone.ts",
      "tests/absent.mjs",
    ]);
  });
});

test("ratchet_candidate detects duplicate cues and exact/near-duplicate bullets", () => {
  withTempRepo((repo) => {
    writeFile(
      repo,
      "docs/LESSONS.md",
      [
        "# LESSONS",
        "",
        "- Date parsing → strip timezone suffix before comparing dates (evidence: a.mjs:10)",
        "- 2027-01-01: Date parsing → always normalize date timezone before diff (evidence: b.mjs:20)",
        "- Always close temporary file handles after reading configuration streams safely",
        "- Always close temporary file handles after reading configuration streams",
        "- Unrelated bullet about caching database query results with bounded TTL",
      ].join("\n") + "\n"
    );

    const res = runGateMeditate(repo);
    const ratchet = res.findings.filter((f) => f.code === "ratchet_candidate");
    assert.ok(ratchet.length >= 2, `Expected >=2 ratchet candidates, got ${JSON.stringify(ratchet)}`);
    assert.ok(ratchet.some((f) => /date parsing/i.test(f.message)));
    assert.ok(ratchet.some((f) => /temporary file handles/i.test(f.message)));
  });
});

test("stale_model flags legacy IDs in AGENTS, MEMORY, local skills — NOT in DECISIONS or fences", () => {
  withTempRepo((repo) => {
    writeFile(
      repo,
      "AGENTS.md",
      [
        "# AGENTS",
        "- Tier 4: `claude-opus-4-6`",
        "```yaml",
        "legacy: claude-opus-5-5",
        "```",
        "~~~text",
        "example: gpt-5.6-turbo",
        "~~~",
      ].join("\n") + "\n"
    );
    writeFile(repo, "MEMORY.md", "# MEMORY\nPrefer sonnet-5-5 for quick tasks.\n");
    writeFile(
      repo,
      ".agents/skills/custom-helper/SKILL.md",
      "---\nname: custom-helper\n---\nUse gpt-5.6 or gemini-4-hydrogen.\n"
    );
    writeFile(
      repo,
      "DECISIONS.md",
      "# DECISIONS\n- 2026-01-01: Retired opus-4-6, opus-5-5, sonnet-5-5, gpt-5.6, and gemini-4-hydrogen.\n"
    );

    const res = runGateMeditate(repo);
    const staleModels = res.findings.filter((f) => f.code === "stale_model");
    assert.equal(staleModels.some((f) => f.file === "DECISIONS.md"), false, "must NOT flag historical DECISIONS.md");
    assert.equal(staleModels.some((f) => f.value === "opus-5-5"), false, "must NOT flag fenced code block");
    assert.deepEqual(
      staleModels.map((f) => `${f.file}:${f.value}`).sort(),
      [
        ".agents/skills/custom-helper/SKILL.md:gemini-4-hydrogen",
        ".agents/skills/custom-helper/SKILL.md:gpt-5.6",
        "AGENTS.md:opus-4-6",
        "MEMORY.md:sonnet-5-5",
      ]
    );
  });
});

test("duplicate_steering flags NEON.md coexisting with AGENTS.md only when both present", () => {
  withTempRepo((repo) => {
    writeFile(repo, "NEON.md", "# NEON\n");
    const onlyNeon = runGateMeditate(repo);
    assert.equal(onlyNeon.findings.filter((f) => f.code === "duplicate_steering").length, 0);

    writeFile(repo, "AGENTS.md", "# AGENTS\n");
    const both = runGateMeditate(repo);
    assert.equal(both.findings.filter((f) => f.code === "duplicate_steering").length, 1);
  });
});

test("symlink safety skips outside symlinks and stays strictly read-only", () => {
  withTempRepo((repo) => {
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-outside-"));
    try {
      const outsideAgents = path.join(outsideDir, "AGENTS.md");
      fs.writeFileSync(outsideAgents, "Use opus-4-6 and `lib/secret-outside.mjs`\n", "utf8");
      fs.symlinkSync(outsideAgents, path.join(repo, "AGENTS.md"));

      const outsideSkillDir = path.join(outsideDir, "ext-skill");
      fs.mkdirSync(outsideSkillDir);
      fs.writeFileSync(path.join(outsideSkillDir, "SKILL.md"), "Use gemini-4-hydrogen\n", "utf8");
      fs.mkdirSync(path.join(repo, ".agents", "skills"), { recursive: true });
      fs.symlinkSync(outsideSkillDir, path.join(repo, ".agents", "skills", "ext-skill"));

      writeFile(repo, "DECISIONS.md", "# DECISIONS\n- 2027-01-01: ok\n");
      const before = snapshotTree(repo);
      const res = runGateMeditate(repo);
      const after = snapshotTree(repo);

      assert.equal(res.ok, true);
      assert.equal(res.findings.filter((f) => f.code === "stale_model").length, 0);
      assert.equal(res.findings.filter((f) => f.code === "stale_path").length, 0);
      assert.ok(res.skippedSymlinks.length >= 2);
      assert.deepEqual(after, before, "runGateMeditate must never mutate files");
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

test("CLI gate meditate handles --repo, --json, --strict, help, and invalid args", () => {
  withTempRepo((repo) => {
    // Clean repo: exit 0
    writeFile(repo, "AGENTS.md", "# AGENTS\n\nClean.\n");
    const cleanRes = runCli(["gate", "meditate", "--repo", repo, "--json"]);
    assert.equal(cleanRes.status, 0, cleanRes.stderr);
    const cleanJson = JSON.parse(cleanRes.stdout);
    assert.equal(cleanJson.ok, true);
    assert.equal(cleanJson.status, "clean");
    assert.equal(cleanJson.earlyExit, true);

    // 3 non-hard warnings: exit 0 even with --strict
    writeFile(repo, "AGENTS.md", Array(65).fill("line").join("\n") + "\n");
    writeFile(repo, "DECISIONS.md", "x".repeat(16 * 1024));
    writeFile(repo, "NEON.md", "# NEON\n");
    const warnStrict = runCli(["gate", "meditate", "--repo", repo, "--strict", "--json"]);
    assert.equal(warnStrict.status, 0, warnStrict.stderr);
    const warnJson = JSON.parse(warnStrict.stdout);
    assert.equal(warnJson.status, "needs_meditate");
    assert.equal(warnJson.hardBreaches.length, 0);

    // Hard breach: exit 0 normally, exit 2 with --strict
    writeFile(repo, "AGENTS.md", Array(85).fill("line").join("\n") + "\n");
    const hardNormal = runCli(["gate", "meditate", "--repo", repo]);
    assert.equal(hardNormal.status, 0, hardNormal.stderr);
    assert.match(hardNormal.stdout, /needs_meditate/);

    const hardStrict = runCli(["gate", "meditate", "--repo", repo, "--strict"]);
    assert.equal(hardStrict.status, 2, `expected exit 2, got ${hardStrict.status}`);

    // Invalid args / missing repo -> exit 1
    const missingRepo = runCli(["gate", "meditate", "--repo", path.join(repo, "does-not-exist")]);
    assert.equal(missingRepo.status, 1);

    const badFlag = runCli(["gate", "meditate", "--repo", repo, "--auto-archive"]);
    assert.equal(badFlag.status, 1);
    assert.match(badFlag.stderr, /not supported/i);

    const emptyRepo = runCli(["gate", "meditate", "--repo", "   "]);
    assert.equal(emptyRepo.status, 1);

    // Help mentions meditate
    const gateHelp = runCli(["gate", "--help"]);
    assert.equal(gateHelp.status, 0);
    assert.match(gateHelp.stdout, /meditate/);
    const subHelp = runCli(["gate", "meditate", "--help"]);
    assert.equal(subHelp.status, 0);
    assert.match(subHelp.stdout, /--strict/);
  });
});
