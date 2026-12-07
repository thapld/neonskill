#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  console.log(`neonskill v${BUNDLED_VERSION} — Install, update, check, or remove the 11 neon-* skills, @verifier agent & neon-eval plugin for Antigravity, T3 Code, Orca, Claude Code & Codex

Usage:
  npx github:thapld/neonskill                       Install globally for Antigravity/T3 Code (~/.gemini/config/{skills,agents,plugins})
  npx github:thapld/neonskill --orca                Install globally for Orca shared agents (~/.agents/{skills,agents})
  npx github:thapld/neonskill --claude              Install globally for Claude Code (~/.claude/{skills,agents})
  npx github:thapld/neonskill --codex               Install globally for Codex CLI / App (~/.codex/skills)
  npx github:thapld/neonskill --target <t>          Target: antigravity | orca | universal | claude | codex | all
  npx github:thapld/neonskill --project [dir]       Install into <dir>/.agents/{skills,agents,plugins} (works in Antigravity, T3 Code & Orca)
  npx --yes github:thapld/neonskill#main --update   Auto-detect installed targets & update (use #main / --yes to bypass npx cache)
  npx --yes github:thapld/neonskill#main --check    Check installed versions vs bundled & upstream main (read-only)
  npx github:thapld/neonskill --only neon-plan,...  Target only selected skills (skips agents/plugins to avoid partial wipes)
  npx github:thapld/neonskill --no-agents           Install, update, or uninstall without touching agents/verifier.md
  npx github:thapld/neonskill --no-plugins          Install, update, or uninstall without touching plugins (e.g. neon-eval)
  npx github:thapld/neonskill --uninstall           Remove installed neon-* skills, verifier.md & bundled plugins (unless --only/--no-*)
  npx github:thapld/neonskill --dry-run             Preview actions without writing or deleting files
  npx github:thapld/neonskill --guide               Print the full User Guide & Playbook (docs/GUIDE.md)
  npx github:thapld/neonskill --cheatsheet          Print the 1-page Quick Reference & Troubleshooting (docs/CHEATSHEET.md)
  npx github:thapld/neonskill --list                List bundled skills, agents, and plugins
  npx github:thapld/neonskill --version             Show bundled neonskill version
  npx github:thapld/neonskill --help                Show this help

Positional aliases:
  install | update | check | uninstall | guide | cheatsheet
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

function shouldCopyPluginEntry(srcPath) {
  const base = path.basename(srcPath);
  return base !== "__pycache__" && base !== ".DS_Store" && !base.endsWith(".pyc");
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
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeMeta(
  skillsDir,
  agentsDir,
  pluginsDir,
  availableSkills,
  availableAgents,
  availablePlugins,
  version = BUNDLED_VERSION
) {
  const metaPath = path.join(skillsDir, META_FILENAME);
  const payload = {
    version,
    skills: getInstalledNeonSkills(skillsDir, availableSkills),
    agents: getInstalledAgents(agentsDir, availableAgents),
    plugins: getInstalledPlugins(pluginsDir, availablePlugins),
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

function isSafeManagedSkillName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.startsWith(".") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    name !== ".."
  );
}

function getUninstallSkills(skillsDir, selectedSkills, onlyList) {
  if (onlyList) return onlyList;
  const meta = readMeta(skillsDir);
  if (meta && Array.isArray(meta.skills)) {
    return [...new Set(meta.skills.filter(isSafeManagedSkillName))].sort();
  }
  return selectedSkills;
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
    label: "Antigravity / T3 Code (~/.gemini/config)",
    mode: "global",
    skillsDir: path.join(os.homedir(), ".gemini", "config", "skills"),
    agentsDir: path.join(os.homedir(), ".gemini", "config", "agents"),
    pluginsDir: path.join(os.homedir(), ".gemini", "config", "plugins"),
  };
  const orcaTarget = {
    label: "Orca / Universal (~/.agents)",
    mode: "global",
    skillsDir: path.join(os.homedir(), ".agents", "skills"),
    agentsDir: path.join(os.homedir(), ".agents", "agents"),
    pluginsDir: null,
  };
  const claudeTarget = {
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
    label: `Codex (${codexLabelPath})`,
    mode: "global",
    skillsDir: path.join(codexHome, "skills"),
    agentsDir: null,
    pluginsDir: null,
  };
  const projectTarget = {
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
}

async function main() {
  const args = process.argv.slice(2);
  let action = "install";
  let mode = "global";
  let target = "antigravity";
  let hasExplicitTarget = false;
  let projectDir = process.cwd();
  let projectExplicit = false;
  let dryRun = false;
  let skipAgents = false;
  let skipPlugins = false;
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
    } else if (arg === "--global" || arg === "-g") {
      mode = "global";
      hasExplicitTarget = true;
    } else if (arg === "--orca") {
      mode = "global";
      target = "orca";
      hasExplicitTarget = true;
    } else if (arg === "--claude") {
      mode = "global";
      target = "claude";
      hasExplicitTarget = true;
    } else if (arg === "--codex") {
      mode = "global";
      target = "codex";
      hasExplicitTarget = true;
    } else if (arg === "--target" || arg === "-t") {
      const val = args[i + 1];
      if (!val || val.startsWith("-")) {
        console.error(
          "Error: --target requires one of: antigravity, orca, universal, claude, codex, all."
        );
        process.exit(1);
      }
      target = normalizeTarget(val);
      hasExplicitTarget = true;
      i++;
    } else if (arg.startsWith("--target=")) {
      target = normalizeTarget(arg.slice("--target=".length));
      hasExplicitTarget = true;
    } else if (arg === "--project" || arg === "-p") {
      mode = "project";
      hasExplicitTarget = true;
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
    } else if (arg === "--no-agents") {
      skipAgents = true;
    } else if (arg === "--no-plugins") {
      skipPlugins = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      console.error(`Unknown option: ${arg}`);
      printUsage();
      process.exit(1);
    }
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

    await runCheck(
      checkTargets,
      availableSkills,
      availableAgents,
      availablePlugins
    );
    return;
  }

  let destTargets;
  if ((action === "update" || action === "uninstall") && !hasExplicitTarget) {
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
        const dst = path.join(skillsDir, name);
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
        console.log(
          `${dryRun ? "[dry-run] " : ""}Removing ${availableAgents.length} agent(s) (${targetMode}) from ${agentsDir}`
        );
        for (const file of availableAgents) {
          const dst = path.join(agentsDir, file);
          if (!pathExists(dst)) {
            console.log(`  skip (not installed) ${file}`);
          } else if (dryRun) {
            console.log(`  would remove ${file} -> ${dst}`);
          } else {
            fs.rmSync(dst, { force: true });
            console.log(`  removed ${file} -> ${dst}`);
          }
        }
      }

      if (managePlugins) {
        console.log(
          `${dryRun ? "[dry-run] " : ""}Removing ${availablePlugins.length} plugin(s) (${targetMode}) from ${pluginsDir}`
        );
        for (const name of availablePlugins) {
          const dst = path.join(pluginsDir, name);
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
        const remainingSkills = getInstalledNeonSkills(
          skillsDir,
          availableSkills
        ).filter((name) => !(dryRun && skillsToRemove.includes(name)));
        if (!onlyList || remainingSkills.length === 0) {
          if (dryRun) {
            console.log(`  would remove ${META_FILENAME} -> ${metaPath}`);
          } else {
            fs.rmSync(metaPath, { force: true });
            console.log(`  removed ${META_FILENAME} -> ${metaPath}`);
          }
        } else if (!dryRun) {
          const prevMeta = readMeta(skillsDir);
          writeMeta(
            skillsDir,
            agentsDir,
            pluginsDir,
            availableSkills,
            availableAgents,
            availablePlugins,
            prevMeta?.version || BUNDLED_VERSION
          );
          console.log(`  updated ${META_FILENAME} -> ${metaPath}`);
        }
      }
    } else {
      const verb = action === "update" ? "Updating" : "Installing";
      const doneVerb = action === "update" ? "updated" : "installed";
      const wouldVerb = action === "update" ? "would update" : "would install";
      console.log(
        `${dryRun ? "[dry-run] " : ""}${verb} ${selectedSkills.length} skill(s) (v${BUNDLED_VERSION}, ${targetMode}) -> ${skillsDir}`
      );
      if (!dryRun) {
        fs.mkdirSync(skillsDir, { recursive: true });
      }
      for (const name of selectedSkills) {
        const src = path.join(SKILLS_SRC, name);
        const dst = path.join(skillsDir, name);
        if (dryRun) {
          console.log(`  ${wouldVerb} ${name} -> ${dst}`);
        } else {
          fs.rmSync(dst, { recursive: true, force: true });
          fs.cpSync(src, dst, {
            recursive: true,
            force: true,
            filter: shouldCopyPluginEntry,
          });
          console.log(`  ${doneVerb} ${name} -> ${dst}`);
        }
      }

      if (manageAgents) {
        console.log(
          `${dryRun ? "[dry-run] " : ""}${verb} ${availableAgents.length} agent(s) (${targetMode}) -> ${agentsDir}`
        );
        if (!dryRun) {
          fs.mkdirSync(agentsDir, { recursive: true });
        }
        for (const file of availableAgents) {
          const src = path.join(AGENTS_SRC, file);
          const dst = path.join(agentsDir, file);
          if (dryRun) {
            console.log(`  ${wouldVerb} ${file} -> ${dst}`);
          } else {
            fs.rmSync(dst, { force: true });
            fs.copyFileSync(src, dst);
            console.log(`  ${doneVerb} ${file} -> ${dst}`);
          }
        }
      }

      if (managePlugins) {
        console.log(
          `${dryRun ? "[dry-run] " : ""}${verb} ${availablePlugins.length} plugin(s) (${targetMode}) -> ${pluginsDir}`
        );
        if (!dryRun) {
          fs.mkdirSync(pluginsDir, { recursive: true });
        }
        for (const name of availablePlugins) {
          const src = path.join(PLUGINS_SRC, name);
          const dst = path.join(pluginsDir, name);
          if (dryRun) {
            console.log(`  ${wouldVerb} ${name} -> ${dst}`);
          } else {
            fs.rmSync(dst, { recursive: true, force: true });
            fs.cpSync(src, dst, {
              recursive: true,
              force: true,
              filter: shouldCopyPluginEntry,
            });
            console.log(`  ${doneVerb} ${name} -> ${dst}`);
          }
        }
      }

      const metaPath = path.join(skillsDir, META_FILENAME);
      if (dryRun) {
        console.log(
          `  would write ${META_FILENAME} (v${BUNDLED_VERSION}) -> ${metaPath}`
        );
      } else {
        writeMeta(
          skillsDir,
          agentsDir,
          pluginsDir,
          availableSkills,
          availableAgents,
          availablePlugins,
          BUNDLED_VERSION
        );
        console.log(
          `  wrote ${META_FILENAME} (v${BUNDLED_VERSION}) -> ${metaPath}`
        );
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
        : `Done (v${BUNDLED_VERSION}). Open a new thread/session in Antigravity, T3 Code, Orca, Claude Code, or Codex to load the updated skills, @verifier agent & neon-eval plugin.`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
