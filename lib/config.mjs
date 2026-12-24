import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const DEFAULT_NPM_TEST = 'echo "Error: no test specified" && exit 1';

function readTextIfRegularFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function detectDefaultBaseBranch(repoRoot) {
  try {
    const ref = execFileSync(
      "git",
      ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }
    ).trim();
    if (ref) {
      return ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
    }
  } catch {
    // origin/HEAD may not be configured in local/test repos.
  }

  for (const branch of ["main", "master"]) {
    try {
      execFileSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
        cwd: repoRoot,
        stdio: "ignore",
      });
      return branch;
    } catch {
      // Try next branch candidate.
    }
  }
  return "main";
}

function extractBacktickCommand(value) {
  const trimmed = value.trim();
  const bt = trimmed.match(/`([^`]+)`/);
  if (bt && bt[1].trim()) return bt[1].trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseAgentsMdCommands(repoRoot) {
  const result = { testCmd: null, formatCmd: null, lintCmd: null };
  const text = readTextIfRegularFile(path.join(repoRoot, "AGENTS.md"));
  if (!text) return result;

  const lines = text.split(/\r?\n/);
  let inCommandsSection = false;
  let sectionLevel = 0;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim().toLowerCase();
      if (/\bcommands\b/.test(title)) {
        inCommandsSection = true;
        sectionLevel = level;
      } else if (inCommandsSection && level <= sectionLevel) {
        inCommandsSection = false;
      }
      continue;
    }

    const testTagMatch = line.match(/<TEST_CMD>\s*[:=]\s*(.+)$/i);
    if (testTagMatch && !result.testCmd) {
      const cmd = extractBacktickCommand(testTagMatch[1]);
      if (cmd && cmd !== "<TEST_CMD>") result.testCmd = cmd;
      continue;
    }

    if (!inCommandsSection) continue;

    const itemMatch = line.match(/^\s*[-*]\s*\*{0,2}(test|lint|format|fmt|testcmd|lintcmd|formatcmd)\*{0,2}\s*[:=]\s*(.+)$/i);
    if (itemMatch) {
      const key = itemMatch[1].toLowerCase();
      const cmd = extractBacktickCommand(itemMatch[2]);
      if (!cmd) continue;
      if ((key === "test" || key === "testcmd") && !result.testCmd) {
        result.testCmd = cmd;
      } else if ((key === "lint" || key === "lintcmd") && !result.lintCmd) {
        result.lintCmd = cmd;
      } else if (
        (key === "format" || key === "fmt" || key === "formatcmd") &&
        !result.formatCmd
      ) {
        result.formatCmd = cmd;
      }
    }
  }

  return result;
}

function detectPackageManager(repoRoot) {
  if (fs.existsSync(path.join(repoRoot, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(repoRoot, "yarn.lock"))) return "yarn";
  if (
    fs.existsSync(path.join(repoRoot, "bun.lock")) ||
    fs.existsSync(path.join(repoRoot, "bun.lockb"))
  ) {
    return "bun";
  }
  return "npm";
}

export function detectStackCommands(repoRoot) {
  const result = { testCmd: null, formatCmd: null, lintCmd: null };

  const pkgText = readTextIfRegularFile(path.join(repoRoot, "package.json"));
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText);
      const scripts = pkg && typeof pkg === "object" ? pkg.scripts || {} : {};
      const pm = detectPackageManager(repoRoot);
      const runPrefix = pm === "yarn" ? "yarn" : `${pm} run`;

      if (
        typeof scripts.test === "string" &&
        scripts.test.trim() &&
        scripts.test.trim() !== DEFAULT_NPM_TEST
      ) {
        result.testCmd = pm === "yarn" ? "yarn test" : `${pm} test`;
      }
      if (typeof scripts.lint === "string" && scripts.lint.trim()) {
        result.lintCmd = `${runPrefix} lint`;
      }
      if (typeof scripts.format === "string" && scripts.format.trim()) {
        result.formatCmd = `${runPrefix} format`;
      }
      if (result.testCmd || result.lintCmd || result.formatCmd) {
        return result;
      }
    } catch {
      // Ignore malformed package.json during stack auto-detection.
    }
  }

  if (fs.existsSync(path.join(repoRoot, "Cargo.toml"))) {
    result.testCmd = "cargo test";
    return result;
  }
  if (fs.existsSync(path.join(repoRoot, "go.mod"))) {
    result.testCmd = "go test ./...";
    return result;
  }
  if (fs.existsSync(path.join(repoRoot, "pom.xml"))) {
    result.testCmd = "mvn test";
    return result;
  }
  if (fs.existsSync(path.join(repoRoot, "pyproject.toml"))) {
    result.testCmd = "pytest";
    return result;
  }

  return result;
}

function readGatesJson(repoRoot) {
  const configPath = path.join(repoRoot, ".neonskill", "gates.json");
  if (!fs.existsSync(configPath)) return null;
  const st = fs.lstatSync(configPath);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`Refusing to read non-regular or symlinked config: ${configPath}`);
  }
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid .neonskill/gates.json: expected a JSON object`);
  }
  return parsed;
}

export function loadGateConfig(repoRoot, cliOverrides = {}) {
  const fileConfig = readGatesJson(repoRoot) || {};
  const agentsCmds = parseAgentsMdCommands(repoRoot);
  const stackCmds = detectStackCommands(repoRoot);

  const pick = (key, allowEmpty = false) => {
    const cliVal = cliOverrides?.[key];
    if (typeof cliVal === "string" && (allowEmpty || cliVal.trim())) {
      return { value: cliVal.trim(), source: "cli" };
    }
    const cfgVal = fileConfig[key];
    if (typeof cfgVal === "string" && (allowEmpty || cfgVal.trim())) {
      return { value: cfgVal.trim(), source: "config" };
    }
    if (key in agentsCmds && agentsCmds[key]) {
      return { value: agentsCmds[key], source: "agents" };
    }
    if (key in stackCmds && stackCmds[key]) {
      return { value: stackCmds[key], source: "stack" };
    }
    return { value: null, source: "none" };
  };

  const testChoice = pick("testCmd");
  const lintChoice = pick("lintCmd");
  const formatChoice = pick("formatCmd");
  const baseChoice =
    typeof cliOverrides?.baseBranch === "string" && cliOverrides.baseBranch.trim()
      ? { value: cliOverrides.baseBranch.trim(), source: "cli" }
      : typeof fileConfig.baseBranch === "string" && fileConfig.baseBranch.trim()
        ? { value: fileConfig.baseBranch.trim(), source: "config" }
        : { value: detectDefaultBaseBranch(repoRoot), source: "git" };

  const secretScan =
    typeof cliOverrides?.secretScan === "boolean"
      ? cliOverrides.secretScan
      : typeof fileConfig.secretScan === "boolean"
        ? fileConfig.secretScan
        : true;

  const allowlistExtra = Array.isArray(fileConfig.allowlistExtra)
    ? fileConfig.allowlistExtra.filter((p) => typeof p === "string" && p.trim())
    : [];

  return {
    baseBranch: baseChoice.value,
    formatCmd: formatChoice.value,
    lintCmd: lintChoice.value,
    testCmd: testChoice.value,
    secretScan,
    allowlistExtra,
    sources: {
      baseBranch: baseChoice.source,
      formatCmd: formatChoice.source,
      lintCmd: lintChoice.source,
      testCmd: testChoice.source,
    },
  };
}

export function resolveActiveSpecPath(repoRoot, explicitSpecPath = null) {
  if (explicitSpecPath && String(explicitSpecPath).trim()) {
    const abs = path.isAbsolute(explicitSpecPath)
      ? explicitSpecPath
      : path.resolve(repoRoot, explicitSpecPath);
    return abs;
  }

  const candidates = [];
  for (const base of [path.join("docs", "specs"), path.join(".scratch", "specs")]) {
    const dir = path.join(repoRoot, base);
    if (!fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const specFile = path.join(dir, entry.name, "SPEC.md");
      if (fs.existsSync(specFile)) {
        candidates.push({ name: entry.name, path: specFile });
      }
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.name.localeCompare(a.name));
    return candidates[0].path;
  }

  const legacy = path.join(repoRoot, "SPEC.md");
  if (fs.existsSync(legacy)) return legacy;

  return null;
}
