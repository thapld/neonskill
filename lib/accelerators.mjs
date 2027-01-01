import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_AGY_FAST_REPO = "https://github.com/INK-Q/agy-fast.git";
export const DEFAULT_AGY_FAST_REF = "v0.4.1";
export const AGY_FAST_INSTALL_ARGS = [
  "install",
  "--rules-profile",
  "compact",
  "--swarm-rules",
  "off",
  "--auto-update",
  "off",
];

const CONTROL_OR_SPACE_RE = /[\x00-\x1f\x7f\s]/;
const SHELL_META_RE = /[;|&$`'"<>\\]/;
const SAFE_REF_RE = /^(?!-)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]+$/;
const RIPGREP_VERSION_RE =
  /ripgrep\s+v?([0-9]+(?:\.[0-9]+)*(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?)/i;
const RULES_PROFILE_MARKER_RE =
  /<!--\s*agy-fast:rules-profile=([a-z0-9_-]+)\s*-->/i;

function resolveHomeDir(env = process.env) {
  const envHome =
    typeof env?.HOME === "string" && env.HOME.trim() ? env.HOME.trim() : "";
  return envHome ? path.resolve(envHome) : os.homedir();
}

function getDefaultAntigravityDir(env = process.env) {
  return path.join(resolveHomeDir(env), ".gemini", "config");
}

function getDefaultGlobalPluginDir(env = process.env) {
  return path.join(getDefaultAntigravityDir(env), "plugins", "agy-fast");
}

function getTargetArgsIfCustom(targetDir, env) {
  const defaultDir = getDefaultGlobalPluginDir(env);
  return path.resolve(targetDir) === path.resolve(defaultDir)
    ? []
    : ["--target", targetDir];
}

function resolveContainedRegularFile(baseDir, ...parts) {
  if (!baseDir || parts.length === 0) return null;
  let baseStat;
  try {
    baseStat = fs.lstatSync(baseDir);
  } catch {
    return null;
  }
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) return null;

  let cur = baseDir;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part !== "string" || !part || part.includes("\0")) return null;
    cur = path.join(cur, part);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) return null;
    const isLast = i === parts.length - 1;
    if (isLast) {
      if (!st.isFile()) return null;
    } else if (!st.isDirectory()) {
      return null;
    }
  }

  let realBase;
  let realTarget;
  try {
    realBase = fs.realpathSync(baseDir);
    realTarget = fs.realpathSync(cur);
  } catch {
    return null;
  }
  const rel = path.relative(realBase, realTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return realTarget;
}

function hasUnsafeScriptPath(antigravityDir) {
  const scriptsDir = path.join(antigravityDir, "plugins", "agy-fast", "scripts");
  const scriptFile = path.join(scriptsDir, "install.mjs");
  const scriptsStat = fs.lstatSync(scriptsDir, { throwIfNoEntry: false });
  if (scriptsStat && (scriptsStat.isSymbolicLink() || !scriptsStat.isDirectory())) {
    return true;
  }
  const fileStat = fs.lstatSync(scriptFile, { throwIfNoEntry: false });
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
    return true;
  }
  return false;
}

function compareSemver(a, b) {
  const na = normalizeVersionTag(a);
  const nb = normalizeVersionTag(b);
  if (!na || !nb) return null;
  const coreA = na.split("-")[0].split(".").map((n) => Number.parseInt(n, 10));
  const coreB = nb.split("-")[0].split(".").map((n) => Number.parseInt(n, 10));
  if (coreA.some(Number.isNaN) || coreB.some(Number.isNaN)) return null;
  const len = Math.max(coreA.length, coreB.length);
  for (let i = 0; i < len; i++) {
    const va = coreA[i] ?? 0;
    const vb = coreB[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  const preA = na.includes("-");
  const preB = nb.includes("-");
  if (preA && !preB) return -1;
  if (!preA && preB) return 1;
  if (preA && preB) {
    const pA = na.slice(na.indexOf("-") + 1);
    const pB = nb.slice(nb.indexOf("-") + 1);
    return pA === pB ? 0 : pA > pB ? 1 : -1;
  }
  return 0;
}

function validateRepoUrl(raw) {
  if (typeof raw !== "string") {
    return { ok: false, reason: "AGY_FAST_REPO must be a string" };
  }
  const value = raw.trim();
  if (!value) {
    return { ok: false, reason: "AGY_FAST_REPO must be non-empty" };
  }
  if (value.startsWith("-")) {
    return { ok: false, reason: "AGY_FAST_REPO must not start with '-'" };
  }
  if (CONTROL_OR_SPACE_RE.test(value)) {
    return {
      ok: false,
      reason:
        "AGY_FAST_REPO must not contain control characters, newlines, or whitespace",
    };
  }
  if (SHELL_META_RE.test(value)) {
    return {
      ok: false,
      reason: "AGY_FAST_REPO must not contain shell metacharacters",
    };
  }
  if (!/^https:\/\/[^\s]+$/.test(value) && !/^file:\/\/\/[^\s]+$/.test(value)) {
    return {
      ok: false,
      reason: "AGY_FAST_REPO must use https:// (or file:/// for local tests)",
    };
  }
  return { ok: true, value };
}

function validateRef(raw) {
  if (typeof raw !== "string") {
    return { ok: false, reason: "AGY_FAST_REF must be a string" };
  }
  const value = raw.trim();
  if (!value) {
    return { ok: false, reason: "AGY_FAST_REF must be non-empty" };
  }
  if (CONTROL_OR_SPACE_RE.test(value) || !SAFE_REF_RE.test(value)) {
    return {
      ok: false,
      reason:
        "AGY_FAST_REF must match safe git ref syntax [A-Za-z0-9._/-]+ (no leading '-', '..', '@{', or shell metacharacters)",
    };
  }
  return { ok: true, value };
}

function hasExplicitEnvRef(env) {
  return (
    Object.prototype.hasOwnProperty.call(env || {}, "AGY_FAST_REF") &&
    env.AGY_FAST_REF !== undefined &&
    String(env.AGY_FAST_REF).trim() !== ""
  );
}

function shouldSkipAgyFastReinstall(existing, targetRef, { update, explicitRef }) {
  if (!existing.installed) return false;
  if (!update) return true;
  const targetVer = normalizeVersionTag(targetRef);
  const existingVer = normalizeVersionTag(existing.version);
  if (!existingVer || !targetVer) return false;
  const cmp = compareSemver(existingVer, targetVer);
  if (!explicitRef) {
    return cmp !== null ? cmp >= 0 : existingVer === targetVer;
  }
  return cmp === 0 || existingVer === targetVer;
}

function readJsonSafe(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function detectAgyFastProfile(antigravityDir) {
  try {
    const rulesPath = resolveContainedRegularFile(
      antigravityDir,
      "plugins",
      "agy-fast",
      "rules",
      "AGENTS.md"
    );
    if (rulesPath) {
      const text = fs.readFileSync(rulesPath, "utf8");
      const markerMatch = text.match(RULES_PROFILE_MARKER_RE);
      if (markerMatch && markerMatch[1]) {
        return markerMatch[1].toLowerCase();
      }
      if (/^#\s*agy-fast\s+Compact\s+Rules\b/im.test(text)) {
        return "compact";
      }
    }
  } catch {
    // Ignore unreadable rules file.
  }

  const cfgPath = resolveContainedRegularFile(
    antigravityDir,
    "plugins",
    "agy-fast",
    "config.json"
  );
  const cfg = cfgPath ? readJsonSafe(cfgPath) : null;
  if (cfg) {
    const candidate = cfg.rulesProfile ?? cfg.rules_profile ?? cfg.profile;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim().toLowerCase();
    }
  }

  return null;
}

function inspectAgyFast(antigravityDir) {
  const pluginDir = path.join(antigravityDir, "plugins", "agy-fast");
  const pluginJsonPath = resolveContainedRegularFile(
    antigravityDir,
    "plugins",
    "agy-fast",
    "plugin.json"
  );
  const parsed = pluginJsonPath ? readJsonSafe(pluginJsonPath) : null;
  if (!parsed || parsed.name !== "agy-fast") {
    return { installed: false, version: null, profile: null, path: pluginDir };
  }
  const version =
    typeof parsed.version === "string" && parsed.version.trim()
      ? parsed.version.trim()
      : null;
  const profile = detectAgyFastProfile(antigravityDir);
  return { installed: true, version, profile, path: pluginDir };
}

function inspectRipgrep({ env, spawnSyncFn }) {
  try {
    const res = spawnSyncFn("rg", ["--version"], {
      env,
      stdio: "pipe",
      encoding: "utf8",
      timeout: 3000,
    });
    if (res && !res.error && res.status === 0) {
      const firstLine = String(res.stdout || "").split(/\r?\n/)[0] || "";
      const match = firstLine.match(RIPGREP_VERSION_RE);
      return { installed: true, version: match ? match[1] : null };
    }
  } catch {
    // Treat spawn failure as missing.
  }
  return { installed: false, version: null };
}

function commandExists(cmd, { env, spawnSyncFn }) {
  try {
    const res = spawnSyncFn(cmd, ["--version"], {
      env,
      stdio: "pipe",
      encoding: "utf8",
      timeout: 5000,
    });
    return Boolean(res && !res.error && res.status === 0);
  } catch {
    return false;
  }
}

function extractFailureReason(res, fallback) {
  if (res?.error) {
    return res.error.message || String(res.error);
  }
  const text = String(res?.stderr || res?.stdout || "").trim();
  if (text) {
    return text.split(/\r?\n/)[0];
  }
  if (typeof res?.status === "number") {
    return `${fallback} (exit ${res.status})`;
  }
  return fallback;
}

function normalizeVersionTag(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^v/i, "");
  return trimmed || null;
}

function formatManualAgyFastHint(repo, ref) {
  return `git clone --depth 1 --branch ${ref} -- ${repo} /tmp/agy-fast && node /tmp/agy-fast/scripts/install.mjs ${AGY_FAST_INSTALL_ARGS.join(" ")}`;
}

export function inspectAccelerators({
  antigravityDir = getDefaultAntigravityDir(),
  env = process.env,
  spawnSyncFn = spawnSync,
} = {}) {
  return {
    agyFast: inspectAgyFast(antigravityDir),
    ripgrep: inspectRipgrep({ env, spawnSyncFn }),
  };
}

export function formatAcceleratorsSummary(info) {
  const agy = info?.agyFast?.installed
    ? `agy-fast ${info.agyFast.version ? `v${info.agyFast.version}` : "installed"}${info.agyFast.profile ? ` (${info.agyFast.profile})` : ""}`
    : "agy-fast missing";
  const rg = info?.ripgrep?.installed
    ? `ripgrep ${info.ripgrep.version ? `v${info.ripgrep.version}` : "installed"}`
    : "ripgrep missing";
  return `${agy}, ${rg}`;
}

function installWithBrew({ env, spawnSyncFn }) {
  const brewRes = spawnSyncFn("brew", ["install", "ripgrep"], {
    env: {
      ...env,
      NONINTERACTIVE: "1",
      HOMEBREW_NO_AUTO_UPDATE: "1",
    },
    stdio: "pipe",
    input: "",
    encoding: "utf8",
    timeout: 120000,
  });
  if (brewRes && !brewRes.error && brewRes.status === 0) {
    const after = inspectRipgrep({ env, spawnSyncFn });
    return {
      status: "installed",
      version: after.version,
      reason: null,
      hint: null,
    };
  }
  return {
    status: "failed",
    version: null,
    reason: extractFailureReason(brewRes, "brew install ripgrep failed"),
    hint: "brew install ripgrep",
  };
}

function installRipgrep({ env, spawnSyncFn, platform, uid }) {
  const current = inspectRipgrep({ env, spawnSyncFn });
  if (current.installed) {
    return {
      status: "already_installed",
      version: current.version,
      reason: null,
      hint: null,
    };
  }

  if (platform === "darwin") {
    if (commandExists("brew", { env, spawnSyncFn })) {
      return installWithBrew({ env, spawnSyncFn });
    }
    return {
      status: "failed",
      version: null,
      reason: "Homebrew (brew) not found",
      hint: "brew install ripgrep",
    };
  }

  if (platform === "linux") {
    if (commandExists("brew", { env, spawnSyncFn })) {
      return installWithBrew({ env, spawnSyncFn });
    }
    if (commandExists("apt-get", { env, spawnSyncFn })) {
      if (uid === 0) {
        const nonInteractiveEnv = { ...env, DEBIAN_FRONTEND: "noninteractive" };
        const upd = spawnSyncFn("apt-get", ["update"], {
          env: nonInteractiveEnv,
          stdio: "pipe",
          input: "",
          encoding: "utf8",
          timeout: 120000,
        });
        if (!upd || upd.error || upd.status !== 0) {
          return {
            status: "failed",
            version: null,
            reason: extractFailureReason(upd, "apt-get update failed"),
            hint: "sudo apt-get update && sudo apt-get install -y ripgrep",
          };
        }
        const inst = spawnSyncFn("apt-get", ["install", "-y", "ripgrep"], {
          env: nonInteractiveEnv,
          stdio: "pipe",
          input: "",
          encoding: "utf8",
          timeout: 120000,
        });
        if (inst && !inst.error && inst.status === 0) {
          const after = inspectRipgrep({ env, spawnSyncFn });
          return {
            status: "installed",
            version: after.version,
            reason: null,
            hint: null,
          };
        }
        return {
          status: "failed",
          version: null,
          reason: extractFailureReason(inst, "apt-get install ripgrep failed"),
          hint: "sudo apt-get install -y ripgrep",
        };
      }
      return {
        status: "failed",
        version: null,
        reason: "apt-get requires root privileges",
        hint: "sudo apt-get install -y ripgrep",
      };
    }
    if (commandExists("pacman", { env, spawnSyncFn })) {
      if (uid === 0) {
        const inst = spawnSyncFn("pacman", ["-Sy", "--noconfirm", "ripgrep"], {
          env,
          stdio: "pipe",
          input: "",
          encoding: "utf8",
          timeout: 120000,
        });
        if (inst && !inst.error && inst.status === 0) {
          const after = inspectRipgrep({ env, spawnSyncFn });
          return {
            status: "installed",
            version: after.version,
            reason: null,
            hint: null,
          };
        }
        return {
          status: "failed",
          version: null,
          reason: extractFailureReason(inst, "pacman install ripgrep failed"),
          hint: "sudo pacman -S ripgrep",
        };
      }
      return {
        status: "failed",
        version: null,
        reason: "pacman requires root privileges",
        hint: "sudo pacman -S ripgrep",
      };
    }
    if (commandExists("dnf", { env, spawnSyncFn })) {
      if (uid === 0) {
        const inst = spawnSyncFn("dnf", ["install", "-y", "ripgrep"], {
          env,
          stdio: "pipe",
          input: "",
          encoding: "utf8",
          timeout: 120000,
        });
        if (inst && !inst.error && inst.status === 0) {
          const after = inspectRipgrep({ env, spawnSyncFn });
          return {
            status: "installed",
            version: after.version,
            reason: null,
            hint: null,
          };
        }
        return {
          status: "failed",
          version: null,
          reason: extractFailureReason(inst, "dnf install ripgrep failed"),
          hint: "sudo dnf install -y ripgrep",
        };
      }
      return {
        status: "failed",
        version: null,
        reason: "dnf requires root privileges",
        hint: "sudo dnf install -y ripgrep",
      };
    }
    return {
      status: "failed",
      version: null,
      reason: "No supported package manager found",
      hint: "Install ripgrep manually: https://github.com/BurntSushi/ripgrep#installation",
    };
  }

  if (platform === "win32") {
    if (commandExists("winget", { env, spawnSyncFn })) {
      const inst = spawnSyncFn(
        "winget",
        [
          "install",
          "-e",
          "--id",
          "BurntSushi.ripgrep.MSVC",
          "--accept-source-agreements",
          "--accept-package-agreements",
        ],
        {
          env,
          stdio: "pipe",
          input: "",
          encoding: "utf8",
          timeout: 120000,
        }
      );
      if (inst && !inst.error && inst.status === 0) {
        const after = inspectRipgrep({ env, spawnSyncFn });
        return {
          status: "installed",
          version: after.version,
          reason: null,
          hint: null,
        };
      }
      return {
        status: "failed",
        version: null,
        reason: extractFailureReason(inst, "winget install ripgrep failed"),
        hint: "winget install -e --id BurntSushi.ripgrep.MSVC --accept-source-agreements --accept-package-agreements",
      };
    }
    return {
      status: "failed",
      version: null,
      reason: "winget not found",
      hint: "winget install -e --id BurntSushi.ripgrep.MSVC --accept-source-agreements --accept-package-agreements",
    };
  }

  return {
    status: "failed",
    version: null,
    reason: `Unsupported platform: ${platform}`,
    hint: "Install ripgrep manually: https://github.com/BurntSushi/ripgrep#installation",
  };
}

function installAgyFast({ antigravityDir, update, env, spawnSyncFn }) {
  const rawRepo =
    Object.prototype.hasOwnProperty.call(env, "AGY_FAST_REPO") &&
    env.AGY_FAST_REPO !== undefined
      ? env.AGY_FAST_REPO
      : DEFAULT_AGY_FAST_REPO;
  const rawRef =
    Object.prototype.hasOwnProperty.call(env, "AGY_FAST_REF") &&
    env.AGY_FAST_REF !== undefined
      ? env.AGY_FAST_REF
      : DEFAULT_AGY_FAST_REF;

  const repoCheck = validateRepoUrl(rawRepo);
  if (!repoCheck.ok) {
    return {
      status: "failed",
      version: null,
      profile: null,
      reason: repoCheck.reason,
      hint: formatManualAgyFastHint(DEFAULT_AGY_FAST_REPO, DEFAULT_AGY_FAST_REF),
    };
  }
  const refCheck = validateRef(rawRef);
  if (!refCheck.ok) {
    return {
      status: "failed",
      version: null,
      profile: null,
      reason: refCheck.reason,
      hint: formatManualAgyFastHint(DEFAULT_AGY_FAST_REPO, DEFAULT_AGY_FAST_REF),
    };
  }

  const repo = repoCheck.value;
  const ref = refCheck.value;
  const manualHint = formatManualAgyFastHint(repo, ref);

  const existing = inspectAgyFast(antigravityDir);
  const explicitRef = hasExplicitEnvRef(env);
  if (shouldSkipAgyFastReinstall(existing, ref, { update, explicitRef })) {
    return {
      status: "already_installed",
      version: existing.version,
      profile: existing.profile,
      reason: null,
      hint: null,
    };
  }

  const targetDir = path.join(antigravityDir, "plugins", "agy-fast");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-agy-fast-"));
  try {
    const cloneRes = spawnSyncFn(
      "git",
      ["clone", "--depth", "1", "--branch", ref, "--", repo, tmpDir],
      {
        env: {
          ...env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
        },
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 60000,
      }
    );
    if (!cloneRes || cloneRes.error || cloneRes.status !== 0) {
      return {
        status: "failed",
        version: null,
        profile: null,
        reason: extractFailureReason(cloneRes, "git clone agy-fast failed"),
        hint: manualHint,
      };
    }

    const manifestPath = resolveContainedRegularFile(tmpDir, "plugin.json");
    const clonedManifest = manifestPath ? readJsonSafe(manifestPath) : null;
    if (!clonedManifest || clonedManifest.name !== "agy-fast") {
      return {
        status: "failed",
        version: null,
        profile: null,
        reason:
          "Cloned repository plugin.json missing, symlinked, invalid, or name !== 'agy-fast'",
        hint: manualHint,
      };
    }

    const installScript = resolveContainedRegularFile(tmpDir, "scripts", "install.mjs");
    if (!installScript) {
      return {
        status: "failed",
        version: null,
        profile: null,
        reason:
          "Cloned agy-fast repository missing or unsafe scripts/install.mjs",
        hint: manualHint,
      };
    }

    const installArgs = [
      installScript,
      AGY_FAST_INSTALL_ARGS[0],
      ...getTargetArgsIfCustom(targetDir, env),
      ...AGY_FAST_INSTALL_ARGS.slice(1),
    ];
    const instRes = spawnSyncFn(process.execPath, installArgs, {
      env,
      stdio: "pipe",
      input: "",
      encoding: "utf8",
      timeout: 60000,
    });
    if (!instRes || instRes.error || instRes.status !== 0) {
      return {
        status: "failed",
        version: null,
        profile: null,
        reason: extractFailureReason(instRes, "agy-fast installer failed"),
        hint: manualHint,
      };
    }

    const after = inspectAgyFast(antigravityDir);
    const clonedVersion =
      typeof clonedManifest.version === "string" && clonedManifest.version.trim()
        ? clonedManifest.version.trim()
        : null;
    return {
      status: "installed",
      version: after.version || clonedVersion,
      profile: after.profile || "compact",
      reason: null,
      hint: null,
    };
  } catch (err) {
    return {
      status: "failed",
      version: null,
      profile: null,
      reason: err instanceof Error ? err.message : String(err),
      hint: manualHint,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function installAccelerators({
  antigravityDir = getDefaultAntigravityDir(),
  dryRun = false,
  update = false,
  skipAgyFast = false,
  skipRipgrep = false,
  env = process.env,
  spawnSyncFn = spawnSync,
  logger = console,
  platform = process.platform,
  getuid = () => (typeof process.getuid === "function" ? process.getuid() : null),
} = {}) {
  const log = logger && typeof logger.log === "function" ? (m) => logger.log(m) : () => {};
  const warn = logger && typeof logger.warn === "function" ? (m) => logger.warn(m) : () => {};

  if (env?.NEONSKILL_NO_ACCELERATORS === "1") {
    log("  accelerators: skipped (NEONSKILL_NO_ACCELERATORS=1)");
    return {
      ok: true,
      skipped: true,
      dryRun: Boolean(dryRun),
      ripgrep: { status: "skipped", version: null, reason: null, hint: null },
      agyFast: {
        status: "skipped",
        version: null,
        profile: null,
        reason: null,
        hint: null,
      },
    };
  }

  if (dryRun) {
    let rgResult;
    if (skipRipgrep) {
      log("[dry-run] Skipping ripgrep (--no-ripgrep).");
      rgResult = { status: "skipped", version: null, reason: null, hint: null };
    } else {
      log("[dry-run] Would install ripgrep if missing.");
      rgResult = { status: "would_install", version: null, reason: null, hint: null };
    }

    let agyResult;
    if (skipAgyFast) {
      log("[dry-run] Skipping agy-fast (--no-agy-fast).");
      agyResult = {
        status: "skipped",
        version: null,
        profile: null,
        reason: null,
        hint: null,
      };
    } else {
      const rawRepo =
        Object.prototype.hasOwnProperty.call(env, "AGY_FAST_REPO") &&
        env.AGY_FAST_REPO !== undefined
          ? env.AGY_FAST_REPO
          : DEFAULT_AGY_FAST_REPO;
      const rawRef =
        Object.prototype.hasOwnProperty.call(env, "AGY_FAST_REF") &&
        env.AGY_FAST_REF !== undefined
          ? env.AGY_FAST_REF
          : DEFAULT_AGY_FAST_REF;
      const repoCheck = validateRepoUrl(rawRepo);
      const refCheck = validateRef(rawRef);
      if (!repoCheck.ok || !refCheck.ok) {
        const reason = !repoCheck.ok ? repoCheck.reason : refCheck.reason;
        const hint = formatManualAgyFastHint(
          DEFAULT_AGY_FAST_REPO,
          DEFAULT_AGY_FAST_REF
        );
        warn(
          `[dry-run] warning: invalid agy-fast configuration (${reason}). Manual install: ${hint}`
        );
        agyResult = {
          status: "failed",
          version: null,
          profile: null,
          reason,
          hint,
        };
      } else {
        const existing = inspectAgyFast(antigravityDir);
        const ref = refCheck.value;
        const explicitRef = hasExplicitEnvRef(env);
        if (shouldSkipAgyFastReinstall(existing, ref, { update, explicitRef })) {
          log(
            `[dry-run] agy-fast ${existing.version ? `v${existing.version} ` : ""}already installed.`
          );
          agyResult = {
            status: "already_installed",
            version: existing.version,
            profile: existing.profile,
            reason: null,
            hint: null,
          };
        } else {
          const targetDir = path.join(antigravityDir, "plugins", "agy-fast");
          log(
            `[dry-run] Would install agy-fast (${ref}, compact profile) -> ${targetDir}`
          );
          agyResult = {
            status: "would_install",
            version: null,
            profile: "compact",
            reason: null,
            hint: null,
          };
        }
      }
    }

    return {
      ok: true,
      skipped: false,
      dryRun: true,
      ripgrep: rgResult,
      agyFast: agyResult,
    };
  }

  let uid = null;
  try {
    uid = typeof getuid === "function" ? getuid() : null;
  } catch {
    uid = null;
  }

  let rgResult;
  if (skipRipgrep) {
    log("  ripgrep: skipped (--no-ripgrep)");
    rgResult = { status: "skipped", version: null, reason: null, hint: null };
  } else {
    rgResult = installRipgrep({ env, spawnSyncFn, platform, uid });
    if (rgResult.status === "already_installed") {
      log(
        `  ripgrep already installed (${rgResult.version ? `v${rgResult.version}` : "version unknown"})`
      );
    } else if (rgResult.status === "installed") {
      log(
        `  installed ripgrep (${rgResult.version ? `v${rgResult.version}` : "installed"})`
      );
    } else {
      warn(
        `  warning: could not install ripgrep (${rgResult.reason}). Manual install: ${rgResult.hint}`
      );
    }
  }

  let agyResult;
  if (skipAgyFast) {
    log("  agy-fast: skipped (--no-agy-fast)");
    agyResult = {
      status: "skipped",
      version: null,
      profile: null,
      reason: null,
      hint: null,
    };
  } else {
    agyResult = installAgyFast({ antigravityDir, update, env, spawnSyncFn });
    if (agyResult.status === "already_installed") {
      log(
        `  agy-fast already installed (${agyResult.version ? `v${agyResult.version}` : "version unknown"}${agyResult.profile ? `, ${agyResult.profile}` : ""})`
      );
    } else if (agyResult.status === "installed") {
      log(
        `  installed agy-fast (${agyResult.version ? `v${agyResult.version}` : "installed"}${agyResult.profile ? `, ${agyResult.profile}` : ""})`
      );
    } else {
      warn(
        `  warning: could not install agy-fast (${agyResult.reason}). Manual install: ${agyResult.hint}`
      );
    }
  }

  return {
    ok: true,
    skipped: false,
    dryRun: false,
    ripgrep: rgResult,
    agyFast: agyResult,
  };
}

function parseAgyFastCheckOutput(output, currentVersion) {
  const text = String(output || "").trim();
  if (!text) {
    return { status: "up_to_date", latest: null, reason: null };
  }
  if (/already in progress/i.test(text)) {
    return {
      status: "up_to_date",
      latest: null,
      reason: text.split(/\r?\n/)[0],
    };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const latest =
        typeof parsed.latestVersion === "string" && parsed.latestVersion.trim()
          ? parsed.latestVersion.trim().replace(/^v/i, "")
          : null;
      if (latest && currentVersion) {
        return {
          status:
            normalizeVersionTag(latest) === normalizeVersionTag(currentVersion)
              ? "up_to_date"
              : "update_available",
          latest,
          reason: null,
        };
      }
      if (latest) {
        return { status: "update_available", latest, reason: null };
      }
    }
  } catch {
    // Plain-text output from agy-fast update --check.
  }

  const branchMatch = text.match(/Update available on branch\s+'([^']+)'/i);
  if (branchMatch && branchMatch[1]) {
    return {
      status: "update_available",
      latest: branchMatch[1],
      reason: null,
    };
  }

  const arrowMatch = text.match(
    /->\s*v?([0-9]+(?:\.[0-9]+)*(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?)/i
  );
  if (arrowMatch && arrowMatch[1]) {
    const latest = arrowMatch[1];
    const isSame =
      currentVersion &&
      normalizeVersionTag(latest) === normalizeVersionTag(currentVersion);
    return {
      status: isSame ? "up_to_date" : "update_available",
      latest,
      reason: null,
    };
  }

  if (/already up to date/i.test(text)) {
    return {
      status: "up_to_date",
      latest: currentVersion || null,
      reason: null,
    };
  }

  const availMatch = text.match(
    /available[^\n]*?\bv?([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)?)/i
  );
  if (availMatch && availMatch[1]) {
    const latest = availMatch[1];
    const isSame =
      currentVersion &&
      normalizeVersionTag(latest) === normalizeVersionTag(currentVersion);
    return {
      status: isSame ? "up_to_date" : "update_available",
      latest,
      reason: null,
    };
  }

  return { status: "up_to_date", latest: null, reason: null };
}

function checkRipgrepOutdated({ env, spawnSyncFn, platform, currentVersion }) {
  if (platform !== "darwin" && platform !== "linux") {
    return { latest: null, status: "up_to_date", reason: null };
  }
  if (!commandExists("brew", { env, spawnSyncFn })) {
    return { latest: null, status: "up_to_date", reason: null };
  }
  try {
    const res = spawnSyncFn("brew", ["outdated", "--json=v2", "ripgrep"], {
      env: { ...env, NONINTERACTIVE: "1", HOMEBREW_NO_AUTO_UPDATE: "1" },
      stdio: "pipe",
      input: "",
      encoding: "utf8",
      timeout: 5000,
    });
    if (!res || res.error || res.status !== 0) {
      return {
        latest: null,
        status: "up_to_date",
        reason: extractFailureReason(res, "brew outdated check unavailable"),
      };
    }
    const parsed = JSON.parse(String(res.stdout || "{}"));
    const formulae = Array.isArray(parsed?.formulae) ? parsed.formulae : null;
    if (!formulae) {
      return {
        latest: null,
        status: "up_to_date",
        reason: "unexpected brew outdated JSON output",
      };
    }
    const entry = formulae.find((f) => f && f.name === "ripgrep");
    if (entry && typeof entry.current_version === "string" && entry.current_version.trim()) {
      const latest = entry.current_version.trim();
      const isSame =
        currentVersion &&
        normalizeVersionTag(latest) === normalizeVersionTag(currentVersion);
      return {
        latest,
        status: isSame ? "up_to_date" : "update_available",
        reason: null,
      };
    }
    return {
      latest: currentVersion || null,
      status: "up_to_date",
      reason: null,
    };
  } catch (err) {
    return {
      latest: null,
      status: "up_to_date",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function getManualRipgrepHint(platform) {
  if (platform === "darwin") return "brew upgrade ripgrep";
  if (platform === "win32") {
    return "winget upgrade -e --id BurntSushi.ripgrep.MSVC --accept-source-agreements --accept-package-agreements";
  }
  if (platform === "linux") {
    return "sudo apt-get update && sudo apt-get install --only-upgrade -y ripgrep";
  }
  return "https://github.com/BurntSushi/ripgrep#installation";
}

function upgradeRipgrep({ env, spawnSyncFn, platform, uid }) {
  const current = inspectRipgrep({ env, spawnSyncFn });
  if (!current.installed) {
    const inst = installRipgrep({ env, spawnSyncFn, platform, uid });
    return {
      status: inst.status,
      current: inst.version,
      latest: inst.version,
      reason: inst.reason,
      hint: inst.hint,
    };
  }

  if (platform === "darwin" || (platform === "linux" && commandExists("brew", { env, spawnSyncFn }))) {
    if (!commandExists("brew", { env, spawnSyncFn })) {
      return {
        status: "failed",
        current: current.version,
        latest: null,
        reason: "Homebrew (brew) not found",
        hint: "brew upgrade ripgrep",
      };
    }
    const res = spawnSyncFn("brew", ["upgrade", "ripgrep"], {
      env: {
        ...env,
        NONINTERACTIVE: "1",
        HOMEBREW_NO_AUTO_UPDATE: "1",
      },
      stdio: "pipe",
      input: "",
      encoding: "utf8",
      timeout: 120000,
    });
    if (res && !res.error && res.status === 0) {
      const after = inspectRipgrep({ env, spawnSyncFn });
      const upgraded =
        after.version &&
        current.version &&
        normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
      return {
        status: upgraded ? "updated" : "up_to_date",
        current: after.version || current.version,
        latest: after.version || current.version,
        reason: null,
        hint: null,
      };
    }
    return {
      status: "failed",
      current: current.version,
      latest: null,
      reason: extractFailureReason(res, "brew upgrade ripgrep failed"),
      hint: "brew upgrade ripgrep",
    };
  }

  if (platform === "win32") {
    if (!commandExists("winget", { env, spawnSyncFn })) {
      return {
        status: "failed",
        current: current.version,
        latest: null,
        reason: "winget not found",
        hint: getManualRipgrepHint(platform),
      };
    }
    const res = spawnSyncFn(
      "winget",
      [
        "upgrade",
        "-e",
        "--id",
        "BurntSushi.ripgrep.MSVC",
        "--accept-source-agreements",
        "--accept-package-agreements",
      ],
      {
        env,
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 120000,
      }
    );
    const combined = `${res?.stdout || ""}\n${res?.stderr || ""}`;
    if (res && !res.error && (res.status === 0 || /no available upgrade/i.test(combined))) {
      const after = inspectRipgrep({ env, spawnSyncFn });
      const upgraded =
        after.version &&
        current.version &&
        normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
      return {
        status: upgraded ? "updated" : "up_to_date",
        current: after.version || current.version,
        latest: after.version || current.version,
        reason: null,
        hint: null,
      };
    }
    return {
      status: "failed",
      current: current.version,
      latest: null,
      reason: extractFailureReason(res, "winget upgrade ripgrep failed"),
      hint: getManualRipgrepHint(platform),
    };
  }

  if (platform === "linux") {
    if (commandExists("apt-get", { env, spawnSyncFn })) {
      if (uid !== 0) {
        return {
          status: "failed",
          current: current.version,
          latest: null,
          reason: "apt-get requires root privileges",
          hint: "sudo apt-get update && sudo apt-get install --only-upgrade -y ripgrep",
        };
      }
      const nonInteractiveEnv = { ...env, DEBIAN_FRONTEND: "noninteractive" };
      const upd = spawnSyncFn("apt-get", ["update"], {
        env: nonInteractiveEnv,
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 120000,
      });
      if (!upd || upd.error || upd.status !== 0) {
        return {
          status: "failed",
          current: current.version,
          latest: null,
          reason: extractFailureReason(upd, "apt-get update failed"),
          hint: "sudo apt-get update && sudo apt-get install --only-upgrade -y ripgrep",
        };
      }
      const upg = spawnSyncFn("apt-get", ["install", "--only-upgrade", "-y", "ripgrep"], {
        env: nonInteractiveEnv,
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 120000,
      });
      if (upg && !upg.error && upg.status === 0) {
        const after = inspectRipgrep({ env, spawnSyncFn });
        const upgraded =
          after.version &&
          current.version &&
          normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
        return {
          status: upgraded ? "updated" : "up_to_date",
          current: after.version || current.version,
          latest: after.version || current.version,
          reason: null,
          hint: null,
        };
      }
      return {
        status: "failed",
        current: current.version,
        latest: null,
        reason: extractFailureReason(upg, "apt-get upgrade ripgrep failed"),
        hint: "sudo apt-get install --only-upgrade -y ripgrep",
      };
    }
    if (commandExists("pacman", { env, spawnSyncFn })) {
      if (uid !== 0) {
        return {
          status: "failed",
          current: current.version,
          latest: null,
          reason: "pacman requires root privileges",
          hint: "sudo pacman -S ripgrep",
        };
      }
      const upg = spawnSyncFn("pacman", ["-S", "--noconfirm", "ripgrep"], {
        env,
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 120000,
      });
      if (upg && !upg.error && upg.status === 0) {
        const after = inspectRipgrep({ env, spawnSyncFn });
        const upgraded =
          after.version &&
          current.version &&
          normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
        return {
          status: upgraded ? "updated" : "up_to_date",
          current: after.version || current.version,
          latest: after.version || current.version,
          reason: null,
          hint: null,
        };
      }
      return {
        status: "failed",
        current: current.version,
        latest: null,
        reason: extractFailureReason(upg, "pacman upgrade ripgrep failed"),
        hint: "sudo pacman -S ripgrep",
      };
    }
    if (commandExists("dnf", { env, spawnSyncFn })) {
      if (uid !== 0) {
        return {
          status: "failed",
          current: current.version,
          latest: null,
          reason: "dnf requires root privileges",
          hint: "sudo dnf upgrade -y ripgrep",
        };
      }
      const upg = spawnSyncFn("dnf", ["upgrade", "-y", "ripgrep"], {
        env,
        stdio: "pipe",
        input: "",
        encoding: "utf8",
        timeout: 120000,
      });
      if (upg && !upg.error && upg.status === 0) {
        const after = inspectRipgrep({ env, spawnSyncFn });
        const upgraded =
          after.version &&
          current.version &&
          normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
        return {
          status: upgraded ? "updated" : "up_to_date",
          current: after.version || current.version,
          latest: after.version || current.version,
          reason: null,
          hint: null,
        };
      }
      return {
        status: "failed",
        current: current.version,
        latest: null,
        reason: extractFailureReason(upg, "dnf upgrade ripgrep failed"),
        hint: "sudo dnf upgrade -y ripgrep",
      };
    }
    return {
      status: "failed",
      current: current.version,
      latest: null,
      reason: "No supported package manager found",
      hint: getManualRipgrepHint(platform),
    };
  }

  return {
    status: "failed",
    current: current.version,
    latest: null,
    reason: `Unsupported platform: ${platform}`,
    hint: getManualRipgrepHint(platform),
  };
}

function upgradeAgyFast({ antigravityDir, env, spawnSyncFn }) {
  const current = inspectAgyFast(antigravityDir);
  if (!current.installed) {
    const inst = installAgyFast({ antigravityDir, update: false, env, spawnSyncFn });
    return {
      status: inst.status,
      current: inst.version,
      latest: inst.version,
      rulesProfile: inst.profile,
      reason: inst.reason,
      hint: inst.hint,
    };
  }

  const unsafeScript = hasUnsafeScriptPath(antigravityDir);
  const installScript = unsafeScript
    ? null
    : resolveContainedRegularFile(
        antigravityDir,
        "plugins",
        "agy-fast",
        "scripts",
        "install.mjs"
      );
  const targetArgs = getTargetArgsIfCustom(current.path, env);
  const manualTargetFlag =
    targetArgs.length > 0 ? ` --target "${current.path}"` : "";
  const manualHint =
    `node "${installScript || path.join(current.path, "scripts", "install.mjs")}" update${manualTargetFlag} --rules-profile compact --swarm-rules off --auto-update off`;
  if (unsafeScript) {
    return {
      status: "failed",
      current: current.version,
      latest: null,
      rulesProfile: current.profile,
      reason: "Refused unsafe symlink or non-regular file at scripts/install.mjs",
      hint: formatManualAgyFastHint(DEFAULT_AGY_FAST_REPO, DEFAULT_AGY_FAST_REF),
    };
  }
  if (!installScript) {
    const inst = installAgyFast({ antigravityDir, update: true, env, spawnSyncFn });
    return {
      status: inst.status === "installed" ? "updated" : inst.status,
      current: inst.version || current.version,
      latest: inst.version,
      rulesProfile: inst.profile || current.profile,
      reason: inst.reason,
      hint: inst.hint,
    };
  }

  const res = spawnSyncFn(
    process.execPath,
    [
      installScript,
      "update",
      ...targetArgs,
      "--rules-profile",
      "compact",
      "--swarm-rules",
      "off",
      "--auto-update",
      "off",
    ],
    {
      env,
      stdio: "pipe",
      input: "",
      encoding: "utf8",
      timeout: 60000,
    }
  );
  if (res && !res.error && res.status === 0) {
    const after = inspectAgyFast(antigravityDir);
    const updated =
      after.version &&
      current.version &&
      normalizeVersionTag(after.version) !== normalizeVersionTag(current.version);
    return {
      status: updated ? "updated" : "up_to_date",
      current: after.version || current.version,
      latest: after.version || current.version,
      rulesProfile: after.profile || "compact",
      reason: null,
      hint: null,
    };
  }
  return {
    status: "failed",
    current: current.version,
    latest: null,
    rulesProfile: current.profile,
    reason: extractFailureReason(res, "agy-fast update failed"),
    hint: manualHint,
  };
}

export function updateAccelerators({
  antigravityDir = getDefaultAntigravityDir(),
  dryRun = false,
  checkOnly = false,
  skipAgyFast = false,
  skipRipgrep = false,
  env = process.env,
  spawnSyncFn = spawnSync,
  logger = console,
  platform = process.platform,
  getuid = () => (typeof process.getuid === "function" ? process.getuid() : null),
} = {}) {
  const log = logger && typeof logger.log === "function" ? (m) => logger.log(m) : () => {};
  const warn = logger && typeof logger.warn === "function" ? (m) => logger.warn(m) : () => {};

  if (env?.NEONSKILL_NO_ACCELERATORS === "1") {
    log("  accelerators: skipped (NEONSKILL_NO_ACCELERATORS=1)");
    return {
      ok: true,
      skipped: true,
      dryRun: Boolean(dryRun),
      checkOnly: Boolean(checkOnly),
      ripgrep: {
        status: "skipped",
        current: null,
        latest: null,
        reason: null,
        hint: null,
      },
      agyFast: {
        status: "skipped",
        current: null,
        latest: null,
        rulesProfile: null,
        reason: null,
        hint: null,
      },
    };
  }

  if (dryRun) {
    let rgResult;
    if (skipRipgrep) {
      log("[dry-run] Skipping ripgrep (--no-ripgrep).");
      rgResult = {
        status: "skipped",
        current: null,
        latest: null,
        reason: null,
        hint: null,
      };
    } else {
      log(
        checkOnly
          ? "[dry-run] Would check ripgrep version and outdated status."
          : "[dry-run] Would check/update ripgrep."
      );
      rgResult = {
        status: "would_update",
        current: null,
        latest: null,
        reason: null,
        hint: null,
      };
    }

    let agyResult;
    if (skipAgyFast) {
      log("[dry-run] Skipping agy-fast (--no-agy-fast).");
      agyResult = {
        status: "skipped",
        current: null,
        latest: null,
        rulesProfile: null,
        reason: null,
        hint: null,
      };
    } else {
      const existing = inspectAgyFast(antigravityDir);
      if (existing.installed) {
        log(
          checkOnly
            ? `[dry-run] Would check agy-fast${existing.version ? ` (current v${existing.version})` : ""} for updates.`
            : `[dry-run] Would update agy-fast${existing.version ? ` (current v${existing.version})` : ""} with --rules-profile compact --swarm-rules off --auto-update off.`
        );
        agyResult = {
          status: "would_update",
          current: existing.version,
          latest: null,
          rulesProfile: existing.profile,
          reason: null,
          hint: null,
        };
      } else {
        const targetDir = path.join(antigravityDir, "plugins", "agy-fast");
        log(
          `[dry-run] Would install agy-fast (${DEFAULT_AGY_FAST_REF}, compact profile) -> ${targetDir}`
        );
        agyResult = {
          status: "would_install",
          current: null,
          latest: null,
          rulesProfile: "compact",
          reason: null,
          hint: null,
        };
      }
    }

    return {
      ok: true,
      skipped: false,
      dryRun: true,
      checkOnly: Boolean(checkOnly),
      ripgrep: rgResult,
      agyFast: agyResult,
    };
  }

  if (checkOnly) {
    let rgResult;
    if (skipRipgrep) {
      rgResult = {
        status: "skipped",
        current: null,
        latest: null,
        reason: null,
        hint: null,
      };
    } else {
      const rgInfo = inspectRipgrep({ env, spawnSyncFn });
      if (!rgInfo.installed) {
        rgResult = {
          status: "missing",
          current: null,
          latest: null,
          reason: null,
          hint: getManualRipgrepHint(platform),
        };
      } else {
        const upstream = checkRipgrepOutdated({
          env,
          spawnSyncFn,
          platform,
          currentVersion: rgInfo.version,
        });
        rgResult = {
          status: upstream.status,
          current: rgInfo.version,
          latest: upstream.latest,
          reason: upstream.reason,
          hint: upstream.status === "update_available" ? getManualRipgrepHint(platform) : null,
        };
      }
    }

    let agyResult;
    if (skipAgyFast) {
      agyResult = {
        status: "skipped",
        current: null,
        latest: null,
        rulesProfile: null,
        reason: null,
        hint: null,
      };
    } else {
      const agyInfo = inspectAgyFast(antigravityDir);
      if (!agyInfo.installed) {
        agyResult = {
          status: "missing",
          current: null,
          latest: null,
          rulesProfile: null,
          reason: null,
          hint: formatManualAgyFastHint(DEFAULT_AGY_FAST_REPO, DEFAULT_AGY_FAST_REF),
        };
      } else if (hasUnsafeScriptPath(antigravityDir)) {
        agyResult = {
          status: "up_to_date",
          current: agyInfo.version,
          latest: null,
          rulesProfile: agyInfo.profile,
          reason: "Refused unsafe symlink or non-regular file at scripts/install.mjs",
          hint: null,
        };
      } else {
        const installScript = resolveContainedRegularFile(
          antigravityDir,
          "plugins",
          "agy-fast",
          "scripts",
          "install.mjs"
        );
        if (installScript) {
          const targetArgs = getTargetArgsIfCustom(agyInfo.path, env);
          const manualTargetFlag =
            targetArgs.length > 0 ? ` --target "${agyInfo.path}"` : "";
          let checkRes = null;
          try {
            checkRes = spawnSyncFn(
              process.execPath,
              [installScript, "update", "--check", ...targetArgs],
              {
                env,
                stdio: "pipe",
                input: "",
                encoding: "utf8",
                timeout: 8000,
              }
            );
          } catch (err) {
            checkRes = { error: err, status: 1, stdout: "", stderr: "" };
          }
          if (checkRes && !checkRes.error && checkRes.status === 0) {
            const parsed = parseAgyFastCheckOutput(
              `${checkRes.stdout || ""}\n${checkRes.stderr || ""}`,
              agyInfo.version
            );
            agyResult = {
              status: parsed.status,
              current: agyInfo.version,
              latest: parsed.latest,
              rulesProfile: agyInfo.profile,
              reason: parsed.reason || null,
              hint:
                parsed.status === "update_available"
                  ? `node "${installScript}" update${manualTargetFlag} --rules-profile compact --swarm-rules off --auto-update off`
                  : null,
            };
          } else {
            agyResult = {
              status: "up_to_date",
              current: agyInfo.version,
              latest: null,
              rulesProfile: agyInfo.profile,
              reason: extractFailureReason(checkRes, "agy-fast update check unavailable"),
              hint: null,
            };
          }
        } else {
          agyResult = {
            status: "up_to_date",
            current: agyInfo.version,
            latest: null,
            rulesProfile: agyInfo.profile,
            reason: "scripts/install.mjs not found",
            hint: null,
          };
        }
      }
    }

    return {
      ok: true,
      skipped: false,
      dryRun: false,
      checkOnly: true,
      ripgrep: rgResult,
      agyFast: agyResult,
    };
  }

  let uid = null;
  try {
    uid = typeof getuid === "function" ? getuid() : null;
  } catch {
    uid = null;
  }

  let rgResult;
  if (skipRipgrep) {
    log("  ripgrep: skipped (--no-ripgrep)");
    rgResult = {
      status: "skipped",
      current: null,
      latest: null,
      reason: null,
      hint: null,
    };
  } else {
    rgResult = upgradeRipgrep({ env, spawnSyncFn, platform, uid });
    if (rgResult.status === "failed") {
      warn(
        `  warning: could not update ripgrep (${rgResult.reason}). Manual command: ${rgResult.hint}`
      );
    } else {
      log(
        `  ripgrep: ${rgResult.status}${rgResult.current ? ` (v${rgResult.current})` : ""}`
      );
    }
  }

  let agyResult;
  if (skipAgyFast) {
    log("  agy-fast: skipped (--no-agy-fast)");
    agyResult = {
      status: "skipped",
      current: null,
      latest: null,
      rulesProfile: null,
      reason: null,
      hint: null,
    };
  } else {
    agyResult = upgradeAgyFast({ antigravityDir, env, spawnSyncFn });
    if (agyResult.status === "failed") {
      warn(
        `  warning: could not update agy-fast (${agyResult.reason}). Manual command: ${agyResult.hint}`
      );
    } else {
      log(
        `  agy-fast: ${agyResult.status}${agyResult.current ? ` (v${agyResult.current})` : ""}${agyResult.rulesProfile ? ` (${agyResult.rulesProfile})` : ""}`
      );
    }
  }

  return {
    ok: true,
    skipped: false,
    dryRun: false,
    checkOnly: false,
    ripgrep: rgResult,
    agyFast: agyResult,
  };
}
