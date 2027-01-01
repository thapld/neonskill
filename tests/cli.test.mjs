import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "bin", "cli.mjs");
const INSTALL_SH = path.join(ROOT_DIR, "install.sh");
const BUNDLED_VERSION = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")
).version;

function makeEnv(homeDir, extra = {}) {
  return {
    ...process.env,
    HOME: homeDir,
    CODEX_HOME: path.join(homeDir, ".codex"),
    NEON_EVAL_TRUST_FILE: path.join(homeDir, ".config", "neonskill", "trusted.json"),
    NEONSKILL_OFFLINE_CHECK: "1",
    NEONSKILL_NO_ACCELERATORS: "1",
    ...extra,
  };
}

function runCli(args, env, cwd = ROOT_DIR) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

function runBashInstall(args, env, cwd = ROOT_DIR) {
  return spawnSync("bash", [INSTALL_SH, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

function withTempSandbox(fn) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-cli-test-"));
  const homeDir = path.join(tmpRoot, "home");
  const projectDir = path.join(tmpRoot, "repo");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  try {
    fn({ tmpRoot, homeDir, projectDir, env: makeEnv(homeDir) });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

test("S1-1: neon-eval plugin is strictly opt-in, preserved on update, removable, and trust-harness stores 0600 sha256", () => {
  withTempSandbox(({ homeDir, projectDir, env }) => {
    const resFresh = runCli(["--global"], env);
    assert.equal(resFresh.status, 0, resFresh.stderr);
    const agPlugins = path.join(homeDir, ".gemini", "config", "plugins");
    const agSkills = path.join(homeDir, ".gemini", "config", "skills");
    assert.equal(fs.existsSync(path.join(agPlugins, "neon-eval")), false);
    const metaFresh = JSON.parse(
      fs.readFileSync(path.join(agSkills, ".neonskill.json"), "utf8")
    );
    assert.deepEqual(metaFresh.plugins, []);

    // Project install without --with-eval-plugin also skips neon-eval
    const resProj = runCli(["--project", projectDir], env);
    assert.equal(resProj.status, 0, resProj.stderr);
    assert.equal(
      fs.existsSync(path.join(projectDir, ".agents", "plugins", "neon-eval")),
      false
    );

    // Update without --with-eval-plugin keeps plugins empty when not opted in
    const resUpNoOpt = runCli(["--update", "--global"], env);
    assert.equal(resUpNoOpt.status, 0, resUpNoOpt.stderr);
    assert.equal(fs.existsSync(path.join(agPlugins, "neon-eval")), false);

    // Explicit --with-eval-plugin installs neon-eval
    const resOptIn = runCli(["--global", "--with-eval-plugin"], env);
    assert.equal(resOptIn.status, 0, resOptIn.stderr);
    assert.equal(
      fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
      true
    );
    const metaOptIn = JSON.parse(
      fs.readFileSync(path.join(agSkills, ".neonskill.json"), "utf8")
    );
    assert.deepEqual(metaOptIn.plugins, ["neon-eval"]);

    // Subsequent --update without flag preserves previously opted-in neon-eval
    const resUpPreserved = runCli(["--update"], env);
    assert.equal(resUpPreserved.status, 0, resUpPreserved.stderr);
    assert.equal(
      fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
      true
    );

    // --without-eval-plugin removes neon-eval
    const resOptOut = runCli(
      ["--update", "--global", "--without-eval-plugin"],
      env
    );
    assert.equal(resOptOut.status, 0, resOptOut.stderr);
    assert.equal(fs.existsSync(path.join(agPlugins, "neon-eval")), false);
    const metaOptOut = JSON.parse(
      fs.readFileSync(path.join(agSkills, ".neonskill.json"), "utf8")
    );
    assert.deepEqual(metaOptOut.plugins, []);

    // install.sh parity for --with-eval-plugin
    const resShOptIn = runBashInstall(
      ["--project", projectDir, "--with-eval-plugin"],
      env
    );
    assert.equal(resShOptIn.status, 0, resShOptIn.stderr);
    assert.equal(
      fs.existsSync(
        path.join(projectDir, ".agents", "plugins", "neon-eval", "hooks.json")
      ),
      true
    );

    // --trust-harness records sha256 with 0700 dir and 0600 file perms
    fs.mkdirSync(path.join(projectDir, "team"), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, "team", "harness.json"),
      JSON.stringify({ neonEval: true, stopHook: true, fastTestCmd: "npm test" }),
      "utf8"
    );
    const resTrust = runCli(["--trust-harness", projectDir], env);
    assert.equal(resTrust.status, 0, resTrust.stderr);
    assert.match(resTrust.stdout, /fastTestCmd/);
    assert.match(resTrust.stdout, /npm test/);
    const trustFile = env.NEON_EVAL_TRUST_FILE;
    assert.equal(fs.existsSync(trustFile), true);
    assert.equal(fs.statSync(path.dirname(trustFile)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(trustFile).mode & 0o777, 0o600);
    const trustData = JSON.parse(fs.readFileSync(trustFile, "utf8"));
    const resolvedRepo = fs.realpathSync(projectDir);
    assert.match(trustData[resolvedRepo].sha256, /^[0-9a-f]{64}$/);
  });
});

test("S1-3: user-owned verifier.md is preserved without --force, untouched by --uninstall, and backed up on --force", () => {
  withTempSandbox(({ homeDir, env }) => {
    const claudeAgents = path.join(homeDir, ".claude", "agents");
    const claudeSkills = path.join(homeDir, ".claude", "skills");
    const verifierDst = path.join(claudeAgents, "verifier.md");
    fs.mkdirSync(claudeAgents, { recursive: true });
    fs.writeFileSync(verifierDst, "USER_OWNED_VERIFIER\n", "utf8");

    // Install without --force must preserve user-owned verifier.md and not claim ownership
    const resInstall = runCli(["--claude"], env);
    assert.equal(resInstall.status, 0, resInstall.stderr);
    assert.equal(
      fs.readFileSync(verifierDst, "utf8"),
      "USER_OWNED_VERIFIER\n"
    );
    const meta1 = JSON.parse(
      fs.readFileSync(path.join(claudeSkills, ".neonskill.json"), "utf8")
    );
    assert.deepEqual(meta1.agents, []);

    // Uninstall must NOT delete user-owned verifier.md
    const resUninstall1 = runCli(["--uninstall", "--claude"], env);
    assert.equal(resUninstall1.status, 0, resUninstall1.stderr);
    assert.equal(
      fs.readFileSync(verifierDst, "utf8"),
      "USER_OWNED_VERIFIER\n"
    );

    // Install with --force backs up user-owned verifier.md and takes ownership
    const resForce = runCli(["--claude", "--force"], env);
    assert.equal(resForce.status, 0, resForce.stderr);
    const backups = fs
      .readdirSync(claudeAgents)
      .filter((f) => f.startsWith("verifier.md.bak-"));
    assert.equal(backups.length, 1);
    assert.equal(
      fs.readFileSync(path.join(claudeAgents, backups[0]), "utf8"),
      "USER_OWNED_VERIFIER\n"
    );
    assert.notEqual(
      fs.readFileSync(verifierDst, "utf8"),
      "USER_OWNED_VERIFIER\n"
    );
    const meta2 = JSON.parse(
      fs.readFileSync(path.join(claudeSkills, ".neonskill.json"), "utf8")
    );
    assert.deepEqual(meta2.agents, ["verifier.md"]);

    // Uninstall now removes neonskill-managed verifier.md while keeping user backup
    const resUninstall2 = runCli(["--uninstall", "--claude"], env);
    assert.equal(resUninstall2.status, 0, resUninstall2.stderr);
    assert.equal(fs.existsSync(verifierDst), false);
    assert.equal(fs.existsSync(path.join(claudeAgents, backups[0])), true);

    // install.sh parity check for user-owned verifier.md
    fs.writeFileSync(verifierDst, "USER_OWNED_SH\n", "utf8");
    const resShInstall = runBashInstall(["--claude"], env);
    assert.equal(resShInstall.status, 0, resShInstall.stderr);
    assert.equal(fs.readFileSync(verifierDst, "utf8"), "USER_OWNED_SH\n");
    const resShUninstall = runBashInstall(["--uninstall", "--claude"], env);
    assert.equal(resShUninstall.status, 0, resShUninstall.stderr);
    assert.equal(fs.readFileSync(verifierDst, "utf8"), "USER_OWNED_SH\n");
  });
});

test("S2-4 & S3-4: orphan neon-* skills are cleaned on --update while unsafe/non-neon names are never deleted", () => {
  withTempSandbox(({ homeDir, env }) => {
    const claudeSkills = path.join(homeDir, ".claude", "skills");
    assert.equal(runCli(["--claude"], env).status, 0);

    // Create an orphan neon-* skill, a non-neon custom skill, and a traversal target
    const orphanDir = path.join(claudeSkills, "neon-retired-orphan");
    const customDir = path.join(claudeSkills, "custom-user-skill");
    const outsideDir = path.join(homeDir, ".claude", "outside-escape");
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.mkdirSync(customDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "SKILL.md"), "orphan\n");
    fs.writeFileSync(path.join(customDir, "keep.txt"), "keep\n");
    fs.writeFileSync(path.join(outsideDir, "keep.txt"), "keep\n");

    const metaPath = path.join(claudeSkills, ".neonskill.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.skills.push("neon-retired-orphan", "custom-user-skill", "../outside-escape");
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    // Dry-run must preview orphan removal without deleting
    const resDry = runCli(["--update", "--claude", "--dry-run"], env);
    assert.equal(resDry.status, 0, resDry.stderr);
    assert.match(resDry.stdout, /neon-retired-orphan/);
    assert.equal(fs.existsSync(orphanDir), true);

    // Real --update removes neon-retired-orphan, leaves custom-user-skill and outside-escape intact
    const resUp = runCli(["--update", "--claude"], env);
    assert.equal(resUp.status, 0, resUp.stderr);
    assert.equal(fs.existsSync(orphanDir), false);
    assert.equal(fs.existsSync(path.join(customDir, "keep.txt")), true);
    assert.equal(fs.existsSync(path.join(outsideDir, "keep.txt")), true);

    // Repeat with install.sh
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.writeFileSync(path.join(orphanDir, "SKILL.md"), "orphan\n");
    const metaSh = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    metaSh.skills.push("neon-retired-orphan", "custom-user-skill", "../outside-escape");
    fs.writeFileSync(metaPath, JSON.stringify(metaSh, null, 2));

    const resShUp = runBashInstall(["--update", "--no-pull", "--claude"], env);
    assert.equal(resShUp.status, 0, resShUp.stderr);
    assert.equal(fs.existsSync(orphanDir), false);
    assert.equal(fs.existsSync(path.join(customDir, "keep.txt")), true);
    assert.equal(fs.existsSync(path.join(outsideDir, "keep.txt")), true);

    // Also confirm --uninstall rejects non-neon/traversal entries in meta
    const metaUn = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    metaUn.skills.push("custom-user-skill", "../outside-escape");
    fs.writeFileSync(metaPath, JSON.stringify(metaUn, null, 2));
    const resUn = runCli(["--uninstall", "--claude"], env);
    assert.equal(resUn.status, 0, resUn.stderr);
    assert.equal(fs.existsSync(path.join(customDir, "keep.txt")), true);
    assert.equal(fs.existsSync(path.join(outsideDir, "keep.txt")), true);
  });
});

test("S2-5: --uninstall without an explicit target exits 1 and deletes nothing", () => {
  withTempSandbox(({ homeDir, env }) => {
    assert.equal(runCli(["--claude"], env).status, 0);
    const claudeSkills = path.join(homeDir, ".claude", "skills");
    assert.equal(fs.existsSync(path.join(claudeSkills, "neon-plan")), true);

    const resCliFail = runCli(["--uninstall"], env);
    assert.equal(resCliFail.status, 1);
    assert.equal(fs.existsSync(path.join(claudeSkills, "neon-plan")), true);

    const resShFail = runBashInstall(["--uninstall"], env);
    assert.equal(resShFail.status, 1);
    assert.equal(fs.existsSync(path.join(claudeSkills, "neon-plan")), true);

    // Explicit --all-detected succeeds
    const resAllDetected = runCli(["--uninstall", "--all-detected"], env);
    assert.equal(resAllDetected.status, 0, resAllDetected.stderr);
    assert.equal(fs.existsSync(path.join(claudeSkills, "neon-plan")), false);
  });
});

test("S3-2 & S3-1: --check exits 1 when outdated/legacy, 0 when up-to-date or ahead, and install.sh does not downgrade newer installs", () => {
  withTempSandbox(({ homeDir, env }) => {
    const claudeSkills = path.join(homeDir, ".claude", "skills");
    const metaPath = path.join(claudeSkills, ".neonskill.json");

    assert.equal(runCli(["--claude"], env).status, 0);

    // Up to date -> exit 0
    assert.equal(runCli(["--check", "--claude"], env).status, 0);
    assert.equal(runBashInstall(["--check", "--claude"], env).status, 0);

    // Outdated -> exit 1
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.version = "2.10.0";
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    assert.equal(runCli(["--check", "--claude"], env).status, 1);
    assert.equal(runBashInstall(["--check", "--claude"], env).status, 1);

    // Newer install (99.0.0) -> ahead -> exit 0, and --update skips downgrade without --force
    meta.version = "99.0.0";
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    const chkNewCli = runCli(["--check", "--claude"], env);
    assert.equal(chkNewCli.status, 0, chkNewCli.stderr);
    assert.match(chkNewCli.stdout, /ahead/);

    const chkNewSh = runBashInstall(["--check", "--claude"], env);
    assert.equal(chkNewSh.status, 0, chkNewSh.stderr);
    assert.match(chkNewSh.stdout, /ahead/);

    const upNewSh = runBashInstall(["--update", "--no-pull", "--claude"], env);
    assert.equal(upNewSh.status, 0);
    assert.equal(
      JSON.parse(fs.readFileSync(metaPath, "utf8")).version,
      "99.0.0"
    );

    // Legacy install (no .neonskill.json) -> exit 1
    fs.rmSync(metaPath);
    assert.equal(runCli(["--check", "--claude"], env).status, 1);
    assert.equal(runBashInstall(["--check", "--claude"], env).status, 1);
  });
});

test("S3-3: combining --project with a global target flag fails fast with exit 1", () => {
  withTempSandbox(({ projectDir, env }) => {
    const resCli = runCli(["--project", projectDir, "--target", "claude"], env);
    assert.equal(resCli.status, 1);
    assert.match(resCli.stderr, /--project cannot be combined/);

    const resSh = runBashInstall(["--project", projectDir, "--claude"], env);
    assert.equal(resSh.status, 1);
    assert.match(resSh.stderr, /--project cannot be combined/);

    // Verify bundled version sanity
    const verRes = runCli(["--version"], env);
    assert.equal(verRes.status, 0);
    assert.equal(verRes.stdout.trim(), BUNDLED_VERSION);
  });
});

test("Sev 2 #2: plain reinstall preserves neon-eval in meta.plugins so --uninstall cleans it, and --no-plugins removes managed neon-eval (CLI & install.sh)", () => {
  for (const runner of [
    { name: "cli", run: runCli },
    { name: "install.sh", run: runBashInstall },
  ]) {
    withTempSandbox(({ homeDir, env }) => {
      const agPlugins = path.join(homeDir, ".gemini", "config", "plugins");
      const agSkills = path.join(homeDir, ".gemini", "config", "skills");
      const metaPath = path.join(agSkills, ".neonskill.json");

      // 1. Install with --with-eval-plugin
      const r1 = runner.run(["--antigravity", "--with-eval-plugin"], env);
      assert.equal(r1.status, 0, `${runner.name} opt-in: ${r1.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
        true
      );
      assert.deepEqual(
        JSON.parse(fs.readFileSync(metaPath, "utf8")).plugins,
        ["neon-eval"]
      );

      // 2. Plain reinstall without --with-eval-plugin (must preserve & update neon-eval + meta.plugins)
      const r2 = runner.run(["--global"], env);
      assert.equal(r2.status, 0, `${runner.name} plain reinstall: ${r2.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
        true,
        `${runner.name} plain reinstall must keep neon-eval on disk`
      );
      assert.deepEqual(
        JSON.parse(fs.readFileSync(metaPath, "utf8")).plugins,
        ["neon-eval"],
        `${runner.name} plain reinstall must preserve neon-eval in .neonskill.json plugins`
      );

      // 3. Uninstall --antigravity cleanly removes neon-eval from disk
      const r3 = runner.run(["--uninstall", "--antigravity"], env);
      assert.equal(r3.status, 0, `${runner.name} uninstall: ${r3.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval")),
        false,
        `${runner.name} uninstall must remove neon-eval from disk`
      );

      // 4. Install with --with-eval-plugin, then reinstall with --no-plugins -> removes managed neon-eval & drops from meta.plugins
      const r4 = runner.run(["--antigravity", "--with-eval-plugin"], env);
      assert.equal(r4.status, 0, `${runner.name} re-opt-in: ${r4.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
        true
      );

      const r5Dry = runner.run(["--antigravity", "--no-plugins", "--dry-run"], env);
      assert.equal(r5Dry.status, 0, `${runner.name} --no-plugins dry-run: ${r5Dry.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval", "hooks.json")),
        true,
        `${runner.name} --no-plugins --dry-run must not delete files`
      );

      const r5 = runner.run(["--antigravity", "--no-plugins"], env);
      assert.equal(r5.status, 0, `${runner.name} --no-plugins: ${r5.stderr}`);
      assert.equal(
        fs.existsSync(path.join(agPlugins, "neon-eval")),
        false,
        `${runner.name} --no-plugins must remove managed neon-eval`
      );
      assert.deepEqual(
        JSON.parse(fs.readFileSync(metaPath, "utf8")).plugins,
        [],
        `${runner.name} --no-plugins must clear neon-eval from meta.plugins`
      );
    });
  }
});

test("Sev 3 #7: install.sh --force backs up user-owned verifier.md and --uninstall --all-detected cleans all targets", () => {
  withTempSandbox(({ homeDir, projectDir, env }) => {
    const claudeAgents = path.join(homeDir, ".claude", "agents");
    const claudeSkills = path.join(homeDir, ".claude", "skills");
    const verifierDst = path.join(claudeAgents, "verifier.md");
    fs.mkdirSync(claudeAgents, { recursive: true });
    fs.writeFileSync(verifierDst, "USER_SH_BACKUP_ME\n", "utf8");

    // install.sh --claude --force backs up user-owned verifier.md and claims ownership
    const resForce = runBashInstall(["--claude", "--force"], env);
    assert.equal(resForce.status, 0, resForce.stderr);
    const backups = fs
      .readdirSync(claudeAgents)
      .filter((f) => f.startsWith("verifier.md.bak-"));
    assert.equal(backups.length, 1);
    assert.equal(
      fs.readFileSync(path.join(claudeAgents, backups[0]), "utf8"),
      "USER_SH_BACKUP_ME\n"
    );
    assert.notEqual(fs.readFileSync(verifierDst, "utf8"), "USER_SH_BACKUP_ME\n");
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(claudeSkills, ".neonskill.json"), "utf8")).agents,
      ["verifier.md"]
    );

    // Also install antigravity with --with-eval-plugin and project target
    assert.equal(runBashInstall(["--antigravity", "--with-eval-plugin"], env).status, 0);
    assert.equal(runBashInstall(["--project", projectDir, "--with-eval-plugin"], env).status, 0);

    // install.sh --uninstall --all-detected (run from projectDir so project target is also detected)
    const resUnAll = runBashInstall(["--uninstall", "--all-detected"], env, projectDir);
    assert.equal(resUnAll.status, 0, resUnAll.stderr);
    assert.equal(fs.existsSync(verifierDst), false);
    assert.equal(fs.existsSync(path.join(claudeAgents, backups[0])), true);
    assert.equal(fs.existsSync(path.join(claudeSkills, "neon-plan")), false);
    assert.equal(
      fs.existsSync(path.join(homeDir, ".gemini", "config", "plugins", "neon-eval")),
      false
    );
    assert.equal(
      fs.existsSync(path.join(projectDir, ".agents", "plugins", "neon-eval")),
      false
    );
    assert.equal(
      fs.existsSync(path.join(projectDir, ".agents", "skills", "neon-plan")),
      false
    );
  });
});

test("F18: sub-subcommands support --help and -h exiting 0", () => {
  withTempSandbox(({ env }) => {
    const cases = [
      ["gate", "spec", "--help"],
      ["gate", "diff", "-h"],
      ["gate", "ship", "--help"],
      ["gate", "install-hooks", "--help"],
      ["gate", "archive-decisions", "--help"],
      ["run", "start", "--help"],
      ["run", "resume", "-h"],
      ["run", "status", "--help"],
      ["routing", "--help"],
      ["routing", "check", "--help"],
    ];
    for (const args of cases) {
      const res = runCli(args, env);
      assert.equal(res.status, 0, `${args.join(" ")} failed: ${res.stderr}`);
      assert.match(res.stdout, /Usage:/i, `${args.join(" ")} missing Usage`);
    }
  });
});

test("v3.1.0 CLI: routing check --json parses live ORCA_CLI_COMMAND envelopes and falls back gracefully when offline", () => {
  withTempSandbox(({ tmpRoot, env }) => {
    const fakeOrca = path.join(tmpRoot, "fake-orca.mjs");
    fs.writeFileSync(
      fakeOrca,
      `#!/usr/bin/env node
const idx = process.argv.indexOf("--agent");
const agent = idx >= 0 ? process.argv[idx + 1] : "";
const catalogs = {
  antigravity: [
    { id: "gemini-4-neon", isDefault: true },
    { id: "gemini-4-carbon", isDefault: false },
    { id: "gemini-helium", isDefault: false },
    { id: "gemini-4-hydrogen", isDefault: false },
  ],
  claude: [
    { id: "claude-opus-5-6", resolvedModel: "claude-opus-5-6", isDefault: true },
    { id: "claude-opus-4-6", resolvedModel: "claude-opus-4-6", isDefault: false },
    { id: "claude-sonnet-5-6", resolvedModel: "claude-sonnet-5-6", isDefault: false },
    { id: "claude-fable-5-2", resolvedModel: "claude-fable-5-2", isDefault: false },
    { id: "claude-haiku-5-5", resolvedModel: "claude-haiku-5-5", isDefault: false },
    { id: "opus", resolvedModel: "claude-opus-5-6", isDefault: false },
  ],
  codex: [
    { id: "gpt-6-luna", isDefault: true },
    { id: "gpt-5.6-luna", isDefault: false },
  ],
};
console.log(JSON.stringify({ id: "t1", ok: true, result: { agent, models: catalogs[agent] || [] } }, null, 2));
`,
      { encoding: "utf8", mode: 0o755 }
    );

    const liveRes = runCli(["routing", "check", "--json"], {
      ...env,
      ORCA_CLI_COMMAND: fakeOrca,
    });
    assert.equal(liveRes.status, 0, liveRes.stderr);
    const liveReport = JSON.parse(liveRes.stdout);
    assert.deepEqual(liveReport.unavailableProviders, []);
    assert.equal(liveReport.tiers[4].byProvider.claude[0].model, "claude-opus-5-6");
    assert.equal(liveReport.tiers[3].byProvider.codex[0].model, "gpt-6-luna");
    assert.equal(liveReport.tiers[3].byProvider.codex[0].effort, "high");
    assert.equal(liveReport.tiers[3].byProvider.claude[0].model, "claude-sonnet-5-6");
    assert.equal(liveReport.tiers[3].byProvider.claude[0].effort, "high");
    assert.equal(liveReport.tiers[1].byProvider.antigravity[0].model, "gemini-helium");
    // Carbon never in T1-T3, present in T5 security advisors at high
    for (const tier of [1, 2, 3]) {
      assert.ok((liveReport.tiers[tier].byProvider.antigravity || []).every((m) => m.model !== "gemini-4-carbon"));
    }
    assert.ok(liveReport.tiers[5].byProvider.antigravity.some((m) => m.model === "gemini-4-carbon" && m.effort === "high"));
    // Design Council object populated
    assert.equal(liveReport.designCouncil.lead.model, "gemini-4-neon");
    assert.equal(liveReport.designCouncil.challenger.model, "claude-opus-5-6");
    assert.equal(liveReport.designCouncil.crossProvider, true);
    assert.equal(liveReport.designCouncil.maxRounds, 2);
    assert.equal(liveReport.designCouncil.securityAdvisors.length, 2);
    assert.deepEqual(
      liveReport.designCouncil.securityAdvisors.map((a) => `${a.provider}:${a.model}:${a.effort}`),
      ["claude:claude-fable-5-2:high", "antigravity:gemini-4-carbon:high"]
    );
    assert.equal(liveReport.carbonQuotas.maxRunsPerDeliverable, 1);
    assert.equal(liveReport.carbonQuotas.maxToolCalls, 60);
    assert.equal(liveReport.carbonQuotas.maxScopedFiles, 15);
    assert.equal(liveReport.carbonQuotas.claudeFableWeeklyQuotaCeilingPct, 90);
    assert.equal(liveReport.carbonQuotas.reverifyModel, "gemini-4-neon");
    assert.deepEqual(liveReport.designCouncil.carbonQuotas, liveReport.carbonQuotas);

    // Text mode prints Design Council (T4) section, Fable-first order, and Carbon hard limits
    const textRes = runCli(["routing", "check"], {
      ...env,
      ORCA_CLI_COMMAND: fakeOrca,
    });
    assert.equal(textRes.status, 0, textRes.stderr);
    assert.match(textRes.stdout, /Design Council \(T4\):/);
    assert.match(textRes.stdout, /claude-sonnet-5-6 \(high\)/);
    assert.match(textRes.stdout, /claude-fable-5-2 \(high\), antigravity:gemini-4-carbon \(high\)/);
    assert.match(textRes.stdout, /<90% weekly/);
    assert.match(textRes.stdout, /Carbon hard limits:\s+<=1 run\/PR, <=60 tool calls, <=15 files or git diff; re-verify on gemini-4-neon/);

    const offlineRes = runCli(["routing", "check", "--json"], {
      ...env,
      ORCA_CLI_COMMAND: path.join(tmpRoot, "does-not-exist-orca"),
    });
    assert.equal(offlineRes.status, 0, offlineRes.stderr);
    const offlineReport = JSON.parse(offlineRes.stdout);
    assert.deepEqual(offlineReport.unavailableProviders, ["antigravity", "claude", "codex"]);
    assert.equal(offlineReport.tiers[4].byProvider.claude[0].source, "static-default");
    assert.equal(offlineReport.tiers[4].byProvider.claude[0].model, "claude-opus-5-6");

    // --help for run start includes --council and --security-audit
    const runStartHelp = runCli(["run", "start", "--help"], env);
    assert.equal(runStartHelp.status, 0, runStartHelp.stderr);
    assert.match(runStartHelp.stdout, /--council/);
    assert.match(runStartHelp.stdout, /--security-audit/);

    // F15 null-guard: text mode never crashes when providers return no eligible models
    const emptyOrca = path.join(tmpRoot, "empty-orca.mjs");
    fs.writeFileSync(
      emptyOrca,
      `#!/usr/bin/env node
const idx = process.argv.indexOf("--agent");
const agent = idx >= 0 ? process.argv[idx + 1] : "";
console.log(JSON.stringify({ id: "t2", ok: true, result: { agent, models: [{ id: "unknown-x", isDefault: true }] } }));
`,
      { encoding: "utf8", mode: 0o755 }
    );
    const nullGuardRes = runCli(["routing", "check"], {
      ...env,
      ORCA_CLI_COMMAND: emptyOrca,
    });
    assert.equal(nullGuardRes.status, 0, nullGuardRes.stderr);
    assert.match(nullGuardRes.stdout, /Design Council \(T4\):/);

    // F15: --allowed-models "," must fail closed (never allow everything)
    const dryRepo = path.join(tmpRoot, "dry-repo");
    fs.mkdirSync(dryRepo, { recursive: true });
    fs.writeFileSync(
      path.join(dryRepo, "SPEC.md"),
      "# SPEC\n\n**Grill Status:** Completed (1 question)\n**Design Council:** converged (1 round)\n\n## Goal\nDry run.\n\n## Files Touched\n- `src/a.mjs` — Create\n\n## Test Plan\nnode\n",
      "utf8"
    );
    const emptyAllowRes = runCli(
      ["run", "start", "--repo", dryRepo, "--spec", "SPEC.md", "--goal", "Empty allowlist", "--allowed-models", ",", "--dry-run", "--council"],
      { ...env, ORCA_CLI_COMMAND: fakeOrca }
    );
    assert.notEqual(emptyAllowRes.status, 0, "F15: --allowed-models ',' must fail closed");

    // F20 (R2 audit): --driver orca --council --dry-run succeeds cleanly
    const orcaDryRes = runCli(
      ["run", "start", "--repo", dryRepo, "--spec", "SPEC.md", "--goal", "Orca dry run", "--driver", "orca", "--council", "--dry-run", "--skip-grill", "--json"],
      { ...env, ORCA_CLI_COMMAND: fakeOrca }
    );
    const orcaDryState = JSON.parse(orcaDryRes.stdout);
    assert.equal(orcaDryState.council.status, "converged", `F20: expected council converged, got haltReason=${orcaDryState.haltReason}`);
    assert.notEqual(orcaDryState.stage, "council", "F20: must advance past council in dry-run");
    assert.equal(orcaDryState.status !== "failed", true, `F20: must not fail in dry-run: ${orcaDryState.haltReason}`);

    // F22 (R2 audit): run resume rejects --council and --security-audit with explicit error
    for (const badFlag of ["--council", "--security-audit"]) {
      const resumeFlagRes = runCli(
        ["run", "resume", "any-run-id", badFlag],
        { ...env, ORCA_CLI_COMMAND: fakeOrca }
      );
      assert.notEqual(resumeFlagRes.status, 0, `F22: run resume ${badFlag} must error`);
      assert.match(resumeFlagRes.stderr, /run start/i);
    }
  });
});

test("v3.2.2 CLI: gate archive-decisions validation, dry-run, real JSON output, and gate spec --auto-archive", () => {
  withTempSandbox(({ projectDir, env }) => {
    // Reject invalid --max-bytes / --keep-entries cleanly (exit 1)
    for (const badArgs of [
      ["gate", "archive-decisions", "--repo", projectDir, "--max-bytes", "0"],
      ["gate", "archive-decisions", "--repo", projectDir, "--max-bytes", "-5"],
      ["gate", "archive-decisions", "--repo", projectDir, "--max-bytes", "12.5"],
      ["gate", "archive-decisions", "--repo", projectDir, "--keep-entries", "abc"],
      ["gate", "archive-decisions", "--repo", projectDir, "--keep-entries", "0"],
    ]) {
      const res = runCli(badArgs, env);
      assert.equal(res.status, 1, `expected exit 1 for ${badArgs.join(" ")}`);
      assert.match(res.stderr, /positive integer/i);
    }

    // Create oversized DECISIONS.md + valid SPEC.md
    fs.writeFileSync(
      path.join(projectDir, "SPEC.md"),
      "# SPEC\n\n**Grill Status:** Completed (1 question)\n**Design Council:** skipped (test fixture)\n\n## Goal\nTest auto archive.\n\n## Files Touched\n- `src/a.mjs` — Create\n\n## Test Plan\nnode\n",
      "utf8"
    );
    const decPath = path.join(projectDir, "DECISIONS.md");
    const oversized =
      "# DECISIONS.md\n\n" +
      Array.from({ length: 48 }, (_, i) => {
        const month = i < 24 ? "2026-10" : "2026-11";
        const day = String((i % 24) + 1).padStart(2, "0");
        return `- ${month}-${day}: Decision ${i} — ${"k".repeat(480)}`;
      }).join("\n") +
      "\n";
    fs.writeFileSync(decPath, oversized, "utf8");

    // gate spec without --auto-archive fails with exact hint
    const failSpec = runCli(["gate", "spec", "--repo", projectDir, "--spec", "SPEC.md"], env);
    assert.equal(failSpec.status, 1);
    assert.match(failSpec.stderr, /Run: neonskill gate archive-decisions/);

    // gate archive-decisions --dry-run --json makes zero edits
    const dryRes = runCli(["gate", "archive-decisions", "--repo", projectDir, "--dry-run", "--json"], env);
    assert.equal(dryRes.status, 0, dryRes.stderr);
    const dryPayload = JSON.parse(dryRes.stdout);
    assert.equal(dryPayload.ok, true);
    assert.equal(dryPayload.dryRun, true);
    assert.equal(dryPayload.changed, true);
    assert.equal(fs.existsSync(path.join(projectDir, "docs", "decisions-archive")), false);
    assert.equal(fs.readFileSync(decPath, "utf8"), oversized);

    // gate spec --auto-archive --json rotates and passes (exit 0)
    const autoSpec = runCli(["gate", "spec", "--repo", projectDir, "--spec", "SPEC.md", "--auto-archive", "--json"], env);
    assert.equal(autoSpec.status, 0, autoSpec.stderr);
    const autoPayload = JSON.parse(autoSpec.stdout);
    assert.equal(autoPayload.ok, true);
    assert.equal(autoPayload.autoArchive.changed, true);
    assert.ok(autoPayload.autoArchive.afterBytes <= 15 * 1024);

    // gate --help and neonskill --help document archive-decisions and --auto-archive
    const gateHelp = runCli(["gate", "--help"], env);
    assert.equal(gateHelp.status, 0);
    assert.match(gateHelp.stdout, /archive-decisions/);
    assert.match(gateHelp.stdout, /--auto-archive/);
    const rootHelp = runCli(["--help"], env);
    assert.equal(rootHelp.status, 0);
    assert.match(rootHelp.stdout, /archive-decisions/);
    assert.match(rootHelp.stdout, /--auto-archive/);

    // F4 (Carbon audit): gate spec --auto-archive --dry-run must fail closed with 0 disk mutation,
    // and inapplicable flags on other gate subcommands must exit 1.
    fs.rmSync(path.join(projectDir, "docs"), { recursive: true, force: true });
    fs.writeFileSync(decPath, oversized, "utf8");
    const specDry = runCli(
      ["gate", "spec", "--repo", projectDir, "--spec", "SPEC.md", "--auto-archive", "--dry-run"],
      env
    );
    assert.equal(specDry.status, 1, "gate spec --auto-archive --dry-run must fail closed");
    assert.equal(fs.existsSync(path.join(projectDir, "docs", "decisions-archive")), false, "must NOT create archive dir");
    assert.equal(fs.readFileSync(decPath, "utf8"), oversized, "must NOT mutate DECISIONS.md");

    for (const badCombo of [
      ["gate", "ship", "--repo", projectDir, "--auto-archive"],
      ["gate", "diff", "--repo", projectDir, "--auto-archive"],
      ["gate", "install-hooks", "--repo", projectDir, "--dry-run"],
      ["gate", "spec", "--repo", projectDir, "--max-bytes", "1000"],
      ["gate", "spec", "--repo", projectDir, "--keep-entries", "5"],
    ]) {
      const badRes = runCli(badCombo, env);
      assert.equal(badRes.status, 1, `expected exit 1 for ${badCombo.join(" ")}`);
      assert.match(badRes.stderr, /not supported/i);
    }

    // F8 (Carbon audit): NOOP when un-reducible (single giant entry) must NOT say "already within budget"
    fs.writeFileSync(
      decPath,
      `# DECISIONS.md\n\n<!-- keep -->\n- 2026-12-01: Giant kept — ${"K".repeat(16 * 1024)}\n`,
      "utf8"
    );
    // Actually mark entry itself with <!-- keep --> so archivedCount=0 while afterBytes > 15 KB
    fs.writeFileSync(
      decPath,
      `# DECISIONS.md\n\n- 2026-12-01: Giant kept <!-- keep --> — ${"K".repeat(16 * 1024)}\n`,
      "utf8"
    );
    const noopOver = runCli(["gate", "archive-decisions", "--repo", projectDir], env);
    assert.equal(noopOver.status, 0, noopOver.stderr);
    assert.doesNotMatch(noopOver.stdout, /already within budget/i);
    assert.match(noopOver.stdout, /could not reduce below budget/i);

    // F9 (Carbon audit): empty/whitespace --repo and --spec rejected with exit 1
    for (const emptyArgs of [
      ["gate", "archive-decisions", "--repo", ""],
      ["gate", "archive-decisions", "--repo", "   "],
      ["gate", "spec", "--repo", projectDir, "--spec", ""],
      ["gate", "spec", "--repo", projectDir, "--spec", "   "],
    ]) {
      const emptyRes = runCli(emptyArgs, env);
      assert.equal(emptyRes.status, 1, `expected exit 1 for ${JSON.stringify(emptyArgs)}`);
      assert.match(emptyRes.stderr, /non-empty/i);
    }
  });
});

test("v3.2.5 CLI: neonskill update --check --json, --dry-run, neon-update alias, and neon-update skill install", () => {
  withTempSandbox(({ homeDir, projectDir, env }) => {
    const neonUpdateBin = path.join(ROOT_DIR, "bin", "neon-update.mjs");

    // 1. update --check --json returns pure JSON and makes 0 mutations
    const checkRes = runCli(["update", "--check", "--json"], env);
    assert.equal(checkRes.status, 0, checkRes.stderr);
    const checkPayload = JSON.parse(checkRes.stdout);
    assert.equal(checkPayload.ok, true);
    assert.equal(checkPayload.command, "update");
    assert.equal(checkPayload.checkOnly, true);
    assert.equal(checkPayload.bundledVersion, BUNDLED_VERSION);
    assert.equal(checkPayload.targets.length, 4);
    assert.equal(checkPayload.accelerators.skipped, true);
    assert.equal(fs.existsSync(path.join(homeDir, ".gemini", "config", "skills")), false);

    // 2. neon-update bin forwards cleanly to neonskill update --check --json
    const binRes = spawnSync(process.execPath, [neonUpdateBin, "--check", "--json"], {
      cwd: ROOT_DIR,
      env,
      encoding: "utf8",
    });
    assert.equal(binRes.status, 0, binRes.stderr);
    const binPayload = JSON.parse(binRes.stdout);
    assert.equal(binPayload.command, "update");
    assert.equal(binPayload.checkOnly, true);

    // 3. update --dry-run defaults to --target all and writes nothing
    const dryRes = runCli(["update", "--dry-run"], env);
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.match(dryRes.stdout, /Dry-run complete/);
    assert.equal(fs.existsSync(path.join(homeDir, ".gemini", "config", "skills")), false);

    // 4. update --target antigravity installs all 12 skills incl. neon-update and preserves 0/1 plugins
    const upRes = runCli(["update", "--target", "antigravity", "--json"], env);
    assert.equal(upRes.status, 0, upRes.stderr);
    const upPayload = JSON.parse(upRes.stdout);
    assert.equal(upPayload.ok, true);
    assert.equal(upPayload.targets.length, 1);
    assert.equal(upPayload.targets[0].skillsCount, 12);
    assert.deepEqual(upPayload.targets[0].plugins, []);
    assert.equal(
      fs.existsSync(path.join(homeDir, ".gemini", "config", "skills", "neon-update", "SKILL.md")),
      true
    );
    assert.equal(
      fs.existsSync(path.join(homeDir, ".gemini", "config", "plugins", "neon-eval")),
      false
    );

    // 5. update --project never touches accelerators even without kill-switch
    const projRes = runCli(["update", "--project", projectDir, "--json"], {
      ...env,
      NEONSKILL_NO_ACCELERATORS: "",
      AGY_FAST_REPO: "--should-never-be-read",
    });
    assert.equal(projRes.status, 0, projRes.stderr);
    const projPayload = JSON.parse(projRes.stdout);
    assert.equal(projPayload.accelerators, null);
    assert.equal(
      fs.existsSync(path.join(projectDir, ".agents", "skills", "neon-update", "SKILL.md")),
      true
    );

    // 6. --project combined with --target fails cleanly
    const conflictRes = runCli(["update", "--project", projectDir, "--target", "all"], env);
    assert.notEqual(conflictRes.status, 0);
    assert.match(conflictRes.stderr, /--project cannot be combined/);

    // 7. F7: bare `neonskill update` updates only already-installed global targets (not creating ~/.claude, ~/.codex, ~/.agents)
    const soloHome = path.join(homeDir, "..", "solo-home");
    const soloEnv = makeEnv(soloHome);
    assert.equal(runCli(["--antigravity"], soloEnv).status, 0);
    const bareUp = runCli(["update", "--json"], soloEnv);
    assert.equal(bareUp.status, 0, bareUp.stderr);
    const barePayload = JSON.parse(bareUp.stdout);
    assert.equal(barePayload.targets.length, 1);
    assert.equal(barePayload.targets[0].id, "antigravity");
    assert.equal(fs.existsSync(path.join(soloHome, ".claude")), false);
    assert.equal(fs.existsSync(path.join(soloHome, ".codex")), false);
    assert.equal(fs.existsSync(path.join(soloHome, ".agents")), false);

    // 8. F7: install.sh --check prints accelerators: line under Antigravity
    const agDir = path.join(soloHome, ".gemini", "config");
    fs.mkdirSync(path.join(agDir, "plugins", "agy-fast", "rules"), { recursive: true });
    fs.writeFileSync(
      path.join(agDir, "plugins", "agy-fast", "plugin.json"),
      JSON.stringify({ name: "agy-fast", version: "0.4.1" }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(agDir, "plugins", "agy-fast", "rules", "AGENTS.md"),
      "<!-- agy-fast:rules-profile=compact -->\n",
      "utf8"
    );
    const shChk = runBashInstall(["--check", "--antigravity"], soloEnv);
    assert.equal(shChk.status, 0, shChk.stderr);
    assert.match(shChk.stdout, /accelerators:\s+agy-fast v0\.4\.1 \(compact\), ripgrep /);
  });
});
