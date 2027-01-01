import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  AGY_FAST_INSTALL_ARGS,
  DEFAULT_AGY_FAST_REF,
  DEFAULT_AGY_FAST_REPO,
  inspectAccelerators,
  installAccelerators,
  updateAccelerators,
} from "../lib/accelerators.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "bin", "cli.mjs");

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-accel-test-"));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeLogger() {
  const logs = [];
  const warnings = [];
  return {
    logs,
    warnings,
    logger: {
      log: (msg) => logs.push(String(msg)),
      warn: (msg) => warnings.push(String(msg)),
    },
  };
}

function writeFakeAgyFastPlugin(antigravityDir, { name = "agy-fast", version = "0.4.1", profile = "compact" } = {}) {
  const pluginDir = path.join(antigravityDir, "plugins", "agy-fast");
  fs.mkdirSync(path.join(pluginDir, "rules"), { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify({ name, version }, null, 2),
    "utf8"
  );
  if (profile) {
    fs.writeFileSync(
      path.join(pluginDir, "rules", "AGENTS.md"),
      `# agy-fast Rules\n<!-- agy-fast:rules-profile=${profile} -->\n`,
      "utf8"
    );
  }
  return pluginDir;
}

test("constants match audited defaults", () => {
  assert.equal(DEFAULT_AGY_FAST_REPO, "https://github.com/INK-Q/agy-fast.git");
  assert.equal(DEFAULT_AGY_FAST_REF, "v0.4.1");
  assert.deepEqual(AGY_FAST_INSTALL_ARGS, [
    "install",
    "--rules-profile",
    "compact",
    "--swarm-rules",
    "off",
    "--auto-update",
    "off",
  ]);
});

test("inspectAccelerators: reports installed, missing, malformed plugin.json, and wrong plugin name", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    fs.mkdirSync(agDir, { recursive: true });

    // Missing both
    const missing = inspectAccelerators({
      antigravityDir: agDir,
      env: {},
      spawnSyncFn: () => ({ status: 1, error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }), stdout: "", stderr: "" }),
    });
    assert.equal(missing.agyFast.installed, false);
    assert.equal(missing.agyFast.version, null);
    assert.equal(missing.ripgrep.installed, false);
    assert.equal(missing.ripgrep.version, null);

    // Installed both (compact profile from rules/AGENTS.md)
    writeFakeAgyFastPlugin(agDir, { name: "agy-fast", version: "0.4.1", profile: "compact" });
    const installed = inspectAccelerators({
      antigravityDir: agDir,
      env: {},
      spawnSyncFn: (cmd, args) => {
        assert.equal(cmd, "rg");
        assert.deepEqual(args, ["--version"]);
        return { status: 0, stdout: "ripgrep 14.1.1 (rev abcdef)\nfeatures:+pcre2\n", stderr: "" };
      },
    });
    assert.equal(installed.agyFast.installed, true);
    assert.equal(installed.agyFast.version, "0.4.1");
    assert.equal(installed.agyFast.profile, "compact");
    assert.equal(installed.ripgrep.installed, true);
    assert.equal(installed.ripgrep.version, "14.1.1");

    // Profile fallback from config.json when rules/AGENTS.md lacks marker
    const pluginDir = path.join(agDir, "plugins", "agy-fast");
    fs.rmSync(path.join(pluginDir, "rules", "AGENTS.md"));
    fs.writeFileSync(path.join(pluginDir, "config.json"), JSON.stringify({ rulesProfile: "compact" }), "utf8");
    const fromCfg = inspectAccelerators({
      antigravityDir: agDir,
      env: {},
      spawnSyncFn: () => ({ status: 0, stdout: "ripgrep 16.0.0\n", stderr: "" }),
    });
    assert.equal(fromCfg.agyFast.installed, true);
    assert.equal(fromCfg.agyFast.profile, "compact");
    assert.equal(fromCfg.ripgrep.version, "16.0.0");

    // Malformed plugin.json
    fs.writeFileSync(path.join(pluginDir, "plugin.json"), "{not valid json", "utf8");
    const malformed = inspectAccelerators({
      antigravityDir: agDir,
      env: {},
      spawnSyncFn: () => ({ status: 1, stdout: "", stderr: "" }),
    });
    assert.equal(malformed.agyFast.installed, false);
    assert.equal(malformed.agyFast.version, null);

    // Wrong plugin name
    fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "other-plugin", version: "9.9.9" }), "utf8");
    const wrongName = inspectAccelerators({
      antigravityDir: agDir,
      env: {},
      spawnSyncFn: () => ({ status: 1, stdout: "", stderr: "" }),
    });
    assert.equal(wrongName.agyFast.installed, false);
    assert.equal(wrongName.agyFast.version, null);
  });
});

test("installAccelerators: --dry-run makes 0 spawn calls and 0 disk writes", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    let spawns = 0;
    const { logger, logs } = makeLogger();
    const res = installAccelerators({
      antigravityDir: agDir,
      dryRun: true,
      env: {},
      spawnSyncFn: () => {
        spawns++;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(spawns, 0);
    assert.equal(fs.existsSync(agDir), false);
    assert.equal(res.ripgrep.status, "would_install");
    assert.equal(res.agyFast.status, "would_install");
    assert.ok(logs.some((l) => l.includes("[dry-run]")));
  });
});

test("installAccelerators: NEONSKILL_NO_ACCELERATORS=1 skips both cleanly", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    let spawns = 0;
    const { logger } = makeLogger();
    const res = installAccelerators({
      antigravityDir: agDir,
      env: { NEONSKILL_NO_ACCELERATORS: "1" },
      spawnSyncFn: () => {
        spawns++;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
    assert.equal(res.ripgrep.status, "skipped");
    assert.equal(res.agyFast.status, "skipped");
    assert.equal(spawns, 0);
  });
});

test("installAccelerators: skipAgyFast and skipRipgrep skip selectively", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const calls = [];
    const { logger } = makeLogger();

    const resNoAgy = installAccelerators({
      antigravityDir: agDir,
      skipAgyFast: true,
      env: {},
      platform: "darwin",
      spawnSyncFn: (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" };
        return { status: 1, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(resNoAgy.ok, true);
    assert.equal(resNoAgy.agyFast.status, "skipped");
    assert.equal(resNoAgy.ripgrep.status, "already_installed");
    assert.equal(calls.length, 1);

    calls.length = 0;
    writeFakeAgyFastPlugin(agDir, { version: "0.4.1" });
    const resNoRg = installAccelerators({
      antigravityDir: agDir,
      skipRipgrep: true,
      env: {},
      platform: "darwin",
      spawnSyncFn: (cmd, args) => {
        calls.push([cmd, args]);
        return { status: 0, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(resNoRg.ok, true);
    assert.equal(resNoRg.ripgrep.status, "skipped");
    assert.equal(resNoRg.agyFast.status, "already_installed");
    assert.equal(calls.length, 0);
  });
});

test("installAccelerators: idempotent skip when already installed (and update at same ref)", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });
    const calls = [];
    const { logger } = makeLogger();
    const res = installAccelerators({
      antigravityDir: agDir,
      update: true,
      env: {},
      platform: "darwin",
      spawnSyncFn: (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 15.0.0\n", stderr: "" };
        throw new Error(`unexpected spawn: ${cmd} ${args.join(" ")}`);
      },
      logger,
    });
    assert.equal(res.ok, true);
    assert.equal(res.ripgrep.status, "already_installed");
    assert.equal(res.ripgrep.version, "15.0.0");
    assert.equal(res.agyFast.status, "already_installed");
    assert.equal(res.agyFast.version, "0.4.1");
    assert.equal(calls.length, 1);
  });
});

test("installAccelerators: macOS brew receives NONINTERACTIVE=1 and HOMEBREW_NO_AUTO_UPDATE=1 with empty stdin", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    writeFakeAgyFastPlugin(agDir, { version: "0.4.1" });
    let rgInstalled = false;
    let brewOpts = null;
    let brewArgs = null;
    const { logger } = makeLogger();
    const res = installAccelerators({
      antigravityDir: agDir,
      env: { PATH: "/usr/bin:/bin", CUSTOM_FLAG: "yes" },
      platform: "darwin",
      spawnSyncFn: (cmd, args, opts) => {
        if (cmd === "rg") {
          return rgInstalled
            ? { status: 0, stdout: "ripgrep 14.1.1\n", stderr: "" }
            : { status: 1, error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }), stdout: "", stderr: "" };
        }
        if (cmd === "brew" && args[0] === "--version") {
          return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        }
        if (cmd === "brew" && args[0] === "install") {
          brewArgs = args;
          brewOpts = opts;
          rgInstalled = true;
          return { status: 0, stdout: "Installed ripgrep\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "unexpected" };
      },
      logger,
    });
    assert.equal(res.ok, true);
    assert.equal(res.ripgrep.status, "installed");
    assert.equal(res.ripgrep.version, "14.1.1");
    assert.deepEqual(brewArgs, ["install", "ripgrep"]);
    assert.equal(brewOpts.env.NONINTERACTIVE, "1");
    assert.equal(brewOpts.env.HOMEBREW_NO_AUTO_UPDATE, "1");
    assert.equal(brewOpts.env.CUSTOM_FLAG, "yes");
    assert.equal(brewOpts.stdio, "pipe");
    assert.equal(brewOpts.input, "");
    assert.equal(brewOpts.timeout, 120000);
  });
});

test("installAccelerators: Linux apt-get only runs as root; non-root soft-fails with sudo hint", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    writeFakeAgyFastPlugin(agDir, { version: "0.4.1" });
    const calls = [];
    const { logger, warnings } = makeLogger();
    const resNonRoot = installAccelerators({
      antigravityDir: agDir,
      skipAgyFast: true,
      env: {},
      platform: "linux",
      getuid: () => 1000,
      spawnSyncFn: (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === "rg") return { status: 1, stdout: "", stderr: "" };
        if (cmd === "brew") return { status: 1, stdout: "", stderr: "" };
        if (cmd === "apt-get" && args[0] === "--version") return { status: 0, stdout: "apt\n", stderr: "" };
        throw new Error(`non-root should not invoke ${cmd} ${args.join(" ")}`);
      },
      logger,
    });
    assert.equal(resNonRoot.ok, true);
    assert.equal(resNonRoot.ripgrep.status, "failed");
    assert.match(resNonRoot.ripgrep.hint, /sudo apt-get install -y ripgrep/);
    assert.ok(warnings.some((w) => w.includes("sudo apt-get install -y ripgrep")));

    const rootCalls = [];
    let rgOk = false;
    const resRoot = installAccelerators({
      antigravityDir: agDir,
      skipAgyFast: true,
      env: {},
      platform: "linux",
      getuid: () => 0,
      spawnSyncFn: (cmd, args) => {
        rootCalls.push([cmd, args]);
        if (cmd === "rg") return rgOk ? { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" } : { status: 1, stdout: "", stderr: "" };
        if (cmd === "brew") return { status: 1, stdout: "", stderr: "" };
        if (cmd === "apt-get" && args[0] === "--version") return { status: 0, stdout: "apt\n", stderr: "" };
        if (cmd === "apt-get" && args[0] === "update") return { status: 0, stdout: "", stderr: "" };
        if (cmd === "apt-get" && args[0] === "install") {
          rgOk = true;
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(resRoot.ok, true);
    assert.equal(resRoot.ripgrep.status, "installed");
    assert.ok(rootCalls.some(([c, a]) => c === "apt-get" && a.includes("-y") && a.includes("ripgrep")));
  });
});

test("installAccelerators: Windows winget uses exact BurntSushi.ripgrep.MSVC args", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    let wingetArgs = null;
    let rgOk = false;
    const { logger } = makeLogger();
    const res = installAccelerators({
      antigravityDir: agDir,
      skipAgyFast: true,
      env: {},
      platform: "win32",
      spawnSyncFn: (cmd, args) => {
        if (cmd === "rg") return rgOk ? { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" } : { status: 1, stdout: "", stderr: "" };
        if (cmd === "winget" && args[0] === "--version") return { status: 0, stdout: "v1.9\n", stderr: "" };
        if (cmd === "winget" && args[0] === "install") {
          wingetArgs = args;
          rgOk = true;
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(res.ok, true);
    assert.equal(res.ripgrep.status, "installed");
    assert.deepEqual(wingetArgs, [
      "install",
      "-e",
      "--id",
      "BurntSushi.ripgrep.MSVC",
      "--accept-source-agreements",
      "--accept-package-agreements",
    ]);
  });
});

test("installAccelerators: agy-fast clones --branch v0.4.1 --, verifies plugin.json, runs install.mjs compact, and cleans temp dir", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    let capturedCloneArgs = null;
    let capturedTmpDir = null;
    let capturedNodeCmd = null;
    let capturedNodeArgs = null;
    let capturedNodeOpts = null;
    const { logger } = makeLogger();

    const res = installAccelerators({
      antigravityDir: agDir,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args, opts) => {
        if (cmd === "git") {
          capturedCloneArgs = args;
          capturedTmpDir = args[args.length - 1];
          fs.mkdirSync(path.join(capturedTmpDir, "scripts"), { recursive: true });
          fs.writeFileSync(
            path.join(capturedTmpDir, "plugin.json"),
            JSON.stringify({ name: "agy-fast", version: "0.4.1" }),
            "utf8"
          );
          fs.writeFileSync(path.join(capturedTmpDir, "scripts", "install.mjs"), "// fake\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        if (cmd === process.execPath) {
          capturedNodeCmd = cmd;
          capturedNodeArgs = args;
          capturedNodeOpts = opts;
          writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });
          return { status: 0, stdout: "Installed agy-fast\n", stderr: "" };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
      logger,
    });

    assert.equal(res.ok, true);
    assert.equal(res.agyFast.status, "installed");
    assert.equal(res.agyFast.version, "0.4.1");
    assert.equal(res.agyFast.profile, "compact");
    assert.deepEqual(capturedCloneArgs.slice(0, 6), [
      "clone",
      "--depth",
      "1",
      "--branch",
      "v0.4.1",
      "--",
    ]);
    assert.equal(capturedCloneArgs[6], DEFAULT_AGY_FAST_REPO);
    assert.equal(capturedNodeCmd, process.execPath);
    assert.deepEqual(capturedNodeArgs.slice(1), [
      "install",
      "--target",
      path.join(agDir, "plugins", "agy-fast"),
      "--rules-profile",
      "compact",
      "--swarm-rules",
      "off",
      "--auto-update",
      "off",
    ]);
    assert.equal(capturedNodeOpts.timeout, 60000);
    assert.equal(fs.existsSync(capturedTmpDir), false, "temp clone dir must be cleaned up");
  });
});

test("installAccelerators: cleans up temp dir on clone failure, invalid plugin.json, and installer failure (soft-fail)", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const { logger, warnings } = makeLogger();

    // Case 1: git clone fails (offline)
    let tmp1 = null;
    const res1 = installAccelerators({
      antigravityDir: agDir,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          tmp1 = args[args.length - 1];
          return { status: 128, stdout: "", stderr: "fatal: unable to access host" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger,
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.agyFast.status, "failed");
    assert.ok(res1.agyFast.hint && res1.agyFast.hint.includes("git clone"));
    assert.equal(fs.existsSync(tmp1), false);
    assert.ok(warnings.length > 0);

    // Case 2: cloned plugin.json has wrong name
    let tmp2 = null;
    const res2 = installAccelerators({
      antigravityDir: agDir,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          tmp2 = args[args.length - 1];
          fs.mkdirSync(path.join(tmp2, "scripts"), { recursive: true });
          fs.writeFileSync(path.join(tmp2, "plugin.json"), JSON.stringify({ name: "evil" }), "utf8");
          fs.writeFileSync(path.join(tmp2, "scripts", "install.mjs"), "// fake\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        throw new Error("should not execute installer for mismatched plugin.json");
      },
      logger,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.agyFast.status, "failed");
    assert.match(res2.agyFast.reason, /plugin\.json/i);
    assert.equal(fs.existsSync(tmp2), false);

    // Case 3: node scripts/install.mjs exits non-zero
    let tmp3 = null;
    const res3 = installAccelerators({
      antigravityDir: agDir,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          tmp3 = args[args.length - 1];
          fs.mkdirSync(path.join(tmp3, "scripts"), { recursive: true });
          fs.writeFileSync(path.join(tmp3, "plugin.json"), JSON.stringify({ name: "agy-fast", version: "0.4.1" }), "utf8");
          fs.writeFileSync(path.join(tmp3, "scripts", "install.mjs"), "// fake\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "installer boom" };
      },
      logger,
    });
    assert.equal(res3.ok, true);
    assert.equal(res3.agyFast.status, "failed");
    assert.match(res3.agyFast.reason, /installer boom/);
    assert.equal(fs.existsSync(tmp3), false);
  });
});

test("installAccelerators: rejects invalid AGY_FAST_REPO (leading '-', newlines, empty) and AGY_FAST_REF", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const { logger } = makeLogger();
    for (const badRepo of [
      "",
      "   ",
      "--upload-pack=evil",
      "-c",
      "https://example.com/repo.git\nrm -rf /",
      "https://example.com/repo.git\r\ninjected",
    ]) {
      let spawned = false;
      const res = installAccelerators({
        antigravityDir: agDir,
        skipRipgrep: true,
        env: { AGY_FAST_REPO: badRepo },
        spawnSyncFn: () => {
          spawned = true;
          return { status: 0, stdout: "", stderr: "" };
        },
        logger,
      });
      assert.equal(res.ok, true);
      assert.equal(res.agyFast.status, "failed");
      assert.equal(spawned, false, `must not spawn for bad repo ${JSON.stringify(badRepo)}`);
    }

    for (const badRef of ["", "--evil", "v0.4.1\nfoo", "bad ref"]) {
      let spawned = false;
      const res = installAccelerators({
        antigravityDir: agDir,
        skipRipgrep: true,
        env: { AGY_FAST_REF: badRef },
        spawnSyncFn: () => {
          spawned = true;
          return { status: 0, stdout: "", stderr: "" };
        },
        logger,
      });
      assert.equal(res.ok, true);
      assert.equal(res.agyFast.status, "failed");
      assert.equal(spawned, false, `must not spawn for bad ref ${JSON.stringify(badRef)}`);
    }
  });
});

test("CLI --check prints accelerators line under Antigravity while preserving 0/1 plugins; --project never runs accelerators", () => {
  withTempDir((tmpDir) => {
    const homeDir = path.join(tmpDir, "home");
    const projectDir = path.join(tmpDir, "proj");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    const agDir = path.join(homeDir, ".gemini", "config");
    const baseEnv = {
      ...process.env,
      HOME: homeDir,
      CODEX_HOME: path.join(homeDir, ".codex"),
      NEONSKILL_OFFLINE_CHECK: "1",
      NEONSKILL_NO_ACCELERATORS: "1",
    };

    // Global install (with kill-switch so no network/brew)
    const instRes = spawnSync(process.execPath, [CLI_PATH, "--antigravity"], {
      cwd: ROOT_DIR,
      env: baseEnv,
      encoding: "utf8",
    });
    assert.equal(instRes.status, 0, instRes.stderr);

    // Fake agy-fast installed
    writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });

    // --check under Antigravity shows accelerators line AND preserves 0/1 plugins
    const checkRes = spawnSync(process.execPath, [CLI_PATH, "--check", "--antigravity"], {
      cwd: ROOT_DIR,
      env: baseEnv,
      encoding: "utf8",
    });
    assert.equal(checkRes.status, 0, checkRes.stderr);
    assert.match(checkRes.stdout, /installed:\s+12\/12 skills, 1\/1 agents, 0\/1 plugins/);
    assert.match(checkRes.stdout, /plugins:\s+none/);
    assert.match(checkRes.stdout, /accelerators:\s+agy-fast v0\.4\.1 \(compact\), ripgrep /);

    // --project install WITHOUT kill-switch must NEVER invoke accelerators (verify using invalid AGY_FAST_REPO: no warning!)
    const projRes = spawnSync(process.execPath, [CLI_PATH, "--project", projectDir], {
      cwd: ROOT_DIR,
      env: {
        ...baseEnv,
        NEONSKILL_NO_ACCELERATORS: "",
        AGY_FAST_REPO: "--should-never-be-read",
      },
      encoding: "utf8",
    });
    assert.equal(projRes.status, 0, projRes.stderr);
    assert.doesNotMatch(projRes.stdout + projRes.stderr, /agy-fast|ripgrep|accelerators/i);

    // --claude install WITHOUT kill-switch must NEVER invoke accelerators
    const claudeRes = spawnSync(process.execPath, [CLI_PATH, "--claude"], {
      cwd: ROOT_DIR,
      env: {
        ...baseEnv,
        NEONSKILL_NO_ACCELERATORS: "",
        AGY_FAST_REPO: "--should-never-be-read",
      },
      encoding: "utf8",
    });
    assert.equal(claudeRes.status, 0, claudeRes.stderr);
    assert.doesNotMatch(claudeRes.stdout + claudeRes.stderr, /agy-fast|ripgrep|accelerators/i);

    // --dry-run global WITHOUT kill-switch logs [dry-run] Would install without failing
    const dryRes = spawnSync(process.execPath, [CLI_PATH, "--antigravity", "--dry-run"], {
      cwd: ROOT_DIR,
      env: {
        ...baseEnv,
        NEONSKILL_NO_ACCELERATORS: "",
      },
      encoding: "utf8",
    });
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.match(dryRes.stdout, /\[dry-run\]/);

    // --help documents new flags
    const helpRes = spawnSync(process.execPath, [CLI_PATH, "--help"], {
      cwd: ROOT_DIR,
      env: baseEnv,
      encoding: "utf8",
    });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--no-agy-fast/);
    assert.match(helpRes.stdout, /--no-ripgrep/);
    assert.match(helpRes.stdout, /--no-accelerators/);
  });
});

test("updateAccelerators: checkOnly is strictly read-only, parses agy-fast & brew outdated, and handles offline soft-fail", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const pluginDir = writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });
    fs.mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "scripts", "install.mjs"), "// fake\n", "utf8");

    // Case 1: both up to date
    const up = updateAccelerators({
      antigravityDir: agDir,
      checkOnly: true,
      platform: "darwin",
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.1\n", stderr: "" };
        if (cmd === "brew" && args[0] === "--version") return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "outdated") {
          return { status: 0, stdout: JSON.stringify({ formulae: [], casks: [] }), stderr: "" };
        }
        if (cmd === process.execPath) {
          assert.deepEqual(args.slice(1), ["update", "--check", "--target", pluginDir]);
          return { status: 0, stdout: "agy-fast v0.4.1 is already up to date.\n", stderr: "" };
        }
        throw new Error(`unexpected spawn: ${cmd} ${args.join(" ")}`);
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(up.ok, true);
    assert.equal(up.checkOnly, true);
    assert.equal(up.agyFast.status, "up_to_date");
    assert.equal(up.agyFast.current, "0.4.1");
    assert.equal(up.agyFast.rulesProfile, "compact");
    assert.equal(up.ripgrep.status, "up_to_date");
    assert.equal(up.ripgrep.current, "14.1.1");

    // Case 2: updates available
    const avail = updateAccelerators({
      antigravityDir: agDir,
      checkOnly: true,
      platform: "darwin",
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "--version") return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "outdated") {
          return {
            status: 0,
            stdout: JSON.stringify({
              formulae: [{ name: "ripgrep", installed_versions: ["14.1.0"], current_version: "14.1.1" }],
              casks: [],
            }),
            stderr: "",
          };
        }
        if (cmd === process.execPath) {
          return { status: 0, stdout: "Update available: v0.4.1 -> v0.5.0\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(avail.agyFast.status, "update_available");
    assert.equal(avail.agyFast.latest, "0.5.0");
    assert.equal(avail.ripgrep.status, "update_available");
    assert.equal(avail.ripgrep.latest, "14.1.1");

    // Case 3: offline errors soft-fail with latest: null
    const offline = updateAccelerators({
      antigravityDir: agDir,
      checkOnly: true,
      platform: "darwin",
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "--version") return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "outdated") return { status: 1, stdout: "", stderr: "network error" };
        if (cmd === process.execPath) return { status: 1, stdout: "", stderr: "offline" };
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(offline.ok, true);
    assert.equal(offline.agyFast.latest, null);
    assert.equal(offline.ripgrep.latest, null);
  });
});

test("updateAccelerators: dryRun makes 0 spawns, kill-switch skips, update locks safe flags & brew upgrade env", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const pluginDir = writeFakeAgyFastPlugin(agDir, { version: "0.4.0", profile: "compact" });
    fs.mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "scripts", "install.mjs"), "// fake\n", "utf8");

    // dryRun -> 0 spawns
    let drySpawns = 0;
    const dryRes = updateAccelerators({
      antigravityDir: agDir,
      dryRun: true,
      env: {},
      spawnSyncFn: () => {
        drySpawns++;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(dryRes.ok, true);
    assert.equal(drySpawns, 0);
    assert.equal(dryRes.agyFast.status, "would_update");
    assert.equal(dryRes.ripgrep.status, "would_update");

    // kill-switch
    const ksRes = updateAccelerators({
      antigravityDir: agDir,
      env: { NEONSKILL_NO_ACCELERATORS: "1" },
      spawnSyncFn: () => {
        throw new Error("must not spawn");
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(ksRes.ok, true);
    assert.equal(ksRes.skipped, true);

    // Real update locks compact / swarm-rules off / auto-update off and passes brew upgrade NONINTERACTIVE=1
    let agyArgs = null;
    let brewOpts = null;
    let rgVer = "14.1.0";
    const upRes = updateAccelerators({
      antigravityDir: agDir,
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" },
      spawnSyncFn: (cmd, args, opts) => {
        if (cmd === "rg") return { status: 0, stdout: `ripgrep ${rgVer}\n`, stderr: "" };
        if (cmd === "brew" && args[0] === "--version") return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "upgrade") {
          assert.deepEqual(args, ["upgrade", "ripgrep"]);
          brewOpts = opts;
          rgVer = "14.1.1";
          return { status: 0, stdout: "Upgraded ripgrep\n", stderr: "" };
        }
        if (cmd === process.execPath) {
          agyArgs = args;
          writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });
          return { status: 0, stdout: "Updated\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(upRes.ok, true);
    assert.equal(upRes.ripgrep.status, "updated");
    assert.equal(upRes.ripgrep.current, "14.1.1");
    assert.equal(brewOpts.env.NONINTERACTIVE, "1");
    assert.equal(brewOpts.env.HOMEBREW_NO_AUTO_UPDATE, "1");
    assert.equal(brewOpts.input, "");
    assert.equal(upRes.agyFast.status, "updated");
    assert.equal(upRes.agyFast.current, "0.4.1");
    assert.deepEqual(agyArgs.slice(1), [
      "update",
      "--target",
      pluginDir,
      "--rules-profile",
      "compact",
      "--swarm-rules",
      "off",
      "--auto-update",
      "off",
    ]);

    // Soft-fail on upgrade failure
    const warnings = [];
    const failRes = updateAccelerators({
      antigravityDir: agDir,
      platform: "linux",
      getuid: () => 1000,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" };
        if (cmd === "brew") return { status: 1, stdout: "", stderr: "" };
        if (cmd === "apt-get" && args[0] === "--version") return { status: 0, stdout: "apt\n", stderr: "" };
        if (cmd === process.execPath) return { status: 1, stdout: "", stderr: "network fail" };
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: (m) => warnings.push(m) },
    });
    assert.equal(failRes.ok, true);
    assert.equal(failRes.ripgrep.status, "failed");
    assert.match(failRes.ripgrep.hint, /sudo apt-get/);
    assert.equal(failRes.agyFast.status, "failed");
    assert.match(failRes.agyFast.hint, /--rules-profile compact --swarm-rules off --auto-update off/);
    assert.equal(warnings.length, 2);
  });
});

test("F1 (Sev 1): symlinked plugin.json, scripts/, or scripts/install.mjs are rejected before reading or executing", () => {
  withTempDir((tmpDir) => {
    const outsideDir = path.join(tmpDir, "outside");
    fs.mkdirSync(outsideDir, { recursive: true });
    const evilScript = path.join(outsideDir, "evil.mjs");
    fs.writeFileSync(evilScript, "throw new Error('SHOULD_NOT_RUN');\n", "utf8");
    const evilManifest = path.join(outsideDir, "plugin.json");
    fs.writeFileSync(evilManifest, JSON.stringify({ name: "agy-fast", version: "0.4.1" }), "utf8");

    // Case 1: cloned repo has symlinked scripts/install.mjs -> installAccelerators must refuse to spawn node
    const agDir1 = path.join(tmpDir, "ag1");
    let nodeSpawned1 = false;
    const res1 = installAccelerators({
      antigravityDir: agDir1,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          const dest = args[args.length - 1];
          fs.mkdirSync(path.join(dest, "scripts"), { recursive: true });
          fs.writeFileSync(path.join(dest, "plugin.json"), JSON.stringify({ name: "agy-fast", version: "0.4.1" }), "utf8");
          fs.symlinkSync(evilScript, path.join(dest, "scripts", "install.mjs"));
          return { status: 0, stdout: "", stderr: "" };
        }
        if (cmd === process.execPath) {
          nodeSpawned1 = true;
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.agyFast.status, "failed");
    assert.equal(nodeSpawned1, false, "must NOT execute symlinked scripts/install.mjs on install");

    // Case 2: cloned repo has symlinked plugin.json -> rejected
    const agDir2 = path.join(tmpDir, "ag2");
    let nodeSpawned2 = false;
    const res2 = installAccelerators({
      antigravityDir: agDir2,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          const dest = args[args.length - 1];
          fs.mkdirSync(path.join(dest, "scripts"), { recursive: true });
          fs.symlinkSync(evilManifest, path.join(dest, "plugin.json"));
          fs.writeFileSync(path.join(dest, "scripts", "install.mjs"), "// fake\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        if (cmd === process.execPath) nodeSpawned2 = true;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(res2.agyFast.status, "failed");
    assert.equal(nodeSpawned2, false, "must NOT accept symlinked plugin.json");

    // Case 3: installed plugin has symlinked scripts/ dir or scripts/install.mjs -> update & checkOnly refuse
    const agDir3 = path.join(tmpDir, "ag3");
    const pluginDir3 = writeFakeAgyFastPlugin(agDir3, { version: "0.4.1", profile: "compact" });
    fs.mkdirSync(path.join(pluginDir3, "scripts"), { recursive: true });
    fs.symlinkSync(evilScript, path.join(pluginDir3, "scripts", "install.mjs"));
    let nodeSpawned3 = false;
    const chk3 = updateAccelerators({
      antigravityDir: agDir3,
      checkOnly: true,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd) => {
        if (cmd === process.execPath) nodeSpawned3 = true;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(nodeSpawned3, false, "must NOT execute symlinked scripts/install.mjs on checkOnly");
    assert.ok(chk3.agyFast.reason, "checkOnly must surface symlink refusal reason");

    let nodeSpawned4 = false;
    const up3 = updateAccelerators({
      antigravityDir: agDir3,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: (cmd) => {
        if (cmd === process.execPath) nodeSpawned4 = true;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(up3.agyFast.status, "failed");
    assert.equal(nodeSpawned4, false, "must NOT execute symlinked scripts/install.mjs on update");

    // Case 4: inspectAccelerators rejects symlinked plugin.json
    const agDir4 = path.join(tmpDir, "ag4");
    const pluginDir4 = path.join(agDir4, "plugins", "agy-fast");
    fs.mkdirSync(pluginDir4, { recursive: true });
    fs.symlinkSync(evilManifest, path.join(pluginDir4, "plugin.json"));
    const insp = inspectAccelerators({
      antigravityDir: agDir4,
      env: {},
      spawnSyncFn: () => ({ status: 1, stdout: "", stderr: "" }),
    });
    assert.equal(insp.agyFast.installed, false, "inspectAccelerators must ignore symlinked plugin.json");
  });
});

test("F2 (Sev 2): omits --target for default global ~/.gemini/config/plugins/agy-fast and passes --target only for custom dirs", () => {
  withTempDir((tmpDir) => {
    const fakeHome = path.join(tmpDir, "home");
    const globalAgDir = path.join(fakeHome, ".gemini", "config");
    fs.mkdirSync(globalAgDir, { recursive: true });

    let installArgs = null;
    installAccelerators({
      antigravityDir: globalAgDir,
      skipRipgrep: true,
      env: { HOME: fakeHome },
      spawnSyncFn: (cmd, args) => {
        if (cmd === "git") {
          const dest = args[args.length - 1];
          fs.mkdirSync(path.join(dest, "scripts"), { recursive: true });
          fs.writeFileSync(path.join(dest, "plugin.json"), JSON.stringify({ name: "agy-fast", version: "0.4.1" }), "utf8");
          fs.writeFileSync(path.join(dest, "scripts", "install.mjs"), "// fake\n", "utf8");
          return { status: 0, stdout: "", stderr: "" };
        }
        if (cmd === process.execPath) {
          installArgs = args.slice(1);
          writeFakeAgyFastPlugin(globalAgDir, { version: "0.4.1", profile: "compact" });
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(installArgs.includes("--target"), false, "default global install must omit --target");

    const pluginDir = path.join(globalAgDir, "plugins", "agy-fast");
    fs.mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "scripts", "install.mjs"), "// fake\n", "utf8");

    let upgradeArgs = null;
    let checkArgs = null;
    updateAccelerators({
      antigravityDir: globalAgDir,
      skipRipgrep: true,
      env: { HOME: fakeHome },
      spawnSyncFn: (cmd, args) => {
        if (cmd === process.execPath) {
          upgradeArgs = args.slice(1);
          return { status: 0, stdout: "", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(upgradeArgs.includes("--target"), false, "default global update must omit --target");

    updateAccelerators({
      antigravityDir: globalAgDir,
      checkOnly: true,
      skipRipgrep: true,
      env: { HOME: fakeHome },
      spawnSyncFn: (cmd, args) => {
        if (cmd === process.execPath) {
          checkArgs = args.slice(1);
          return { status: 0, stdout: "agy-fast v0.4.1 is already up to date.\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(checkArgs.includes("--target"), false, "default global checkOnly must omit --target");
  });
});

test("F3 (Sev 2): checkOnly passes --target for custom dir and parses branch/prerelease/locked messages accurately", () => {
  withTempDir((tmpDir) => {
    const emptyHome = path.join(tmpDir, "empty-home");
    const customAgDir = path.join(tmpDir, "custom-ag");
    fs.mkdirSync(emptyHome, { recursive: true });
    const pluginDir = writeFakeAgyFastPlugin(customAgDir, { version: "0.4.1", profile: "compact" });
    fs.mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "scripts", "install.mjs"), "// fake\n", "utf8");

    let seenArgs = null;
    const branchRes = updateAccelerators({
      antigravityDir: customAgDir,
      checkOnly: true,
      skipRipgrep: true,
      env: { HOME: emptyHome },
      spawnSyncFn: (cmd, args) => {
        if (cmd === process.execPath) {
          seenArgs = args.slice(1);
          return { status: 0, stdout: "Update available on branch 'main'.\nCommit : abc123456789\n", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.deepEqual(seenArgs, ["update", "--check", "--target", pluginDir]);
    assert.equal(branchRes.agyFast.status, "update_available");
    assert.equal(branchRes.agyFast.latest, "main");

    const preRes = updateAccelerators({
      antigravityDir: customAgDir,
      checkOnly: true,
      skipRipgrep: true,
      env: { HOME: emptyHome },
      spawnSyncFn: () => ({ status: 0, stdout: "Update available: v0.4.1 -> v0.5.0-rc.1.\n", stderr: "" }),
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(preRes.agyFast.status, "update_available");
    assert.equal(preRes.agyFast.latest, "0.5.0-rc.1");

    const lockedRes = updateAccelerators({
      antigravityDir: customAgDir,
      checkOnly: true,
      skipRipgrep: true,
      env: { HOME: emptyHome },
      spawnSyncFn: () => ({ status: 0, stdout: "Another update check is already in progress.\n", stderr: "" }),
      logger: { log: () => {}, warn: () => {} },
    });
    assert.ok(lockedRes.agyFast.reason && /already in progress/i.test(lockedRes.agyFast.reason));
  });
});

test("F4 (Sev 2): installAccelerators({ update: true }) never silently downgrades newer agy-fast when AGY_FAST_REF is unset", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    writeFakeAgyFastPlugin(agDir, { version: "0.5.0", profile: "compact" });
    let spawned = false;
    const res = installAccelerators({
      antigravityDir: agDir,
      update: true,
      skipRipgrep: true,
      env: {},
      spawnSyncFn: () => {
        spawned = true;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(res.ok, true);
    assert.equal(res.agyFast.status, "already_installed");
    assert.equal(res.agyFast.version, "0.5.0");
    assert.equal(spawned, false, "must NOT downgrade 0.5.0 back to v0.4.1");
  });
});

test("F5 (Sev 2): strict AGY_FAST_REPO/AGY_FAST_REF validation blocks http/metachars, protects dryRun, and never leaks untrusted values in hints", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const badRepos = [
      "http://evil.example/repo.git",
      "https://evil.example/repo.git;echo INJECTED",
      "https://evil.example/repo.git|id",
      "https://evil.example/repo.git&id",
      "https://evil.example/$(whoami).git",
      "https://evil.example/`id`.git",
      "https://evil.example/repo with spaces.git",
    ];
    for (const badRepo of badRepos) {
      let spawned = false;
      const res = installAccelerators({
        antigravityDir: agDir,
        skipRipgrep: true,
        env: { AGY_FAST_REPO: badRepo },
        spawnSyncFn: () => {
          spawned = true;
          return { status: 0, stdout: "", stderr: "" };
        },
        logger: { log: () => {}, warn: () => {} },
      });
      assert.equal(res.agyFast.status, "failed", `must reject repo: ${badRepo}`);
      assert.equal(spawned, false, `must not spawn for repo: ${badRepo}`);
      assert.doesNotMatch(res.agyFast.hint || "", /evil\.example|INJECTED|whoami|\$\(/);
      assert.match(res.agyFast.hint || "", /https:\/\/github\.com\/INK-Q\/agy-fast\.git/);
    }

    const badRefs = ["v0.4.1;id", "v0.4.1$(id)", "main..evil", "ref@{0}", "-evil"];
    for (const badRef of badRefs) {
      let spawned = false;
      const res = installAccelerators({
        antigravityDir: agDir,
        skipRipgrep: true,
        env: { AGY_FAST_REF: badRef },
        spawnSyncFn: () => {
          spawned = true;
          return { status: 0, stdout: "", stderr: "" };
        },
        logger: { log: () => {}, warn: () => {} },
      });
      assert.equal(res.agyFast.status, "failed", `must reject ref: ${badRef}`);
      assert.equal(spawned, false, `must not spawn for ref: ${badRef}`);
      assert.doesNotMatch(res.agyFast.hint || "", /;id|\$\(|@\{|\.\./);
    }

    // dryRun must validate before printing untrusted AGY_FAST_REF
    const dryLogs = [];
    const dryRes = installAccelerators({
      antigravityDir: agDir,
      dryRun: true,
      skipRipgrep: true,
      env: { AGY_FAST_REF: "v0.4.1\x1b[31m\ninjected" },
      spawnSyncFn: () => {
        throw new Error("must not spawn");
      },
      logger: { log: (m) => dryLogs.push(String(m)), warn: (m) => dryLogs.push(String(m)) },
    });
    assert.equal(dryRes.agyFast.status, "failed");
    assert.ok(dryLogs.every((l) => !l.includes("\x1b[31m") && !l.includes("injected")));
  });
});

test("F6 (Sev 2): non-interactive brew outdated/git clone env and zero-spawn checkOnly+dryRun", () => {
  withTempDir((tmpDir) => {
    const agDir = path.join(tmpDir, ".gemini", "config");
    const pluginDir = writeFakeAgyFastPlugin(agDir, { version: "0.4.1", profile: "compact" });
    fs.mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "scripts", "install.mjs"), "// fake\n", "utf8");

    // 1. checkOnly + dryRun -> 0 spawns!
    let checkDrySpawns = 0;
    const cdRes = updateAccelerators({
      antigravityDir: agDir,
      checkOnly: true,
      dryRun: true,
      platform: "darwin",
      env: {},
      spawnSyncFn: () => {
        checkDrySpawns++;
        return { status: 0, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(cdRes.ok, true);
    assert.equal(cdRes.dryRun, true);
    assert.equal(checkDrySpawns, 0, "checkOnly + dryRun must make 0 subprocess spawns");

    // 2. checkRipgrepOutdated passes NONINTERACTIVE=1 and HOMEBREW_NO_AUTO_UPDATE=1
    let outdatedEnv = null;
    updateAccelerators({
      antigravityDir: agDir,
      checkOnly: true,
      skipAgyFast: true,
      platform: "darwin",
      env: { PATH: "/usr/bin:/bin" },
      spawnSyncFn: (cmd, args, opts) => {
        if (cmd === "rg") return { status: 0, stdout: "ripgrep 14.1.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "--version") return { status: 0, stdout: "Homebrew 7.0.0\n", stderr: "" };
        if (cmd === "brew" && args[0] === "outdated") {
          outdatedEnv = opts.env;
          return { status: 0, stdout: JSON.stringify({ formulae: [], casks: [] }), stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(outdatedEnv.NONINTERACTIVE, "1");
    assert.equal(outdatedEnv.HOMEBREW_NO_AUTO_UPDATE, "1");

    // 3. git clone passes GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never
    const agDirClone = path.join(tmpDir, "ag-clone");
    let gitEnv = null;
    installAccelerators({
      antigravityDir: agDirClone,
      skipRipgrep: true,
      env: { PATH: "/usr/bin:/bin" },
      spawnSyncFn: (cmd, args, opts) => {
        if (cmd === "git") {
          gitEnv = opts.env;
          return { status: 128, stdout: "", stderr: "offline" };
        }
        return { status: 1, stdout: "", stderr: "" };
      },
      logger: { log: () => {}, warn: () => {} },
    });
    assert.equal(gitEnv.GIT_TERMINAL_PROMPT, "0");
    assert.equal(gitEnv.GCM_INTERACTIVE, "never");
  });
});
