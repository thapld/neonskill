#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatAcceleratorsSummary,
  inspectAccelerators,
  installAccelerators,
  updateAccelerators,
} from "../lib/accelerators.mjs";
import {
  archiveDecisions,
  installGitHooks,
  runGateDiff,
  runGateShip,
  runGateSpec,
} from "../lib/gate.mjs";
import { formatMeditateReport, runGateMeditate } from "../lib/meditate.mjs";
import { CARBON_HARD_QUOTAS, buildLiveRoutingReport } from "../lib/routing.mjs";
import { getRunStatus, resumeRun, startRun } from "../lib/runner.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const SKILLS_SRC = path.join(ROOT_DIR, "skills");
const AGENTS_SRC = path.join(ROOT_DIR, "agents");
const PLUGINS_SRC = path.join(ROOT_DIR, "plugins");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, "package.json");
const UPSTREAM_PACKAGE_URL =
  "https://raw.githubusercontent.com/thapld/neonskill/main/package.json";
const META_FILENAME = ".neonskill.json";
const SUBCOMMANDS = new Set([
  "install",
  "update",
  "check",
  "uninstall",
  "guide",
  "cheatsheet",
  "trust-harness",
  "gate",
  "run",
  "routing",
]);

process.stdout.on("error", (err) => {
  if (err?.code === "EPIPE") {
    process.exit(0);
  }
  throw err;
});

function getBundledVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, "utf8"));
    return pkg.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const BUNDLED_VERSION = getBundledVersion();

function printUsage() {
  console.log(`neonskill v${BUNDLED_VERSION} — Install, update, check, or remove the 12 neon-* skills, @verifier agent & opt-in neon-eval plugin for Antigravity, T3 Code, Orca, Claude Code & Codex

Usage:
  npx github:thapld/neonskill                       Install globally for Antigravity/T3 Code (~/.gemini/config/{skills,agents})
  npx github:thapld/neonskill --orca                Install globally for Orca shared agents (~/.agents/{skills,agents})
  npx github:thapld/neonskill --claude              Install globally for Claude Code (~/.claude/{skills,agents})
  npx github:thapld/neonskill --codex               Install globally for Codex CLI / App (~/.codex/skills)
  npx github:thapld/neonskill --target <t>          Target: antigravity | orca | universal | claude | codex | all
  npx github:thapld/neonskill --project [dir]       Install into <dir>/.agents/{skills,agents} (works in Antigravity, T3 Code & Orca)
  npx github:thapld/neonskill --with-eval-plugin    Opt in to installing/updating plugins/neon-eval (Antigravity / --project)
  npx github:thapld/neonskill --without-eval-plugin Opt out / remove plugins/neon-eval during install or update
  npx github:thapld/neonskill --trust-harness [dir] Record SHA-256 trust for <dir>/team/harness.json in user trust store
  npx --yes github:thapld/neonskill#main --update   Auto-detect installed targets & update (use #main / --yes to bypass npx cache)
  npx --yes github:thapld/neonskill#main --check    Check installed versions vs bundled & upstream main (exit 1 if outdated/legacy)
  npx github:thapld/neonskill --only neon-plan,...  Target only selected skills (skips agents/plugins to avoid partial wipes)
  npx github:thapld/neonskill --force               Back up & replace existing user-owned agent files (or force downgrade on update)
  npx github:thapld/neonskill --no-agents           Install, update, or uninstall without touching agents/verifier.md
  npx github:thapld/neonskill --no-plugins          Install, update, or uninstall without touching plugins (e.g. neon-eval)
  npx github:thapld/neonskill --no-agy-fast         Skip installing/updating agy-fast accelerator (Antigravity global)
  npx github:thapld/neonskill --no-ripgrep          Skip installing ripgrep (rg) accelerator (Antigravity global)
  npx github:thapld/neonskill --no-accelerators     Skip both agy-fast and ripgrep accelerators (or NEONSKILL_NO_ACCELERATORS=1)
  npx github:thapld/neonskill --uninstall --target <t>   Remove managed neon-* skills, managed agents & plugins (or --all-detected)
  npx github:thapld/neonskill --dry-run             Preview actions without writing or deleting files
  npx github:thapld/neonskill --guide               Print the full User Guide & Playbook (docs/GUIDE.md)
  npx github:thapld/neonskill --cheatsheet          Print the 1-page Quick Reference & Troubleshooting (docs/CHEATSHEET.md)
  npx github:thapld/neonskill --list                List bundled skills, agents, and plugins
  npx github:thapld/neonskill --version             Show bundled neonskill version
  npx github:thapld/neonskill --help                Show this help

Deterministic Gates (v3.0.0+):
  neonskill gate spec [--spec <p>] [--auto-archive] [--json]
                                                    Validate SPEC/DECISIONS/LESSONS budgets, Grill Status & Files Touched
  neonskill gate archive-decisions [--repo <dir>] [--max-bytes <n>] [--keep-entries <n>] [--dry-run] [--json]
                                                    Deterministically archive older DECISIONS.md entries into docs/decisions-archive/YYYY-MM.md
  neonskill gate diff [--spec <p>] [--format] [--no-test] [--json]
                                                    Check allowlist, deletions, secret scan & run lint/test in foreground
  neonskill gate ship [--spec <p>] [--execute] [--json]
                                                    Verify receipt/REVIEW.md/temp files & generate Draft PR body (--execute pushes/creates PR)
  neonskill gate install-hooks [--force] [--json]   Install managed .git/hooks/pre-push gate (backs up existing hook on --force)
  neonskill gate meditate [--repo <dir>] [--strict] [--json]
                                                    Read-only zero-token hygiene pre-scanner (AGENTS/DECISIONS/LESSONS/HANDOFF/MEMORY/skills)

Orchestration Runner (v3.0.0+):
  neonskill run start --goal "<g>" [--driver direct|orca] [--spec <p>] [--council] [--security-audit (implies --council)] [--dry-run] [--json]
  neonskill run resume [<run-id>] [--answers "<a|json>" | --answers-file <p>] [--council-resolved] [--approve-pr] [--execute] [--json]
  neonskill run status [<run-id>] [--json]

Live Model Routing (v3.2.0):
  neonskill routing check [--json]                  Probe live models across antigravity, claude & codex + T4 Design Council & T5 Security Advisors

Unified Updater (v3.2.5):
  neonskill update [--check] [--dry-run] [--json] [--target all|antigravity|orca|claude|codex] [--project <dir>] [--no-agy-fast] [--no-ripgrep] [--no-accelerators] [--with-eval-plugin]
  neon-update [same flags]                          Shorthand bin alias for neonskill update

Positional aliases:
  install | update | check | uninstall | guide | cheatsheet | trust-harness | gate | run | routing
`);
}

function printDoc(filename, label) {
  const docPath = path.join(DOCS_DIR, filename);
  if (!fs.existsSync(docPath)) {
    console.error(
      `Error: Bundled ${label} not found at ${docPath}.\nReinstall or update neonskill (v2.9.0+) to include docs/.`
    );
    process.exitCode = 1;
    return;
  }
  const content = fs.readFileSync(docPath, "utf8");
  process.stdout.write(content.endsWith("\n") ? content : `${content}\n`);
}

function getAvailableSkills() {
  return fs
    .readdirSync(SKILLS_SRC, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("neon-"))
    .map((d) => d.name)
    .sort();
}

function getAvailableAgents() {
  if (!fs.existsSync(AGENTS_SRC)) return [];
  return fs
    .readdirSync(AGENTS_SRC, { withFileTypes: true })
    .filter((d) => (d.isFile() || d.isSymbolicLink()) && d.name.endsWith(".md"))
    .map((d) => d.name)
    .sort();
}

function getAvailablePlugins() {
  if (!fs.existsSync(PLUGINS_SRC)) return [];
  return fs
    .readdirSync(PLUGINS_SRC, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        !d.name.startsWith(".") &&
        fs.existsSync(path.join(PLUGINS_SRC, d.name, "plugin.json"))
    )
    .map((d) => d.name)
    .sort();
}

function pathExists(targetPath) {
  return Boolean(fs.lstatSync(targetPath, { throwIfNoEntry: false }));
}

function isSymlinkPath(targetPath) {
  const st = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  return Boolean(st && st.isSymbolicLink());
}

function isInsideDir(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedBase, resolvedCandidate);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function shouldCopyPluginEntry(srcPath) {
  const base = path.basename(srcPath);
  return base !== "__pycache__" && base !== ".DS_Store" && !base.endsWith(".pyc");
}

function isSafeManagedSkillName(name) {
  return typeof name === "string" && /^neon-[a-z0-9-]+$/.test(name);
}

function isSafeManagedAgentName(name) {
  return typeof name === "string" && /^[a-z0-9-]+\.md$/.test(name);
}

function isSafeManagedPluginName(name) {
  return typeof name === "string" && /^neon-[a-z0-9-]+$/.test(name);
}

function getInstalledNeonSkills(skillsDir, availableSkills = getAvailableSkills()) {
  if (!skillsDir || !fs.existsSync(skillsDir)) return [];
  return availableSkills.filter((name) =>
    pathExists(path.join(skillsDir, name))
  );
}

function getInstalledAgents(agentsDir, availableAgents) {
  if (!agentsDir || !fs.existsSync(agentsDir)) return [];
  return availableAgents.filter((name) =>
    pathExists(path.join(agentsDir, name))
  );
}

function getInstalledPlugins(pluginsDir, availablePlugins) {
  if (!pluginsDir || !fs.existsSync(pluginsDir)) return [];
  return availablePlugins.filter((name) =>
    pathExists(path.join(pluginsDir, name))
  );
}

function readMeta(skillsDir) {
  const metaPath = path.join(skillsDir, META_FILENAME);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const raw = fs.readFileSync(metaPath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function writeMetaExplicit(
  skillsDir,
  managedSkills,
  managedAgents,
  managedPlugins,
  version = BUNDLED_VERSION
) {
  const metaPath = path.join(skillsDir, META_FILENAME);
  const payload = {
    version,
    skills: [...new Set(managedSkills.filter(isSafeManagedSkillName))].sort(),
    agents: [...new Set(managedAgents.filter(isSafeManagedAgentName))].sort(),
    plugins: [...new Set(managedPlugins.filter(isSafeManagedPluginName))].sort(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return metaPath;
}

function parseOnlyValue(raw) {
  const list = [
    ...new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    ),
  ];
  if (list.length === 0) {
    console.error("Error: --only requires at least one skill name.");
    process.exit(1);
  }
  return list;
}

function normalizeTarget(raw) {
  const val = (raw || "").trim().toLowerCase();
  if (val === "antigravity" || val === "t3" || val === "t3-code") {
    return "antigravity";
  }
  if (val === "orca" || val === "universal") return "orca";
  if (val === "claude" || val === "claude-code") return "claude";
  if (val === "codex" || val === "codex-cli") return "codex";
  if (val === "all") return "all";
  console.error(
    `Error: Unknown target '${raw}'. Use one of: antigravity, orca, universal, claude, codex, all.`
  );
  process.exit(1);
}

function deduplicateTargets(targets) {
  const seen = new Set();
  const unique = [];
  for (const t of targets) {
    const key = path.resolve(t.skillsDir);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(t);
    }
  }
  return unique;
}

function compareSemver(a, b) {
  if (!a || !b) return null;
  const pa = a.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10));
  const pb = b.replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10));
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

async function fetchUpstreamVersion(timeoutMs = 4000) {
  if (process.env.NEONSKILL_OFFLINE_CHECK === "1") return null;
  try {
    const res = await fetch(UPSTREAM_PACKAGE_URL, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}

function getCodexHome() {
  const envHome = (process.env.CODEX_HOME || "").trim();
  return envHome ? path.resolve(envHome) : path.join(os.homedir(), ".codex");
}

function getTrustFilePath() {
  const envTrust = (process.env.NEON_EVAL_TRUST_FILE || "").trim();
  return envTrust
    ? path.resolve(envTrust)
    : path.join(os.homedir(), ".config", "neonskill", "trusted.json");
}

function runTrustHarness(repoDirInput, dryRun) {
  const resolvedRepo = fs.existsSync(repoDirInput)
    ? fs.realpathSync(repoDirInput)
    : path.resolve(repoDirInput);
  const harnessPath = path.join(resolvedRepo, "team", "harness.json");
  if (isSymlinkPath(harnessPath) || !fs.existsSync(harnessPath)) {
    console.error(`Error: missing or symlinked harness file: ${harnessPath}`);
    process.exit(1);
  }
  let rawBuf;
  let parsed;
  try {
    rawBuf = fs.readFileSync(harnessPath);
    parsed = JSON.parse(rawBuf.toString("utf8"));
  } catch (err) {
    console.error(
      `Error: invalid JSON in ${harnessPath}: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`Error: ${harnessPath} must contain a JSON object.`);
    process.exit(1);
  }

  const fastCmd =
    typeof parsed.fastTestCmd === "string" ? parsed.fastTestCmd.trim() : "";
  const digest = crypto.createHash("sha256").update(rawBuf).digest("hex");
  const trustFile = getTrustFilePath();
  if (isSymlinkPath(trustFile)) {
    console.error(`Error: refusing to write symlinked trust file: ${trustFile}`);
    process.exit(1);
  }

  if (dryRun) {
    console.log(
      `[dry-run] Would trust ${harnessPath} (sha256=${digest}, fastTestCmd=${JSON.stringify(fastCmd)}) -> ${trustFile}`
    );
    return;
  }

  let data = {};
  if (fs.existsSync(trustFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(trustFile, "utf8"));
      if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        data = existing;
      }
    } catch {
      data = {};
    }
  }

  data[resolvedRepo] = {
    sha256: digest,
    harness: harnessPath,
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };

  const trustDir = path.dirname(trustFile);
  fs.mkdirSync(trustDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(trustDir, 0o700);
  fs.writeFileSync(trustFile, JSON.stringify(data, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.chmodSync(trustFile, 0o600);
  console.log(
    `Trusted ${harnessPath} (sha256=${digest}, fastTestCmd=${JSON.stringify(fastCmd)}) -> ${trustFile}`
  );
}

function getUninstallSkills(skillsDir, selectedSkills, onlyList) {
  if (onlyList) return onlyList;
  const meta = readMeta(skillsDir);
  if (meta && Array.isArray(meta.skills)) {
    const safe = [];
    for (const s of meta.skills) {
      if (isSafeManagedSkillName(s)) {
        safe.push(s);
      } else {
        console.error(
          `Warning: ignoring unsafe or non-managed skill entry in ${META_FILENAME}: ${String(s)}`
        );
      }
    }
    return [...new Set(safe)].sort();
  }
  return selectedSkills;
}

function getUninstallAgents(skillsDir) {
  const meta = readMeta(skillsDir);
  if (meta && Array.isArray(meta.agents)) {
    const safe = [];
    for (const a of meta.agents) {
      if (isSafeManagedAgentName(a)) {
        safe.push(a);
      } else {
        console.error(
          `Warning: ignoring unsafe agent entry in ${META_FILENAME}: ${String(a)}`
        );
      }
    }
    return [...new Set(safe)].sort();
  }
  // Never blindly delete user-owned verifier.md when .neonskill.json is absent.
  return [];
}

function getUninstallPlugins(skillsDir, availablePlugins) {
  const meta = readMeta(skillsDir);
  if (meta && Array.isArray(meta.plugins)) {
    const safe = [];
    for (const p of meta.plugins) {
      if (isSafeManagedPluginName(p)) {
        safe.push(p);
      } else {
        console.error(
          `Warning: ignoring unsafe plugin entry in ${META_FILENAME}: ${String(p)}`
        );
      }
    }
    return [...new Set(safe)].sort();
  }
  return availablePlugins;
}

function isTargetInstalled(t, availablePlugins) {
  return (
    pathExists(path.join(t.skillsDir, META_FILENAME)) ||
    getInstalledNeonSkills(t.skillsDir).length > 0 ||
    getInstalledPlugins(t.pluginsDir, availablePlugins).length > 0
  );
}

function buildStandardTargets(projectDir) {
  const antigravityTarget = {
    id: "antigravity",
    label: "Antigravity / T3 Code (~/.gemini/config)",
    mode: "global",
    antigravityDir: path.join(os.homedir(), ".gemini", "config"),
    skillsDir: path.join(os.homedir(), ".gemini", "config", "skills"),
    agentsDir: path.join(os.homedir(), ".gemini", "config", "agents"),
    pluginsDir: path.join(os.homedir(), ".gemini", "config", "plugins"),
  };
  const orcaTarget = {
    id: "orca",
    label: "Orca / Universal (~/.agents)",
    mode: "global",
    skillsDir: path.join(os.homedir(), ".agents", "skills"),
    agentsDir: path.join(os.homedir(), ".agents", "agents"),
    pluginsDir: null,
  };
  const claudeTarget = {
    id: "claude",
    label: "Claude Code (~/.claude)",
    mode: "global",
    skillsDir: path.join(os.homedir(), ".claude", "skills"),
    agentsDir: path.join(os.homedir(), ".claude", "agents"),
    pluginsDir: null,
  };
  const codexHome = getCodexHome();
  const codexLabelPath = (process.env.CODEX_HOME || "").trim()
    ? codexHome
    : "~/.codex";
  const codexTarget = {
    id: "codex",
    label: `Codex (${codexLabelPath})`,
    mode: "global",
    skillsDir: path.join(codexHome, "skills"),
    agentsDir: null,
    pluginsDir: null,
  };
  const projectTarget = {
    id: "project",
    label: `Project (${projectDir}/.agents)`,
    mode: "project",
    skillsDir: path.join(projectDir, ".agents", "skills"),
    agentsDir: path.join(projectDir, ".agents", "agents"),
    pluginsDir: path.join(projectDir, ".agents", "plugins"),
  };
  return {
    antigravityTarget,
    orcaTarget,
    claudeTarget,
    codexTarget,
    projectTarget,
  };
}

function resolveGlobalTargets(
  target,
  { antigravityTarget, orcaTarget, claudeTarget, codexTarget }
) {
  if (target === "all") {
    return [antigravityTarget, orcaTarget, claudeTarget, codexTarget];
  }
  if (target === "orca") return [orcaTarget];
  if (target === "claude") return [claudeTarget];
  if (target === "codex") return [codexTarget];
  return [antigravityTarget];
}

async function runCheck(
  checkTargets,
  availableSkills,
  availableAgents,
  availablePlugins
) {
  console.log(`neonskill bundled version: v${BUNDLED_VERSION}`);
  const upstreamVersion = await fetchUpstreamVersion(4000);
  if (upstreamVersion) {
    console.log(`Upstream main version:     v${upstreamVersion}`);
  } else {
    console.log(
      `Upstream main version:     unavailable (offline or unreachable; comparing against bundled v${BUNDLED_VERSION})`
    );
  }
  const latestVersion =
    upstreamVersion && compareSemver(upstreamVersion, BUNDLED_VERSION) > 0
      ? upstreamVersion
      : BUNDLED_VERSION;
  console.log("");

  let hasOutdatedOrLegacy = false;
  let anyInstalled = false;

  for (const t of checkTargets) {
    const installedSkills = getInstalledNeonSkills(t.skillsDir, availableSkills);
    const installedAgents = getInstalledAgents(t.agentsDir, availableAgents);
    const installedPlugins = getInstalledPlugins(t.pluginsDir, availablePlugins);
    const meta = readMeta(t.skillsDir);

    console.log(`${t.label}`);
    console.log(`  skillsDir: ${t.skillsDir}`);

    if (installedSkills.length === 0 && installedPlugins.length === 0 && !meta) {
      console.log(`  status:    not installed`);
      continue;
    }

    anyInstalled = true;
    const installedVersion =
      meta && typeof meta.version === "string" ? meta.version : null;
    const versionDisplay = installedVersion
      ? `v${installedVersion}`
      : "unknown (legacy — no .neonskill.json)";

    let statusNote = "up to date";
    if (!installedVersion) {
      statusNote = `legacy install -> v${latestVersion} available`;
      hasOutdatedOrLegacy = true;
    } else {
      const cmp = compareSemver(installedVersion, latestVersion);
      if (cmp !== null && cmp < 0) {
        statusNote = `outdated -> v${latestVersion} available`;
        hasOutdatedOrLegacy = true;
      } else if (cmp !== null && cmp > 0) {
        statusNote = `ahead of v${latestVersion}`;
      } else if (installedSkills.length < availableSkills.length) {
        statusNote = `partial (${installedSkills.length}/${availableSkills.length} skills)`;
      }
    }

    console.log(`  version:   ${versionDisplay} (${statusNote})`);
    const agentSummary = t.agentsDir
      ? `, ${installedAgents.length}/${availableAgents.length} agents`
      : "";
    const pluginSummary = t.pluginsDir
      ? `, ${installedPlugins.length}/${availablePlugins.length} plugins`
      : "";
    console.log(
      `  installed: ${installedSkills.length}/${availableSkills.length} skills${agentSummary}${pluginSummary}`
    );
    if (t.pluginsDir) {
      const pluginNames =
        installedPlugins.length > 0 ? installedPlugins.join(", ") : "none";
      console.log(`  plugins:   ${pluginNames} (${t.pluginsDir})`);
    }
    if (t.id === "antigravity" && t.mode === "global") {
      const accelInfo = inspectAccelerators({ antigravityDir: t.antigravityDir });
      console.log(`  accelerators: ${formatAcceleratorsSummary(accelInfo)}`);
    }
    if (meta?.updatedAt) {
      console.log(`  updatedAt: ${meta.updatedAt}`);
    }
  }

  console.log("");
  if (!anyInstalled) {
    console.log(
      "No neonskill installations found. Install with --global, --orca, --claude, --codex, --target all, or --project."
    );
  } else if (hasOutdatedOrLegacy) {
    console.log(
      "Update available. Run:\n  npx --yes github:thapld/neonskill#main --update\n  # or inside a cloned repo: ./install.sh --update"
    );
  } else {
    console.log(`All installed targets are at v${latestVersion}.`);
  }

  return hasOutdatedOrLegacy ? 1 : 0;
}

function readFlagValue(args, idx, name) {
  const arg = args[idx];
  const prefix = `${name}=`;
  if (arg.startsWith(prefix)) {
    return { value: arg.slice(prefix.length), nextIdx: idx };
  }
  const next = args[idx + 1];
  if (next === undefined || next.startsWith("--")) {
    throw new Error(`Option ${name} requires a value.`);
  }
  return { value: next, nextIdx: idx + 1 };
}

function parsePositiveInt(raw, flagName) {
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Option ${flagName} must be a positive integer (got "${raw}").`);
  }
  const n = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`Option ${flagName} must be a positive integer (got "${raw}").`);
  }
  return n;
}

function printGateUsage(sub = null) {
  const bySub = {
    spec: `Usage:\n  neonskill gate spec [--spec <path>] [--repo <dir>] [--auto-archive] [--json]`,
    "archive-decisions": `Usage:\n  neonskill gate archive-decisions [--repo <dir>] [--max-bytes <n>] [--keep-entries <n>] [--dry-run] [--json]`,
    diff: `Usage:\n  neonskill gate diff [--spec <path>] [--repo <dir>] [--base <branch>] [--format] [--no-test] [--test] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]`,
    ship: `Usage:\n  neonskill gate ship [--spec <path>] [--repo <dir>] [--base <branch>] [--title <title>] [--execute] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]`,
    "install-hooks": `Usage:\n  neonskill gate install-hooks [--repo <dir>] [--force] [--json]`,
    meditate: `Usage:\n  neonskill gate meditate [--repo <dir>] [--strict] [--json]`,
  };
  if (sub && bySub[sub]) {
    console.log(bySub[sub]);
    return;
  }
  console.log(
    `Usage:
  neonskill gate spec [--spec <path>] [--repo <dir>] [--auto-archive] [--json]
  neonskill gate archive-decisions [--repo <dir>] [--max-bytes <n>] [--keep-entries <n>] [--dry-run] [--json]
  neonskill gate diff [--spec <path>] [--repo <dir>] [--base <branch>] [--format] [--no-test] [--test] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]
  neonskill gate ship [--spec <path>] [--repo <dir>] [--base <branch>] [--title <title>] [--execute] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]
  neonskill gate install-hooks [--repo <dir>] [--force] [--json]
  neonskill gate meditate [--repo <dir>] [--strict] [--json]`
  );
}

const ALLOWED_GATE_FLAGS = {
  spec: new Set(["--repo", "--json", "--spec", "--auto-archive"]),
  "archive-decisions": new Set(["--repo", "--json", "--max-bytes", "--keep-entries", "--dry-run"]),
  diff: new Set(["--repo", "--json", "--spec", "--base", "--format", "--test", "--no-test", "--test-cmd", "--format-cmd", "--lint-cmd"]),
  ship: new Set(["--repo", "--json", "--spec", "--base", "--title", "--execute", "--test-cmd", "--format-cmd", "--lint-cmd"]),
  "install-hooks": new Set(["--repo", "--json", "--force"]),
  meditate: new Set(["--repo", "--json", "--strict"]),
};

function assertGateFlagAllowed(sub, flagName) {
  const allowed = ALLOWED_GATE_FLAGS[sub];
  if (!allowed || allowed.has(flagName)) return;
  if (
    sub === "spec" &&
    (flagName === "--dry-run" || flagName === "--max-bytes" || flagName === "--keep-entries")
  ) {
    throw new Error(
      `Option ${flagName} is not supported on "gate spec". Use: neonskill gate archive-decisions ${flagName}`
    );
  }
  throw new Error(`Option ${flagName} is not supported on "gate ${sub}".`);
}

function handleGateCommand(args) {
  const sub = args[1];
  if (!sub || sub === "-h" || sub === "--help") {
    printGateUsage();
    return;
  }
  // F18: Support --help / -h on all gate sub-subcommands.
  if (args.slice(2).some((a) => a === "-h" || a === "--help")) {
    printGateUsage(sub);
    return;
  }
  if (!ALLOWED_GATE_FLAGS[sub]) {
    throw new Error(
      `Unknown gate subcommand "${sub}". Use: spec | archive-decisions | diff | ship | install-hooks | meditate.`
    );
  }

  let repoRoot = process.cwd();
  let specPath = null;
  let jsonOut = false;
  let format = false;
  let testFlag = undefined;
  let noTest = false;
  let execute = false;
  let force = false;
  let autoArchive = false;
  let dryRun = false;
  let strict = false;
  let maxBytes = undefined;
  let keepEntries = undefined;
  let title = null;
  const cliOverrides = {};

  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      jsonOut = true;
    } else if (arg === "--format") {
      assertGateFlagAllowed(sub, "--format");
      format = true;
    } else if (arg === "--test") {
      assertGateFlagAllowed(sub, "--test");
      testFlag = true;
    } else if (arg === "--no-test") {
      assertGateFlagAllowed(sub, "--no-test");
      noTest = true;
      testFlag = false;
    } else if (arg === "--execute") {
      assertGateFlagAllowed(sub, "--execute");
      execute = true;
    } else if (arg === "--force" || arg === "-f") {
      assertGateFlagAllowed(sub, "--force");
      force = true;
    } else if (arg === "--auto-archive") {
      assertGateFlagAllowed(sub, "--auto-archive");
      autoArchive = true;
    } else if (arg === "--dry-run") {
      assertGateFlagAllowed(sub, "--dry-run");
      dryRun = true;
    } else if (arg === "--strict") {
      assertGateFlagAllowed(sub, "--strict");
      strict = true;
    } else if (arg === "--max-bytes" || arg.startsWith("--max-bytes=")) {
      assertGateFlagAllowed(sub, "--max-bytes");
      const r = readFlagValue(args, i, "--max-bytes");
      maxBytes = parsePositiveInt(r.value, "--max-bytes");
      i = r.nextIdx;
    } else if (arg === "--keep-entries" || arg.startsWith("--keep-entries=")) {
      assertGateFlagAllowed(sub, "--keep-entries");
      const r = readFlagValue(args, i, "--keep-entries");
      keepEntries = parsePositiveInt(r.value, "--keep-entries");
      i = r.nextIdx;
    } else if (arg === "--spec" || arg.startsWith("--spec=")) {
      assertGateFlagAllowed(sub, "--spec");
      const r = readFlagValue(args, i, "--spec");
      if (!r.value.trim()) {
        throw new Error("Option --spec requires a non-empty file path.");
      }
      specPath = r.value;
      i = r.nextIdx;
    } else if (arg === "--repo" || arg.startsWith("--repo=")) {
      assertGateFlagAllowed(sub, "--repo");
      const r = readFlagValue(args, i, "--repo");
      if (!r.value.trim()) {
        throw new Error("Option --repo requires a non-empty directory path.");
      }
      repoRoot = path.resolve(r.value);
      i = r.nextIdx;
    } else if (arg === "--base" || arg.startsWith("--base=")) {
      assertGateFlagAllowed(sub, "--base");
      const r = readFlagValue(args, i, "--base");
      cliOverrides.baseBranch = r.value;
      i = r.nextIdx;
    } else if (arg === "--test-cmd" || arg.startsWith("--test-cmd=")) {
      assertGateFlagAllowed(sub, "--test-cmd");
      const r = readFlagValue(args, i, "--test-cmd");
      cliOverrides.testCmd = r.value;
      i = r.nextIdx;
    } else if (arg === "--format-cmd" || arg.startsWith("--format-cmd=")) {
      assertGateFlagAllowed(sub, "--format-cmd");
      const r = readFlagValue(args, i, "--format-cmd");
      cliOverrides.formatCmd = r.value;
      i = r.nextIdx;
    } else if (arg === "--lint-cmd" || arg.startsWith("--lint-cmd=")) {
      assertGateFlagAllowed(sub, "--lint-cmd");
      const r = readFlagValue(args, i, "--lint-cmd");
      cliOverrides.lintCmd = r.value;
      i = r.nextIdx;
    } else if (arg === "--title" || arg.startsWith("--title=")) {
      assertGateFlagAllowed(sub, "--title");
      const r = readFlagValue(args, i, "--title");
      title = r.value;
      i = r.nextIdx;
    } else {
      throw new Error(`Unknown gate option: ${arg}`);
    }
  }

  let result;
  if (sub === "spec") {
    result = runGateSpec(repoRoot, specPath, { autoArchive });
  } else if (sub === "archive-decisions") {
    result = archiveDecisions({
      repoDir: repoRoot,
      maxBytes,
      keepEntries,
      dryRun,
    });
  } else if (sub === "diff") {
    result = runGateDiff(repoRoot, specPath, {
      format,
      test: testFlag,
      noTest,
      cliOverrides,
    });
  } else if (sub === "ship") {
    result = runGateShip(repoRoot, specPath, {
      execute,
      title,
      cliOverrides,
    });
  } else if (sub === "install-hooks") {
    result = installGitHooks(repoRoot, { force });
  } else if (sub === "meditate") {
    result = runGateMeditate(repoRoot);
  } else {
    throw new Error(
      `Unknown gate subcommand "${sub}". Use: spec | archive-decisions | diff | ship | install-hooks | meditate.`
    );
  }

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else if (sub === "meditate") {
    if (!result.ok) {
      console.error(`Error: ${result.error}`);
    } else {
      console.log(formatMeditateReport(result));
    }
  } else if (sub === "archive-decisions") {
    if (!result.ok) {
      console.error(`Error: ${result.error}`);
    } else if (!result.changed) {
      const maxBudgetBytes = maxBytes !== undefined ? maxBytes : 15 * 1024;
      const reason =
        result.reason === "missing"
          ? "DECISIONS.md not found"
          : result.afterBytes > maxBudgetBytes
            ? "could not reduce below budget — see warnings"
            : `DECISIONS.md already within budget (${result.beforeBytes} bytes, ${result.totalEntries} entries)`;
      console.log(`NOOP (gate archive-decisions): ${reason}`);
    } else {
      const prefix = result.dryRun ? "[dry-run] " : "";
      console.log(
        `${prefix}ARCHIVED (gate archive-decisions): ${result.beforeBytes} -> ${result.afterBytes} bytes (archived ${result.archivedCount}, kept ${result.keptEntries} of ${result.totalEntries} entries)`
      );
      for (const f of result.archiveFiles || []) {
        console.log(`  ${f.path} (+${f.addedCount})`);
      }
    }
    for (const w of result.warnings || []) console.warn(`  WARN: ${w}`);
  } else if (sub === "install-hooks") {
    if (result.ok) {
      console.log(`Installed managed pre-push hook: ${result.hookPath}`);
      if (result.backupPath) console.log(`Backed up prior hook to: ${result.backupPath}`);
      if (result.warning) console.warn(`  WARN: ${result.warning}`);
    } else {
      console.error(`Error: ${result.error}`);
    }
  } else {
    if (result.ok) {
      console.log(`PASS (${result.command}): ${result.specPath || repoRoot}`);
    } else {
      console.error(`FAIL (${result.command}): ${result.specPath || repoRoot}`);
    }
    if (sub === "spec" && result.autoArchive?.changed) {
      console.log(
        `  Auto-archived DECISIONS.md: ${result.autoArchive.beforeBytes} -> ${result.autoArchive.afterBytes} bytes (${result.autoArchive.archivedCount} archived, ${result.autoArchive.keptEntries} kept)`
      );
    }
    for (const w of result.warnings || []) console.warn(`  WARN: ${w}`);
    for (const e of result.errors || []) console.error(`  ERROR: ${e}`);
    if (sub === "diff" && result.receiptPath) {
      console.log(`  Receipt: ${result.receiptPath}`);
    }
    if (sub === "ship" && result.prBody) {
      console.log("\n--- Draft PR Body ---\n" + result.prBody);
      if (result.prUrl) console.log(`Draft PR created: ${result.prUrl}`);
    }
  }

  if (!result.ok) {
    process.exitCode = 1;
  } else if (sub === "meditate" && strict && result.hardBreaches.length > 0) {
    process.exitCode = 2;
  }
}

function printRunUsage(sub = null) {
  const bySub = {
    start: `Usage:\n  neonskill run start [--goal "<text>"] [--spec <path>] [--driver direct|orca] [--repo <dir>] [--base <branch>] [--max-rounds <n>] [--run-id <id>] [--item <n> | --auto-item] [--wait] [--allow-writes | --yolo] [--skip-grill] [--council] [--security-audit (implies --council)] [--dry-run] [--available-providers <csv>] [--allowed-models <csv>] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]`,
    resume: `Usage:\n  neonskill run resume [<run-id>] [--run-id <id>] [--answers "<text|json>" | --answers-file <path>] [--council-resolved] [--item <n>] [--wait] [--allow-writes | --yolo] [--approve-pr] [--execute] [--base <branch>] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--repo <dir>] [--dry-run] [--json]`,
    status: `Usage:\n  neonskill run status [<run-id>] [--run-id <id>] [--repo <dir>] [--json]`,
  };
  if (sub && bySub[sub]) {
    console.log(bySub[sub]);
    return;
  }
  console.log(
    `Usage:
  neonskill run start [--goal "<text>"] [--spec <path>] [--driver direct|orca] [--repo <dir>] [--base <branch>] [--max-rounds <n>] [--run-id <id>] [--item <n> | --auto-item] [--wait] [--allow-writes | --yolo] [--skip-grill] [--council] [--security-audit (implies --council)] [--dry-run] [--available-providers <csv>] [--allowed-models <csv>] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--json]
  neonskill run resume [<run-id>] [--run-id <id>] [--answers "<text|json>" | --answers-file <path>] [--council-resolved] [--item <n>] [--wait] [--allow-writes | --yolo] [--approve-pr] [--execute] [--base <branch>] [--test-cmd <cmd>] [--format-cmd <cmd>] [--lint-cmd <cmd>] [--repo <dir>] [--dry-run] [--json]
  neonskill run status [<run-id>] [--run-id <id>] [--repo <dir>] [--json]`
  );
}

function handleRunCommand(args) {
  const sub = args[1];
  if (!sub || sub === "-h" || sub === "--help") {
    printRunUsage();
    return;
  }
  // F18: Support --help / -h on all run sub-subcommands.
  if (args.slice(2).some((a) => a === "-h" || a === "--help")) {
    printRunUsage(sub);
    return;
  }

  let repoRoot = process.cwd();
  let runId = null;
  let goal = "";
  let specPath = null;
  let driver = "direct";
  let baseBranch = null;
  let maxRounds = 3;
  let skipGrill = false;
  let council = false;
  let securityAudit = false;
  let councilResolved = false;
  let dryRun = false;
  let jsonOut = false;
  let answers = null;
  let answersFile = null;
  let approvePr = false;
  let executeShip = false;
  let allowWrites = false;
  let itemId = null;
  let autoItem = false;
  let wait = false;
  let availableProviders = null;
  let allowedModels = null;
  const cliOverrides = {};

  let i = 2;
  if (
    (sub === "resume" || sub === "status") &&
    args[2] &&
    !args[2].startsWith("-")
  ) {
    runId = args[2];
    i = 3;
  }

  for (; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      jsonOut = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--skip-grill") {
      skipGrill = true;
    } else if (arg === "--council") {
      council = true;
    } else if (arg === "--security-audit") {
      securityAudit = true;
      // F7: --security-audit implies --council.
      council = true;
    } else if (arg === "--council-resolved") {
      councilResolved = true;
    } else if (arg === "--approve-pr") {
      approvePr = true;
    } else if (arg === "--execute") {
      executeShip = true;
    } else if (arg === "--allow-writes" || arg === "--yolo") {
      allowWrites = true;
    } else if (arg === "--auto-item") {
      autoItem = true;
    } else if (arg === "--wait") {
      wait = true;
    } else if (arg === "--item" || arg.startsWith("--item=")) {
      const r = readFlagValue(args, i, "--item");
      itemId = r.value;
      i = r.nextIdx;
    } else if (arg === "--repo" || arg.startsWith("--repo=")) {
      const r = readFlagValue(args, i, "--repo");
      repoRoot = path.resolve(r.value);
      i = r.nextIdx;
    } else if (arg === "--run-id" || arg.startsWith("--run-id=")) {
      const r = readFlagValue(args, i, "--run-id");
      runId = r.value;
      i = r.nextIdx;
    } else if (arg === "--goal" || arg.startsWith("--goal=")) {
      const r = readFlagValue(args, i, "--goal");
      goal = r.value;
      i = r.nextIdx;
    } else if (arg === "--spec" || arg.startsWith("--spec=")) {
      const r = readFlagValue(args, i, "--spec");
      specPath = r.value;
      i = r.nextIdx;
    } else if (arg === "--driver" || arg.startsWith("--driver=")) {
      const r = readFlagValue(args, i, "--driver");
      driver = r.value;
      i = r.nextIdx;
    } else if (arg === "--base" || arg.startsWith("--base=")) {
      const r = readFlagValue(args, i, "--base");
      baseBranch = r.value;
      cliOverrides.baseBranch = r.value;
      i = r.nextIdx;
    } else if (arg === "--max-rounds" || arg.startsWith("--max-rounds=")) {
      const r = readFlagValue(args, i, "--max-rounds");
      maxRounds = Number.parseInt(r.value, 10);
      i = r.nextIdx;
    } else if (arg === "--answers" || arg.startsWith("--answers=")) {
      const r = readFlagValue(args, i, "--answers");
      try {
        answers = JSON.parse(r.value);
      } catch {
        answers = r.value;
      }
      i = r.nextIdx;
    } else if (arg === "--answers-file" || arg.startsWith("--answers-file=")) {
      const r = readFlagValue(args, i, "--answers-file");
      answersFile = r.value;
      i = r.nextIdx;
    } else if (
      arg === "--available-providers" ||
      arg.startsWith("--available-providers=")
    ) {
      const r = readFlagValue(args, i, "--available-providers");
      availableProviders = r.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      i = r.nextIdx;
    } else if (
      arg === "--allowed-models" ||
      arg.startsWith("--allowed-models=")
    ) {
      const r = readFlagValue(args, i, "--allowed-models");
      const parsed = r.value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      // F15: Explicit --allowed-models "," or blank value MUST fail closed (never "allow everything").
      allowedModels = parsed.length > 0 ? parsed : [""];
      i = r.nextIdx;
    } else if (arg === "--test-cmd" || arg.startsWith("--test-cmd=")) {
      const r = readFlagValue(args, i, "--test-cmd");
      cliOverrides.testCmd = r.value;
      i = r.nextIdx;
    } else if (arg === "--format-cmd" || arg.startsWith("--format-cmd=")) {
      const r = readFlagValue(args, i, "--format-cmd");
      cliOverrides.formatCmd = r.value;
      i = r.nextIdx;
    } else if (arg === "--lint-cmd" || arg.startsWith("--lint-cmd=")) {
      const r = readFlagValue(args, i, "--lint-cmd");
      cliOverrides.lintCmd = r.value;
      i = r.nextIdx;
    } else {
      throw new Error(`Unknown run option: ${arg}`);
    }
  }

  let result;
  if (sub === "start") {
    result = startRun(repoRoot, {
      runId,
      goal,
      specPath,
      driver,
      baseBranch,
      maxRounds,
      skipGrill,
      council,
      securityAudit,
      dryRun,
      allowWrites,
      itemId,
      autoItem,
      wait,
      availableProviders,
      allowedModels,
      cliOverrides,
    });
  } else if (sub === "resume") {
    if (!runId) {
      throw new Error("neonskill run resume requires a <run-id>.");
    }
    // F22: Reject --council and --security-audit on resume so they never silently no-op.
    if (council || securityAudit) {
      throw new Error(
        "--council and --security-audit belong on 'neonskill run start', not 'neonskill run resume'."
      );
    }
    result = resumeRun(repoRoot, runId, {
      answers,
      answersFile,
      councilResolved,
      itemId,
      wait,
      allowWrites,
      approvePr,
      executeShip,
      dryRun,
      cliOverrides,
    });
  } else if (sub === "status") {
    result = getRunStatus(repoRoot, runId);
  } else {
    throw new Error(
      `Unknown run subcommand "${sub}". Use: start | resume | status.`
    );
  }

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else if (sub === "status" && !runId) {
    if (result.runs.length === 0) {
      console.log("No runs found.");
    } else {
      for (const r of result.runs) {
        console.log(`${r.runId}  stage=${r.stage}  status=${r.status}  driver=${r.driver}`);
      }
    }
  } else {
    console.log(
      `runId=${result.runId}  stage=${result.stage}  status=${result.status}  driver=${result.driver}`
    );
    if (result.council?.enabled) {
      const c = result.council;
      const leadLabel = c.lead ? `${c.lead.provider}:${c.lead.model} (${c.lead.effort})` : "n/a";
      const chalLabel = c.challenger
        ? `${c.challenger.provider}:${c.challenger.model} (${c.challenger.effort})`
        : "n/a";
      console.log(
        `  council: status=${c.status}  round=${c.round}/${c.maxRounds}  lead=${leadLabel}  challenger=${chalLabel}  crossProvider=${c.crossProvider}`
      );
      if (Array.isArray(c.unresolved) && c.unresolved.length > 0) {
        console.log("  unresolved:");
        for (const u of c.unresolved) {
          console.log(`    - ${u.id}${u.fileLine ? ` [${u.fileLine}]` : ""}: ${u.summary}`);
        }
      }
      if (result.status === "needs_owner" && Array.isArray(c.grillQuestions) && c.grillQuestions.length > 0) {
        console.log("  GRILL_QUESTIONS:");
        for (const [idx, q] of c.grillQuestions.entries()) {
          console.log(`    ${idx + 1}. ${q.question}`);
        }
      }
    }
    if (result.haltReason) console.error(`  haltReason: ${result.haltReason}`);
    if (result.escalationCommand) console.error(`  escalate: ${result.escalationCommand}`);
  }

  if (result.status === "failed" || result.status === "halted") {
    process.exitCode = 1;
  }
}

function printRoutingUsage(sub = null) {
  if (sub === "check") {
    console.log(`Usage:\n  neonskill routing check [--json]`);
    return;
  }
  console.log(`Usage:\n  neonskill routing check [--json]`);
}

function formatProviderCell(entries) {
  if (!entries || entries.length === 0) return "-";
  return entries.map((e) => `${e.model} (${e.effort})`).join(", ");
}

function handleRoutingCommand(args) {
  const sub = args[1];
  if (!sub || sub === "-h" || sub === "--help") {
    printRoutingUsage();
    return;
  }
  if (args.slice(2).some((a) => a === "-h" || a === "--help")) {
    printRoutingUsage(sub);
    return;
  }
  if (sub !== "check") {
    throw new Error(`Unknown routing subcommand "${sub}". Use: check.`);
  }

  let jsonOut = false;
  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      jsonOut = true;
    } else {
      throw new Error(`Unknown routing option: ${arg}`);
    }
  }

  const report = buildLiveRoutingReport();
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`neonskill v${BUNDLED_VERSION} — Live Model Routing Check`);
  console.log("");
  console.log("Providers:");
  for (const [prov, info] of Object.entries(report.providers)) {
    if (info.ok) {
      console.log(
        `  ${prov.padEnd(12)} ok (${info.modelCount} models, default: ${info.defaultModel || "n/a"})`
      );
    } else {
      console.log(`  ${prov.padEnd(12)} unavailable (static fallback: ${info.error})`);
    }
  }
  console.log("");
  console.log("Resolved Latest Models by Tier:");
  console.log(
    `  ${"Tier".padEnd(6)} ${"Primary".padEnd(32)} ${"Antigravity".padEnd(36)} ${"Claude".padEnd(38)} Codex`
  );
  for (const tier of [1, 2, 3, 4, 5]) {
    const row = report.tiers[tier];
    const primary = row?.primary
      ? `${row.primary.provider}:${row.primary.model} (${row.primary.effort})`
      : row?.error || "unavailable";
    const byProv = row?.byProvider || {};
    console.log(
      `  ${`T${tier}`.padEnd(6)} ${primary.padEnd(32)} ${formatProviderCell(byProv.antigravity).padEnd(36)} ${formatProviderCell(byProv.claude).padEnd(38)} ${formatProviderCell(byProv.codex)}`
    );
  }
  const dc = report.designCouncil;
  console.log("");
  console.log("Design Council (T4):");
  if (dc) {
    const lead = dc.lead
      ? `${dc.lead.provider}:${dc.lead.model} (${dc.lead.effort})`
      : dc.error || "unavailable";
    const challenger = dc.challenger
      ? `${dc.challenger.provider}:${dc.challenger.model} (${dc.challenger.effort})`
      : "unavailable";
    const cross = dc.crossProvider
      ? "yes"
      : `no${dc.fallbackReason ? ` (${dc.fallbackReason})` : ""}`;
    const advisors =
      Array.isArray(dc.securityAdvisors) && dc.securityAdvisors.length > 0
        ? dc.securityAdvisors.map((a) => `${a.provider}:${a.model} (${a.effort})`).join(", ")
        : "none";
    const q = report.carbonQuotas || dc.carbonQuotas || CARBON_HARD_QUOTAS;
    console.log(`  Lead:                ${lead}`);
    console.log(`  Challenger:          ${challenger}`);
    console.log(`  Cross-Provider:      ${cross}`);
    console.log(`  Max Rounds:          ${dc.maxRounds ?? 2}`);
    console.log(`  Security Advisors:   ${advisors} (prefer claude:fable <${q.claudeFableWeeklyQuotaCeilingPct}% weekly)`);
    console.log(
      `  Carbon hard limits:  <=${q.maxRunsPerDeliverable} run/PR, <=${q.maxToolCalls} tool calls, <=${q.maxScopedFiles} files or git diff; re-verify on ${q.reverifyModel}`
    );
    console.log(`  Carbon banned tasks: ${q.bannedTaskClasses.join(", ")}`);
  } else {
    console.log("  unavailable");
  }
  if (report.unavailableProviders.length > 0) {
    console.log("");
    console.log(
      `Note: Unavailable provider(s) fell back to static defaults: ${report.unavailableProviders.join(", ")}`
    );
  }
}

function printUpdateUsage() {
  console.log(`Usage:
  neonskill update [--check] [--dry-run] [--json] [--target all|antigravity|orca|claude|codex] [--project <dir>] [--no-agy-fast] [--no-ripgrep] [--no-accelerators] [--with-eval-plugin] [--without-eval-plugin] [--force] [--no-agents] [--no-plugins]
  neon-update [same flags]

Defaults to currently installed global targets (or all 4 if none are installed); pass --target all to install/update all 4 global targets.`);
}

function buildUpdateTargetStatus(t, availableSkills, availableAgents, availablePlugins, latestVersion) {
  const installedSkills = getInstalledNeonSkills(t.skillsDir, availableSkills);
  const installedAgents = getInstalledAgents(t.agentsDir, availableAgents);
  const installedPlugins = getInstalledPlugins(t.pluginsDir, availablePlugins);
  const meta = readMeta(t.skillsDir);
  const installed = installedSkills.length > 0 || installedPlugins.length > 0 || Boolean(meta);
  const installedVersion = meta && typeof meta.version === "string" ? meta.version : null;

  let status = "not_installed";
  if (installed) {
    if (!installedVersion) {
      status = "legacy";
    } else {
      const cmp = compareSemver(installedVersion, latestVersion);
      if (cmp !== null && cmp < 0) status = "outdated";
      else if (cmp !== null && cmp > 0) status = "ahead";
      else if (installedSkills.length < availableSkills.length) status = "partial";
      else status = "up_to_date";
    }
  }

  return {
    id: t.id || t.mode,
    label: t.label,
    mode: t.mode,
    skillsDir: t.skillsDir,
    installed,
    version: installedVersion,
    status,
    skills: { installed: installedSkills.length, total: availableSkills.length },
    agents: t.agentsDir ? { installed: installedAgents.length, total: availableAgents.length } : null,
    plugins: t.pluginsDir
      ? { installed: installedPlugins.length, total: availablePlugins.length, names: installedPlugins }
      : null,
  };
}

function syncTargetInstall({
  action,
  targetInfo,
  mode,
  selectedSkills,
  availableAgents,
  availablePlugins,
  manageAgentsBase,
  managePluginsBase,
  onlyList,
  dryRun,
  force,
  withEvalPlugin,
  withoutEvalPlugin,
  skipPlugins,
  logger = console,
}) {
  const log = logger && typeof logger.log === "function" ? (m) => logger.log(m) : () => {};
  const warn = logger && typeof logger.warn === "function" ? (m) => logger.warn(m) : () => {};
  const errLog = logger && typeof logger.error === "function" ? (m) => logger.error(m) : () => {};

  const { skillsDir, agentsDir, pluginsDir } = targetInfo;
  const targetMode = targetInfo.mode || mode;
  const manageAgents = manageAgentsBase && Boolean(agentsDir);
  const managePlugins = managePluginsBase && Boolean(pluginsDir);
  const prevMeta = readMeta(skillsDir);

  if (action === "update" && prevMeta?.version && !force) {
    const cmp = compareSemver(prevMeta.version, BUNDLED_VERSION);
    if (cmp !== null && cmp > 0) {
      warn(
        `Warning: ${skillsDir} is at newer version v${prevMeta.version} (> bundled v${BUNDLED_VERSION}); skipping downgrade (pass --force to overwrite).`
      );
      return {
        status: "skipped_newer",
        version: prevMeta.version,
        skillsCount: selectedSkills.length,
        plugins: Array.isArray(prevMeta?.plugins) ? prevMeta.plugins : [],
      };
    }
  }

  const prevManagedSkills = Array.isArray(prevMeta?.skills) ? prevMeta.skills : [];
  const prevManagedAgents = Array.isArray(prevMeta?.agents) ? prevMeta.agents : [];
  const prevManagedPlugins = Array.isArray(prevMeta?.plugins) ? prevMeta.plugins : [];

  const verb = action === "update" ? "Updating" : "Installing";
  const doneVerb = action === "update" ? "updated" : "installed";
  const wouldVerb = action === "update" ? "would update" : "would install";
  log(
    `${dryRun ? "[dry-run] " : ""}${verb} ${selectedSkills.length} skill(s) (v${BUNDLED_VERSION}, ${targetMode}) -> ${skillsDir}`
  );
  if (!dryRun) {
    fs.mkdirSync(skillsDir, { recursive: true });
  }
  for (const name of selectedSkills) {
    const src = path.join(SKILLS_SRC, name);
    const dst = path.join(skillsDir, name);
    if (dryRun) {
      log(`  ${wouldVerb} ${name} -> ${dst}`);
    } else {
      fs.rmSync(dst, { recursive: true, force: true });
      fs.cpSync(src, dst, {
        recursive: true,
        force: true,
        filter: shouldCopyPluginEntry,
      });
      log(`  ${doneVerb} ${name} -> ${dst}`);
    }
  }

  if (action === "update" && !onlyList && prevManagedSkills.length > 0) {
    const orphans = [...new Set(prevManagedSkills)].filter(
      (name) => !selectedSkills.includes(name)
    );
    for (const name of orphans) {
      if (!isSafeManagedSkillName(name)) {
        errLog(
          `  skip orphan cleanup (unsafe or non-neon skill name) ${name}`
        );
        continue;
      }
      const dst = path.join(skillsDir, name);
      if (!isInsideDir(skillsDir, dst) || !pathExists(dst)) continue;
      if (dryRun) {
        log(`  would remove orphan skill ${name} -> ${dst}`);
      } else {
        fs.rmSync(dst, { recursive: true, force: true });
        log(`  removed orphan skill ${name} -> ${dst}`);
      }
    }
  }

  const nextManagedAgents = [];
  if (manageAgents) {
    log(
      `${dryRun ? "[dry-run] " : ""}${verb} ${availableAgents.length} agent(s) (${targetMode}) -> ${agentsDir}`
    );
    if (!dryRun) {
      fs.mkdirSync(agentsDir, { recursive: true });
    }
    for (const file of availableAgents) {
      const src = path.join(AGENTS_SRC, file);
      const dst = path.join(agentsDir, file);
      const alreadyExists = pathExists(dst);
      const managedBefore = prevManagedAgents.includes(file);

      if (alreadyExists && !managedBefore && !force) {
        warn(
          `  warning: skipped ${file} -> ${dst} (existing user-owned file not managed in ${META_FILENAME}; pass --force to back up and replace)`
        );
        continue;
      }

      if (alreadyExists && !managedBefore && force) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const backupPath = `${dst}.bak-${stamp}`;
        if (dryRun) {
          log(
            `  would back up ${file} -> ${backupPath} and replace -> ${dst}`
          );
        } else {
          fs.renameSync(dst, backupPath);
          fs.copyFileSync(src, dst);
          log(
            `  backed up ${file} -> ${backupPath} and ${doneVerb} -> ${dst}`
          );
        }
        nextManagedAgents.push(file);
        continue;
      }

      if (dryRun) {
        log(`  ${wouldVerb} ${file} -> ${dst}`);
      } else {
        fs.rmSync(dst, { force: true });
        fs.copyFileSync(src, dst);
        log(`  ${doneVerb} ${file} -> ${dst}`);
      }
      nextManagedAgents.push(file);
    }

    if (action === "update" && prevManagedAgents.length > 0) {
      const orphanAgents = [...new Set(prevManagedAgents)].filter(
        (file) => !availableAgents.includes(file)
      );
      for (const file of orphanAgents) {
        if (!isSafeManagedAgentName(file)) continue;
        const dst = path.join(agentsDir, file);
        if (!isInsideDir(agentsDir, dst) || !pathExists(dst)) continue;
        if (dryRun) {
          log(`  would remove orphan agent ${file} -> ${dst}`);
        } else {
          fs.rmSync(dst, { force: true });
          log(`  removed orphan agent ${file} -> ${dst}`);
        }
      }
    }
  } else if (agentsDir) {
    for (const file of prevManagedAgents) {
      if (
        isSafeManagedAgentName(file) &&
        pathExists(path.join(agentsDir, file))
      ) {
        nextManagedAgents.push(file);
      }
    }
  }

  const nextManagedPlugins = [];
  if (managePlugins) {
    const selectedPlugins = availablePlugins.filter((name) => {
      if (withoutEvalPlugin && name === "neon-eval") return false;
      if (name === "neon-eval") {
        return withEvalPlugin || prevManagedPlugins.includes("neon-eval");
      }
      return true;
    });

    if (withoutEvalPlugin) {
      const dst = path.join(pluginsDir, "neon-eval");
      if (
        isInsideDir(pluginsDir, dst) &&
        pathExists(dst) &&
        (prevManagedPlugins.includes("neon-eval") || pathExists(dst))
      ) {
        if (dryRun) {
          log(`  would remove neon-eval (--without-eval-plugin) -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          log(`  removed neon-eval (--without-eval-plugin) -> ${dst}`);
        }
      }
    } else if (
      availablePlugins.includes("neon-eval") &&
      !selectedPlugins.includes("neon-eval")
    ) {
      log(
        `  skip opt-in plugin neon-eval (pass --with-eval-plugin to install)`
      );
    }

    if (selectedPlugins.length > 0) {
      log(
        `${dryRun ? "[dry-run] " : ""}${verb} ${selectedPlugins.length} plugin(s) (${targetMode}) -> ${pluginsDir}`
      );
      if (!dryRun) {
        fs.mkdirSync(pluginsDir, { recursive: true });
      }
      for (const name of selectedPlugins) {
        const src = path.join(PLUGINS_SRC, name);
        const dst = path.join(pluginsDir, name);
        if (dryRun) {
          log(`  ${wouldVerb} ${name} -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          fs.cpSync(src, dst, {
            recursive: true,
            force: true,
            filter: shouldCopyPluginEntry,
          });
          log(`  ${doneVerb} ${name} -> ${dst}`);
        }
        nextManagedPlugins.push(name);
      }
    }

    if (action === "update" && prevManagedPlugins.length > 0) {
      const orphanPlugins = [...new Set(prevManagedPlugins)].filter(
        (name) => !availablePlugins.includes(name)
      );
      for (const name of orphanPlugins) {
        if (!isSafeManagedPluginName(name)) continue;
        const dst = path.join(pluginsDir, name);
        if (!isInsideDir(pluginsDir, dst) || !pathExists(dst)) continue;
        if (dryRun) {
          log(`  would remove orphan plugin ${name} -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          log(`  removed orphan plugin ${name} -> ${dst}`);
        }
      }
    }
  } else if (pluginsDir) {
    const removeEvalOnOptOut =
      !onlyList &&
      (skipPlugins || withoutEvalPlugin) &&
      prevManagedPlugins.includes("neon-eval");
    if (removeEvalOnOptOut) {
      const dst = path.join(pluginsDir, "neon-eval");
      const flagLabel = withoutEvalPlugin
        ? "--without-eval-plugin"
        : "--no-plugins";
      if (isInsideDir(pluginsDir, dst) && pathExists(dst)) {
        if (dryRun) {
          log(`  would remove neon-eval (${flagLabel}) -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          log(`  removed neon-eval (${flagLabel}) -> ${dst}`);
        }
      }
    }
    for (const name of prevManagedPlugins) {
      if (removeEvalOnOptOut && name === "neon-eval") continue;
      if (
        isSafeManagedPluginName(name) &&
        pathExists(path.join(pluginsDir, name))
      ) {
        nextManagedPlugins.push(name);
      }
    }
  }

  const nextManagedSkills = onlyList
    ? [
        ...new Set([
          ...prevManagedSkills.filter(
            (s) =>
              isSafeManagedSkillName(s) &&
              pathExists(path.join(skillsDir, s))
          ),
          ...selectedSkills,
        ]),
      ]
    : selectedSkills;

  const metaPath = path.join(skillsDir, META_FILENAME);
  if (dryRun) {
    log(
      `  would write ${META_FILENAME} (v${BUNDLED_VERSION}) -> ${metaPath}`
    );
  } else {
    writeMetaExplicit(
      skillsDir,
      nextManagedSkills,
      nextManagedAgents,
      nextManagedPlugins,
      BUNDLED_VERSION
    );
    log(
      `  wrote ${META_FILENAME} (v${BUNDLED_VERSION}) -> ${metaPath}`
    );
  }

  return {
    status: dryRun ? "would_update" : "updated",
    version: BUNDLED_VERSION,
    skillsCount: nextManagedSkills.length,
    agents: nextManagedAgents,
    plugins: nextManagedPlugins,
  };
}

async function handleUpdateCommand(args) {
  let checkOnly = false;
  let dryRun = false;
  let jsonOut = false;
  let target = "all";
  let sawTargetFlag = false;
  let sawProjectFlag = false;
  let projectDir = process.cwd();
  let projectExplicit = false;
  let skipAgyFast = false;
  let skipRipgrep = false;
  let skipAccelerators = false;
  let withEvalPlugin = false;
  let withoutEvalPlugin = false;
  let skipAgents = false;
  let skipPlugins = false;
  let force = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      printUpdateUsage();
      return;
    } else if (arg === "--check") {
      checkOnly = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      jsonOut = true;
    } else if (arg === "--target" || arg === "-t") {
      const r = readFlagValue(args, i, "--target");
      target = normalizeTarget(r.value);
      sawTargetFlag = true;
      i = r.nextIdx;
    } else if (arg.startsWith("--target=")) {
      target = normalizeTarget(arg.slice("--target=".length));
      sawTargetFlag = true;
    } else if (arg === "--project" || arg === "-p") {
      sawProjectFlag = true;
      const next = args[i + 1];
      if (next && !next.startsWith("-")) {
        projectDir = path.resolve(next);
        projectExplicit = true;
        i++;
      } else {
        projectDir = process.cwd();
      }
    } else if (arg.startsWith("--project=")) {
      sawProjectFlag = true;
      const val = arg.slice("--project=".length);
      projectDir = path.resolve(val || ".");
      projectExplicit = Boolean(val);
    } else if (arg === "--no-agy-fast") {
      skipAgyFast = true;
    } else if (arg === "--no-ripgrep") {
      skipRipgrep = true;
    } else if (arg === "--no-accelerators") {
      skipAccelerators = true;
    } else if (arg === "--with-eval-plugin") {
      withEvalPlugin = true;
      withoutEvalPlugin = false;
    } else if (arg === "--without-eval-plugin") {
      withoutEvalPlugin = true;
      withEvalPlugin = false;
    } else if (arg === "--no-agents") {
      skipAgents = true;
    } else if (arg === "--no-plugins") {
      skipPlugins = true;
    } else if (arg === "--force" || arg === "-f") {
      force = true;
    } else {
      throw new Error(`Unknown update option: ${arg}`);
    }
  }

  if (sawProjectFlag && sawTargetFlag) {
    throw new Error(
      "--project cannot be combined with --target."
    );
  }
  if (withEvalPlugin && skipPlugins) {
    throw new Error(
      "--with-eval-plugin cannot be combined with --no-plugins."
    );
  }
  if (sawProjectFlag && projectExplicit && !fs.existsSync(projectDir)) {
    throw new Error(
      `Target project directory does not exist: ${projectDir}`
    );
  }

  const availableSkills = getAvailableSkills();
  const availableAgents = getAvailableAgents();
  const availablePlugins = getAvailablePlugins();
  const standardTargets = buildStandardTargets(projectDir);
  const mode = sawProjectFlag ? "project" : "global";
  let destTargets;
  if (mode === "project") {
    destTargets = [standardTargets.projectTarget];
  } else if (sawTargetFlag) {
    destTargets = resolveGlobalTargets(target, standardTargets);
  } else {
    const allGlobal = resolveGlobalTargets("all", standardTargets);
    const detected = allGlobal.filter((t) =>
      isTargetInstalled(t, availablePlugins)
    );
    destTargets = detected.length > 0 ? detected : allGlobal;
  }
  const antigravityGlobal = destTargets.find(
    (t) => t.id === "antigravity" && t.mode === "global"
  );

  if (checkOnly) {
    const upstreamVersion = await fetchUpstreamVersion(4000);
    const latestVersion =
      upstreamVersion && compareSemver(upstreamVersion, BUNDLED_VERSION) > 0
        ? upstreamVersion
        : BUNDLED_VERSION;
    const targetStatuses = destTargets.map((t) =>
      buildUpdateTargetStatus(
        t,
        availableSkills,
        availableAgents,
        availablePlugins,
        latestVersion
      )
    );
    const accelResult =
      antigravityGlobal && !skipAccelerators
        ? updateAccelerators({
            antigravityDir: antigravityGlobal.antigravityDir,
            checkOnly: true,
            dryRun,
            skipAgyFast,
            skipRipgrep,
            logger: jsonOut ? { log: () => {}, warn: () => {} } : console,
          })
        : null;

    const targetsUpToDate = targetStatuses.every(
      (t) => !t.installed || t.status === "up_to_date" || t.status === "ahead"
    );
    const accelUpToDate =
      !accelResult ||
      accelResult.skipped ||
      ((accelResult.agyFast.status === "up_to_date" ||
        accelResult.agyFast.status === "skipped") &&
        (accelResult.ripgrep.status === "up_to_date" ||
          accelResult.ripgrep.status === "skipped"));

    const payload = {
      ok: true,
      command: "update",
      checkOnly: true,
      dryRun: Boolean(dryRun),
      bundledVersion: BUNDLED_VERSION,
      upstreamVersion,
      upToDate: targetsUpToDate && accelUpToDate,
      targets: targetStatuses,
      accelerators: accelResult,
    };

    if (jsonOut) {
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    console.log(`neonskill update --check (bundled v${BUNDLED_VERSION})`);
    if (upstreamVersion) {
      console.log(`Upstream main version: v${upstreamVersion}`);
    }
    console.log("");
    for (const t of targetStatuses) {
      const ver = t.version ? `v${t.version}` : t.installed ? "legacy" : "not installed";
      const pluginText = t.plugins
        ? `, ${t.plugins.installed}/${t.plugins.total} plugins`
        : "";
      console.log(
        `  ${t.label}: ${ver} (${t.status}) — ${t.skills.installed}/${t.skills.total} skills${pluginText}`
      );
    }
    if (accelResult) {
      console.log("");
      console.log(
        `  agy-fast: ${accelResult.agyFast.status}${accelResult.agyFast.current ? ` v${accelResult.agyFast.current}` : ""}${accelResult.agyFast.latest ? ` (latest v${accelResult.agyFast.latest})` : ""}${accelResult.agyFast.rulesProfile ? ` [${accelResult.agyFast.rulesProfile}]` : ""}`
      );
      console.log(
        `  ripgrep:  ${accelResult.ripgrep.status}${accelResult.ripgrep.current ? ` v${accelResult.ripgrep.current}` : ""}${accelResult.ripgrep.latest ? ` (latest v${accelResult.ripgrep.latest})` : ""}`
      );
    }
    console.log("");
    console.log(
      payload.upToDate
        ? "Everything is up to date."
        : "Updates available. Run: neonskill update"
    );
    return;
  }

  const logger = jsonOut
    ? { log: () => {}, warn: () => {}, error: () => {} }
    : console;
  const manageAgentsBase = !skipAgents && availableAgents.length > 0;
  const managePluginsBase = !skipPlugins && availablePlugins.length > 0;
  const targetResults = [];

  for (const targetInfo of destTargets) {
    const res = syncTargetInstall({
      action: "update",
      targetInfo,
      mode,
      selectedSkills: availableSkills,
      availableAgents,
      availablePlugins,
      manageAgentsBase,
      managePluginsBase,
      onlyList: null,
      dryRun,
      force,
      withEvalPlugin,
      withoutEvalPlugin,
      skipPlugins,
      logger,
    });
    targetResults.push({
      id: targetInfo.id || targetInfo.mode,
      label: targetInfo.label,
      skillsDir: targetInfo.skillsDir,
      ...res,
    });
  }

  const accelResult =
    antigravityGlobal && !skipAccelerators
      ? updateAccelerators({
          antigravityDir: antigravityGlobal.antigravityDir,
          dryRun,
          checkOnly: false,
          skipAgyFast,
          skipRipgrep,
          logger,
        })
      : null;

  const payload = {
    ok: true,
    command: "update",
    checkOnly: false,
    dryRun: Boolean(dryRun),
    bundledVersion: BUNDLED_VERSION,
    targets: targetResults,
    accelerators: accelResult,
  };

  if (jsonOut) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (skipAccelerators) {
    console.log(`${dryRun ? "[dry-run] " : ""}Skipped accelerators (--no-accelerators).`);
  }
  console.log(
    dryRun
      ? "Dry-run complete. No files were written or deleted."
      : `Update complete (v${BUNDLED_VERSION}).`
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "update") {
    await handleUpdateCommand(args);
    return;
  }
  if (args[0] === "gate") {
    handleGateCommand(args);
    return;
  }
  if (args[0] === "run") {
    handleRunCommand(args);
    return;
  }
  if (args[0] === "routing") {
    handleRoutingCommand(args);
    return;
  }
  let action = "install";
  let mode = "global";
  let target = "antigravity";
  let hasExplicitTarget = false;
  let sawGlobalTargetFlag = false;
  let sawProjectFlag = false;
  let allDetected = false;
  let projectDir = process.cwd();
  let projectExplicit = false;
  let trustDir = process.cwd();
  let dryRun = false;
  let force = false;
  let withEvalPlugin = false;
  let withoutEvalPlugin = false;
  let skipAgents = false;
  let skipPlugins = false;
  let skipAgyFast = false;
  let skipRipgrep = false;
  let skipAccelerators = false;
  let onlyList = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else if (arg === "-v" || arg === "--version") {
      console.log(BUNDLED_VERSION);
      process.exit(0);
    } else if (arg === "--guide" || arg === "guide") {
      printDoc("GUIDE.md", "User Guide");
      return;
    } else if (arg === "--cheatsheet" || arg === "cheatsheet") {
      printDoc("CHEATSHEET.md", "Cheatsheet");
      return;
    } else if (arg === "--list") {
      console.log("Skills:");
      for (const s of getAvailableSkills()) console.log(`  ${s}`);
      console.log("Agents:");
      for (const a of getAvailableAgents()) console.log(`  ${a}`);
      console.log("Plugins:");
      for (const p of getAvailablePlugins()) console.log(`  ${p}`);
      process.exit(0);
    } else if (arg === "install") {
      action = "install";
    } else if (arg === "--update" || arg === "update") {
      action = "update";
    } else if (arg === "--check" || arg === "check") {
      action = "check";
    } else if (arg === "--uninstall" || arg === "uninstall") {
      action = "uninstall";
    } else if (arg === "--trust-harness" || arg === "trust-harness") {
      action = "trust-harness";
      const next = args[i + 1];
      if (
        next &&
        !next.startsWith("-") &&
        (!SUBCOMMANDS.has(next) || fs.existsSync(path.resolve(next)))
      ) {
        trustDir = path.resolve(next);
        i++;
      } else {
        trustDir = process.cwd();
      }
    } else if (arg.startsWith("--trust-harness=")) {
      action = "trust-harness";
      const val = arg.slice("--trust-harness=".length);
      trustDir = path.resolve(val || ".");
    } else if (arg === "--global" || arg === "-g") {
      mode = "global";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--antigravity") {
      mode = "global";
      target = "antigravity";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--orca") {
      mode = "global";
      target = "orca";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--claude") {
      mode = "global";
      target = "claude";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--codex") {
      mode = "global";
      target = "codex";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--all") {
      mode = "global";
      target = "all";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--all-detected") {
      allDetected = true;
    } else if (arg === "--target" || arg === "-t") {
      const val = args[i + 1];
      if (!val || val.startsWith("-")) {
        console.error(
          "Error: --target requires one of: antigravity, orca, universal, claude, codex, all."
        );
        process.exit(1);
      }
      target = normalizeTarget(val);
      mode = "global";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
      i++;
    } else if (arg.startsWith("--target=")) {
      target = normalizeTarget(arg.slice("--target=".length));
      mode = "global";
      hasExplicitTarget = true;
      sawGlobalTargetFlag = true;
    } else if (arg === "--project" || arg === "-p") {
      mode = "project";
      hasExplicitTarget = true;
      sawProjectFlag = true;
      const next = args[i + 1];
      if (
        next &&
        !next.startsWith("-") &&
        (!SUBCOMMANDS.has(next) || fs.existsSync(path.resolve(next)))
      ) {
        projectDir = path.resolve(next);
        projectExplicit = true;
        i++;
      } else {
        projectDir = process.cwd();
      }
    } else if (arg.startsWith("--project=")) {
      mode = "project";
      hasExplicitTarget = true;
      sawProjectFlag = true;
      const val = arg.slice("--project=".length);
      projectDir = path.resolve(val || ".");
      projectExplicit = Boolean(val);
    } else if (arg === "--only") {
      const val = args[i + 1];
      if (!val || val.startsWith("-")) {
        console.error(
          "Error: --only requires a comma-separated list of skill names."
        );
        process.exit(1);
      }
      onlyList = parseOnlyValue(val);
      i++;
    } else if (arg.startsWith("--only=")) {
      onlyList = parseOnlyValue(arg.slice("--only=".length));
    } else if (arg === "--with-eval-plugin") {
      withEvalPlugin = true;
      withoutEvalPlugin = false;
    } else if (arg === "--without-eval-plugin") {
      withoutEvalPlugin = true;
      withEvalPlugin = false;
    } else if (arg === "--force" || arg === "-f") {
      force = true;
    } else if (arg === "--no-agents") {
      skipAgents = true;
    } else if (arg === "--no-plugins") {
      skipPlugins = true;
    } else if (arg === "--no-agy-fast") {
      skipAgyFast = true;
    } else if (arg === "--no-ripgrep") {
      skipRipgrep = true;
    } else if (arg === "--no-accelerators") {
      skipAccelerators = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      console.error(`Unknown option: ${arg}`);
      printUsage();
      process.exit(1);
    }
  }

  if (action === "trust-harness") {
    runTrustHarness(trustDir, dryRun);
    return;
  }

  if (sawProjectFlag && sawGlobalTargetFlag) {
    console.error(
      "Error: --project cannot be combined with global target flags (--global, --antigravity, --orca, --claude, --codex, --all, --target)."
    );
    process.exit(1);
  }

  if (allDetected && hasExplicitTarget) {
    console.error(
      "Error: --all-detected cannot be combined with explicit target flags (--project, --target, etc.)."
    );
    process.exit(1);
  }

  if (withEvalPlugin && skipPlugins) {
    console.error(
      "Error: --with-eval-plugin cannot be combined with --no-plugins."
    );
    process.exit(1);
  }

  const availableSkills = getAvailableSkills();
  const availableAgents = getAvailableAgents();
  const availablePlugins = getAvailablePlugins();
  let selectedSkills = availableSkills;

  if (onlyList) {
    const unknown = onlyList.filter((s) => !availableSkills.includes(s));
    if (unknown.length > 0) {
      console.error(`Unknown skill(s): ${unknown.join(", ")}`);
      console.error(`Available skills: ${availableSkills.join(", ")}`);
      process.exit(1);
    }
    selectedSkills = onlyList;
  }

  if (mode === "project" && projectExplicit && !fs.existsSync(projectDir)) {
    console.error(
      `Error: Target project directory does not exist: ${projectDir}\nCreate it first or omit the path to use the current directory.`
    );
    process.exit(1);
  }

  const standardTargets = buildStandardTargets(projectDir);
  const {
    antigravityTarget,
    orcaTarget,
    claudeTarget,
    codexTarget,
    projectTarget,
  } = standardTargets;

  if (action === "check") {
    const checkTargets = hasExplicitTarget
      ? mode === "project"
        ? [projectTarget]
        : resolveGlobalTargets(target, standardTargets)
      : deduplicateTargets([
          antigravityTarget,
          orcaTarget,
          claudeTarget,
          codexTarget,
          projectTarget,
        ]);

    const exitCode = await runCheck(
      checkTargets,
      availableSkills,
      availableAgents,
      availablePlugins
    );
    process.exitCode = exitCode;
    return;
  }

  if (action === "uninstall" && !hasExplicitTarget && !allDetected) {
    const candidates = deduplicateTargets([
      antigravityTarget,
      orcaTarget,
      claudeTarget,
      codexTarget,
      projectTarget,
    ]);
    const detected = candidates.filter((t) =>
      isTargetInstalled(t, availablePlugins)
    );
    console.error(
      "Error: --uninstall requires an explicit target (--target <t>, --antigravity, --orca, --claude, --codex, --all, --project [dir], or --all-detected)."
    );
    if (detected.length > 0) {
      console.error("Detected installations:");
      for (const d of detected) {
        console.error(`  - ${d.label}: ${d.skillsDir}`);
      }
    }
    process.exit(1);
  }

  let destTargets;
  if (
    (action === "update" && !hasExplicitTarget) ||
    (action === "uninstall" && allDetected)
  ) {
    const candidates = deduplicateTargets([
      antigravityTarget,
      orcaTarget,
      claudeTarget,
      codexTarget,
      projectTarget,
    ]);
    destTargets = candidates.filter((t) =>
      isTargetInstalled(t, availablePlugins)
    );
    if (destTargets.length === 0) {
      console.log(
        `No existing neonskill installations found in:\n  - ${antigravityTarget.skillsDir}\n  - ${orcaTarget.skillsDir}\n  - ${claudeTarget.skillsDir}\n  - ${codexTarget.skillsDir}\n  - ${projectTarget.skillsDir}`
      );
      if (action === "update") {
        console.log(
          `\nInstall first with one of:\n  npx github:thapld/neonskill --global\n  npx github:thapld/neonskill --orca\n  npx github:thapld/neonskill --claude\n  npx github:thapld/neonskill --codex\n  npx github:thapld/neonskill --target all\n  npx github:thapld/neonskill --project`
        );
      }
      return;
    }
  } else {
    destTargets =
      mode === "project"
        ? [projectTarget]
        : resolveGlobalTargets(target, standardTargets);
  }

  const manageAgentsBase = !skipAgents && !onlyList && availableAgents.length > 0;
  const managePluginsBase =
    !skipPlugins && !onlyList && availablePlugins.length > 0;

  for (const targetInfo of destTargets) {
    const { skillsDir, agentsDir, pluginsDir } = targetInfo;
    const targetMode = targetInfo.mode || mode;
    const manageAgents = manageAgentsBase && Boolean(agentsDir);
    const managePlugins = managePluginsBase && Boolean(pluginsDir);
    const prevMeta = readMeta(skillsDir);

    if (action === "uninstall") {
      const skillsToRemove = getUninstallSkills(
        skillsDir,
        selectedSkills,
        onlyList
      );
      console.log(
        `${dryRun ? "[dry-run] " : ""}Removing ${skillsToRemove.length} skill(s) (${targetMode}) from ${skillsDir}`
      );
      for (const name of skillsToRemove) {
        if (!isSafeManagedSkillName(name)) {
          console.error(`  skip (unsafe skill name) ${name}`);
          continue;
        }
        const dst = path.join(skillsDir, name);
        if (!isInsideDir(skillsDir, dst)) {
          console.error(`  skip (outside skillsDir) ${name}`);
          continue;
        }
        if (!pathExists(dst)) {
          console.log(`  skip (not installed) ${name}`);
        } else if (dryRun) {
          console.log(`  would remove ${name} -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          console.log(`  removed ${name} -> ${dst}`);
        }
      }

      if (manageAgents) {
        const agentsToRemove = getUninstallAgents(skillsDir);
        console.log(
          `${dryRun ? "[dry-run] " : ""}Removing ${agentsToRemove.length} managed agent(s) (${targetMode}) from ${agentsDir}`
        );
        for (const file of availableAgents) {
          const dst = path.join(agentsDir, file);
          if (!agentsToRemove.includes(file)) {
            if (pathExists(dst)) {
              console.log(
                `  skip (not managed by neonskill in ${META_FILENAME}) ${file} -> ${dst}`
              );
            }
            continue;
          }
          if (!isInsideDir(agentsDir, dst)) continue;
          if (!pathExists(dst)) {
            console.log(`  skip (not installed) ${file}`);
          } else if (dryRun) {
            console.log(`  would remove ${file} -> ${dst}`);
          } else {
            fs.rmSync(dst, { force: true });
            console.log(`  removed ${file} -> ${dst}`);
          }
        }
        for (const file of agentsToRemove) {
          if (availableAgents.includes(file)) continue;
          if (!isSafeManagedAgentName(file)) continue;
          const dst = path.join(agentsDir, file);
          if (!isInsideDir(agentsDir, dst)) continue;
          if (!pathExists(dst)) continue;
          if (dryRun) {
            console.log(`  would remove ${file} -> ${dst}`);
          } else {
            fs.rmSync(dst, { force: true });
            console.log(`  removed ${file} -> ${dst}`);
          }
        }
      }

      if (managePlugins) {
        const pluginsToRemove = getUninstallPlugins(skillsDir, availablePlugins);
        console.log(
          `${dryRun ? "[dry-run] " : ""}Removing ${pluginsToRemove.length} plugin(s) (${targetMode}) from ${pluginsDir}`
        );
        for (const name of pluginsToRemove) {
          if (!isSafeManagedPluginName(name)) continue;
          const dst = path.join(pluginsDir, name);
          if (!isInsideDir(pluginsDir, dst)) continue;
          if (!pathExists(dst)) {
            console.log(`  skip (not installed) ${name}`);
          } else if (dryRun) {
            console.log(`  would remove ${name} -> ${dst}`);
          } else {
            fs.rmSync(dst, { recursive: true, force: true });
            console.log(`  removed ${name} -> ${dst}`);
          }
        }
      }

      const metaPath = path.join(skillsDir, META_FILENAME);
      if (pathExists(metaPath)) {
        const prevManagedSkills = Array.isArray(prevMeta?.skills)
          ? prevMeta.skills.filter(isSafeManagedSkillName)
          : [];
        const remainingManagedSkills = prevManagedSkills.filter(
          (name) =>
            !skillsToRemove.includes(name) &&
            pathExists(path.join(skillsDir, name))
        );
        if (!onlyList || remainingManagedSkills.length === 0) {
          if (dryRun) {
            console.log(`  would remove ${META_FILENAME} -> ${metaPath}`);
          } else {
            fs.rmSync(metaPath, { force: true });
            console.log(`  removed ${META_FILENAME} -> ${metaPath}`);
          }
        } else if (!dryRun) {
          const remainingAgents = Array.isArray(prevMeta?.agents)
            ? prevMeta.agents.filter(
                (f) =>
                  isSafeManagedAgentName(f) &&
                  agentsDir &&
                  pathExists(path.join(agentsDir, f))
              )
            : [];
          const remainingPlugins = Array.isArray(prevMeta?.plugins)
            ? prevMeta.plugins.filter(
                (p) =>
                  isSafeManagedPluginName(p) &&
                  pluginsDir &&
                  pathExists(path.join(pluginsDir, p))
              )
            : [];
          writeMetaExplicit(
            skillsDir,
            remainingManagedSkills,
            remainingAgents,
            remainingPlugins,
            prevMeta?.version || BUNDLED_VERSION
          );
          console.log(`  updated ${META_FILENAME} -> ${metaPath}`);
        }
      }
    } else {
      syncTargetInstall({
        action,
        targetInfo,
        mode,
        selectedSkills,
        availableAgents,
        availablePlugins,
        manageAgentsBase,
        managePluginsBase,
        onlyList,
        dryRun,
        force,
        withEvalPlugin,
        withoutEvalPlugin,
        skipPlugins,
      });

      if (targetInfo.id === "antigravity" && targetInfo.mode === "global" && !onlyList && !skipAccelerators) {
        if (action === "update") {
          updateAccelerators({
            antigravityDir: targetInfo.antigravityDir,
            dryRun,
            checkOnly: false,
            skipAgyFast,
            skipRipgrep,
          });
        } else {
          installAccelerators({
            antigravityDir: targetInfo.antigravityDir,
            dryRun,
            update: false,
            skipAgyFast,
            skipRipgrep,
          });
        }
      }
    }
  }

  if (skipAgents) {
    console.log(`${dryRun ? "[dry-run] " : ""}Skipped agents (--no-agents).`);
  }
  if (skipPlugins) {
    console.log(
      `${dryRun ? "[dry-run] " : ""}Skipped plugins (--no-plugins).`
    );
  }
  if (skipAccelerators) {
    console.log(
      `${dryRun ? "[dry-run] " : ""}Skipped accelerators (--no-accelerators).`
    );
  }
  if (onlyList) {
    console.log(
      `${dryRun ? "[dry-run] " : ""}Skipped agents & plugins (--only restricts target to selected skills).`
    );
  }

  console.log(
    dryRun
      ? "Dry-run complete. No files were written or deleted."
      : action === "uninstall"
        ? "Uninstall complete."
        : `Done (v${BUNDLED_VERSION}). Open a new thread/session in Antigravity, T3 Code, Orca, Claude Code, or Codex to load the updated skills & @verifier agent.`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
