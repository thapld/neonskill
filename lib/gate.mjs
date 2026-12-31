import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { loadGateConfig, resolveActiveSpecPath } from "./config.mjs";
import {
  DECISIONS_HARD_BYTES,
  DECISIONS_WARN_BYTES,
  validateSpec,
} from "./spec-parser.mjs";
import { parseReviewFile } from "./review-parser.mjs";

const RECEIPT_REL_PATH = path.join(".neonskill", "last-gate-diff.json");
const GATES_CONFIG_REL_PATH = ".neonskill/gates.json";
const DECISIONS_ARCHIVE_FILE_RE = /^docs\/decisions-archive\/(?:\d{4}-\d{2}|undated)\.md$/;
const MANAGED_HOOK_MARKER = "# neonskill-managed-hook v3";
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const LARGE_SCAN_EDGE_BYTES = 1 * 1024 * 1024;
const DEFAULT_CMD_TIMEOUT_MS = 10 * 60 * 1000;

const IS_WIN = process.platform === "win32";

const PEM_BLOCK_REGEX =
  /-----BEGIN [A-Z0-9 -]*PRIVATE KEY[A-Z0-9 -]*-----[\s\S]*?(?:-----END [A-Z0-9 -]*PRIVATE KEY[A-Z0-9 -]*-----|$)/g;

const SECRET_PATTERNS = [
  { type: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { type: "GitHub Token", regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/g },
  { type: "GitHub Fine-Grained Token", regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { type: "Anthropic API Key", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { type: "OpenAI API Key", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { type: "Google API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { type: "Slack Token", regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { type: "Private Key", regex: /-----BEGIN [A-Z0-9 -]*PRIVATE KEY[A-Z0-9 -]*-----/g },
];

// F11: allow shareable .neonskill/gates.json while blocking ephemeral state.
const TEMP_PATH_PATTERNS = [
  /^HANDOFF\.md$/,
  /^REVIEW\.md$/,
  /^\.scratch(?:\/|$)/,
  /^\.neonskill\/runs(?:\/|$)/,
  /^\.neonskill\/last-gate-diff\.json$/,
  /^\.neonskill\/(?!gates\.json$).+/,
];

// F26 & F32: Do NOT .trim() paths (preserves trailing spaces) and on POSIX do NOT rewrite literal '\' to '/'.
function normalizePosix(p) {
  const s = String(p || "");
  const normalized = IS_WIN ? s.replace(/\\/g, "/") : s;
  return normalized.replace(/^\.\//, "");
}

function expandHome(p) {
  const s = String(p || "");
  if (s === "~") return os.homedir();
  if (s.startsWith("~/")) return path.join(os.homedir(), s.slice(2));
  return s;
}

function runGit(repoRoot, args, { allowFail = false, encoding = "utf8" } = {}) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd: repoRoot,
      encoding,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return encoding === "buffer" ? Buffer.alloc(0) : "";
    const stderr = err?.stderr ? String(err.stderr).trim() : "";
    throw new Error(`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`);
  }
}

function gitRefExists(repoRoot, ref) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * F1: Resolve base ref to a verified commit-ish.
 * Checks local <base>^{commit}, then origin/<base>^{commit} when <base> has no '/'.
 * Hard-fails with a clear error if unresolvable.
 */
export function resolveBaseRef(repoRoot, baseBranch) {
  const raw = String(baseBranch || "").trim();
  if (!raw) {
    throw new Error("Base ref is empty (pass --base <branch> or set baseBranch in .neonskill/gates.json).");
  }
  if (gitRefExists(repoRoot, `${raw}^{commit}`)) {
    return raw;
  }
  if (!raw.includes("/") && gitRefExists(repoRoot, `origin/${raw}^{commit}`)) {
    return `origin/${raw}`;
  }
  throw new Error(
    `Base ref "${raw}" could not be resolved to a commit (checked "${raw}"${!raw.includes("/") ? ` and "origin/${raw}"` : ""}).`
  );
}

function stripOriginPrefix(ref) {
  return String(ref || "").startsWith("origin/") ? ref.slice("origin/".length) : String(ref || "");
}

function getCurrentBranch(repoRoot) {
  try {
    return runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim();
  } catch {
    return null;
  }
}

function isGitRepo(repoRoot) {
  try {
    return runGit(repoRoot, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

/**
 * F31: Hard base-branch guard refusing write/slice/commit operations on the resolved
 * base branch, main, master, or detached HEAD.
 */
export function checkNotOnBaseBranch(
  repoRoot,
  { baseBranch = null, cliOverrides = {} } = {}
) {
  if (!isGitRepo(repoRoot)) {
    return { ok: true, isGitRepo: false, currentBranch: null, baseBranch: null };
  }
  const currentBranch = getCurrentBranch(repoRoot);
  const mergedOverrides = { ...(cliOverrides || {}) };
  if (baseBranch) {
    mergedOverrides.baseBranch = baseBranch;
  }
  const config = loadGateConfig(repoRoot, mergedOverrides);
  let baseName = stripOriginPrefix(config.baseBranch || "main");
  try {
    baseName = stripOriginPrefix(resolveBaseRef(repoRoot, config.baseBranch));
  } catch {
    // Keep configured baseBranch name when ref cannot be resolved yet.
  }

  if (
    !currentBranch ||
    currentBranch === baseName ||
    currentBranch === "main" ||
    currentBranch === "master"
  ) {
    const label = currentBranch || "HEAD (detached)";
    return {
      ok: false,
      isGitRepo: true,
      currentBranch: label,
      baseBranch: baseName,
      error: `Refusing write/commit operation on protected or detached branch "${label}" (baseBranch="${baseName}"). Checkout a feature branch first.`,
    };
  }
  return { ok: true, isGitRepo: true, currentBranch, baseBranch: baseName };
}

function isPathInGitIndex(repoRoot, relPath) {
  try {
    execFileSync(
      "git",
      ["-c", "core.quotepath=false", "--literal-pathspecs", "ls-files", "--error-unmatch", "--", relPath],
      {
        cwd: repoRoot,
        stdio: "ignore",
      }
    );
    return true;
  } catch {
    return false;
  }
}

export function getHeadSha(repoRoot) {
  const sha = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    allowFail: true,
  }).trim();
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

function splitNul(text) {
  return String(text || "")
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => normalizePosix(entry));
}

function parsePorcelainZ(raw) {
  const parts = String(raw || "").split("\0");
  const entries = [];
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (!token || token.length < 3) continue;
    const xy = token.slice(0, 2);
    const filePath = normalizePosix(token.slice(3));
    let origPath = null;
    if ((xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") && i + 1 < parts.length) {
      i += 1;
      origPath = normalizePosix(parts[i]);
    }
    entries.push({ xy, path: filePath, origPath });
  }
  return entries;
}

export function tailLines(text, n = 40) {
  const lines = String(text || "").replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length === 1 && lines[0] === "") return "";
  return lines.slice(-n).join("\n");
}

function atomicWriteJson(filePath, data, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", {
    encoding: "utf8",
    mode,
  });
  fs.renameSync(tmpPath, filePath);
  fs.chmodSync(filePath, mode);
}

function globToRegex(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        regex += ".*";
        i += 1;
        if (pattern[i + 1] === "/") i += 1;
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

function matchesEntry(filePath, allowedPattern) {
  const norm = normalizePosix(allowedPattern);
  if (norm === filePath) return true;
  if (/[*?]/.test(norm)) {
    return globToRegex(norm).test(filePath);
  }
  return false;
}

function isAlwaysAllowedPath(filePath, specRelPath, allowlistExtra = []) {
  if (specRelPath) {
    const normSpec = normalizePosix(specRelPath);
    if (filePath === normSpec) return true;
    const specDir = path.posix.dirname(normSpec);
    if (specDir && specDir !== "." && filePath.startsWith(`${specDir}/`)) {
      return true;
    }
  }
  if (
    filePath === "DECISIONS.md" ||
    filePath === "CHANGELOG.md" ||
    filePath === "docs/LESSONS.md" ||
    filePath === GATES_CONFIG_REL_PATH ||
    DECISIONS_ARCHIVE_FILE_RE.test(filePath)
  ) {
    return true;
  }
  return allowlistExtra.some((entry) => matchesEntry(filePath, entry));
}

function isIgnoredWorkflowStatePath(filePath) {
  return (
    filePath === "REVIEW.md" ||
    filePath === "HANDOFF.md" ||
    filePath === ".neonskill/last-gate-diff.json" ||
    filePath.startsWith(".neonskill/runs/")
  );
}

function isTempPath(filePath) {
  return TEMP_PATH_PATTERNS.some((re) => re.test(filePath));
}

/**
 * F1, F8, F9: Collect changed/deleted/untracked paths using --no-renames and -z NUL delimiters.
 * Never swallows unexpected git failures.
 */
export function collectChangedFiles(repoRoot, baseRef) {
  const hasHead = Boolean(getHeadSha(repoRoot));
  let resolvedBase = null;
  if (hasHead) {
    resolvedBase = resolveBaseRef(repoRoot, baseRef);
  }

  const committed = hasHead
    ? splitNul(runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z", `${resolvedBase}...HEAD`]))
    : [];
  const staged = splitNul(runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z", "--cached"]));
  const unstaged = splitNul(runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z"]));
  const untracked = splitNul(
    runGit(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
  );

  const committedDeleted = hasHead
    ? splitNul(
        runGit(repoRoot, [
          "diff",
          "--no-renames",
          "--name-only",
          "-z",
          "--diff-filter=D",
          `${resolvedBase}...HEAD`,
        ])
      )
    : [];
  const stagedDeleted = splitNul(
    runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z", "--diff-filter=D", "--cached"])
  );
  const unstagedDeleted = splitNul(
    runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z", "--diff-filter=D"])
  );

  const trackedChanged = new Set([...committed, ...staged, ...unstaged]);
  const allChanged = new Set([...trackedChanged, ...untracked]);
  const deleted = new Set([...committedDeleted, ...stagedDeleted, ...unstagedDeleted]);

  return {
    resolvedBase: resolvedBase || baseRef,
    committed,
    staged,
    unstaged,
    untracked,
    trackedChanged: [...trackedChanged].sort(),
    allChanged: [...allChanged].sort(),
    deleted: [...deleted].sort(),
  };
}

function getFilteredDirtyEntries(repoRoot) {
  const raw = runGit(repoRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  return parsePorcelainZ(raw).filter(
    (entry) =>
      !isIgnoredWorkflowStatePath(entry.path) &&
      (!entry.origPath || !isIgnoredWorkflowStatePath(entry.origPath))
  );
}

/**
 * F2: Deterministic tree fingerprint covering HEAD + working tree state + gate inputs.
 */
export function computeTreeFingerprint(
  repoRoot,
  { specPath = "", baseRef = "", testCmd = "", formatCmd = "", lintCmd = "" } = {}
) {
  const headSha = getHeadSha(repoRoot);
  const dirtyEntries = getFilteredDirtyEntries(repoRoot);

  const diffHash = crypto.createHash("sha256");
  if (headSha) {
    diffHash.update(runGit(repoRoot, ["diff", "HEAD", "--binary"], { encoding: "buffer" }));
  } else {
    diffHash.update(runGit(repoRoot, ["diff", "--cached", "--binary"], { encoding: "buffer" }));
    diffHash.update(runGit(repoRoot, ["diff", "--binary"], { encoding: "buffer" }));
  }

  const untrackedHash = crypto.createHash("sha256");
  const untrackedPaths = dirtyEntries
    .filter((e) => e.xy === "??")
    .map((e) => e.path)
    .sort();
  for (const rel of untrackedPaths) {
    untrackedHash.update(`${rel}\0`);
    const abs = path.join(repoRoot, rel);
    try {
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) {
        untrackedHash.update(`symlink:${fs.readlinkSync(abs)}\0`);
      } else if (st.isFile()) {
        untrackedHash.update(fs.readFileSync(abs));
        untrackedHash.update("\0");
      }
    } catch {
      untrackedHash.update("missing\0");
    }
  }

  const payload = JSON.stringify({
    headSha,
    status: dirtyEntries.map((e) => `${e.xy}:${e.path}:${e.origPath || ""}`).sort(),
    diffDigest: diffHash.digest("hex"),
    untrackedDigest: untrackedHash.digest("hex"),
    specPath: normalizePosix(specPath),
    baseRef: String(baseRef || ""),
    testCmd: String(testCmd || ""),
    formatCmd: String(formatCmd || ""),
    lintCmd: String(lintCmd || ""),
  });

  const treeDigest = crypto.createHash("sha256").update(payload).digest("hex");
  return { headSha, treeDigest, dirtyEntries };
}

/**
 * F10: Redact high-signal secrets (including full or truncated PEM private key blocks)
 * from command strings, outputs, receipts, and PR bodies.
 */
export function redactSecrets(text) {
  let out = String(text || "");
  const foundTypes = new Set();

  PEM_BLOCK_REGEX.lastIndex = 0;
  if (PEM_BLOCK_REGEX.test(out)) {
    foundTypes.add("Private Key");
    PEM_BLOCK_REGEX.lastIndex = 0;
    out = out.replace(PEM_BLOCK_REGEX, "[REDACTED:Private Key]");
  }

  for (const pat of SECRET_PATTERNS) {
    if (pat.type === "Private Key") continue;
    pat.regex.lastIndex = 0;
    if (pat.regex.test(out)) {
      foundTypes.add(pat.type);
      pat.regex.lastIndex = 0;
      out = out.replace(pat.regex, `[REDACTED:${pat.type}]`);
    }
  }
  return {
    redacted: out,
    findings: [...foundTypes].map((type) => ({ type })),
  };
}

function scanBufferForSecrets(buf, relPath, findings, lineOffset = 0) {
  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return;
  }
  const lines = buf.toString("utf8").split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const lineText = lines[idx];
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      if (pat.regex.test(lineText)) {
        findings.push({ type: pat.type, file: relPath, line: lineOffset + idx + 1 });
        // Avoid double-reporting Anthropic sk-ant-* under OpenAI sk-*.
        if (pat.type === "Anthropic API Key") break;
      }
    }
  }
}

/**
 * Scan changed/added text files for high-signal secret patterns.
 * Returns { type, file, line } ONLY — never exposes raw secret values.
 * F9: emits explicit warning for files > 2 MB and scans head + tail edges.
 */
export function scanFilesForSecrets(repoRoot, filePaths, warnings = []) {
  const findings = [];
  for (const relPath of filePaths) {
    const absPath = path.join(repoRoot, relPath);
    let st;
    try {
      st = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink()) {
      continue;
    }
    if (st.size > MAX_SCAN_FILE_BYTES) {
      warnings.push(
        `File exceeds 2 MB secret-scan limit (scanned first/last 1 MB only): ${relPath} (${st.size} bytes)`
      );
      let fd;
      try {
        fd = fs.openSync(absPath, "r");
        const headBuf = Buffer.alloc(LARGE_SCAN_EDGE_BYTES);
        const headRead = fs.readSync(fd, headBuf, 0, LARGE_SCAN_EDGE_BYTES, 0);
        scanBufferForSecrets(headBuf.subarray(0, headRead), relPath, findings, 0);

        const tailOffset = Math.max(LARGE_SCAN_EDGE_BYTES, st.size - LARGE_SCAN_EDGE_BYTES);
        const tailLen = st.size - tailOffset;
        if (tailLen > 0) {
          const tailBuf = Buffer.alloc(tailLen);
          const tailRead = fs.readSync(fd, tailBuf, 0, tailLen, tailOffset);
          scanBufferForSecrets(tailBuf.subarray(0, tailRead), relPath, findings, 0);
        }
      } catch {
        continue;
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
      }
      continue;
    }

    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      continue;
    }
    scanBufferForSecrets(buf, relPath, findings, 0);
  }
  return findings;
}

/**
 * Executes an explicitly configured repo command (formatCmd/lintCmd/testCmd)
 * in the foreground using a shell so compound npm/shell scripts work as written.
 * User paths and CLI arguments are never passed through this function.
 * F10: Redacts secrets across the ENTIRE raw stdout + stderr BEFORE slicing the 40-line tail.
 */
function runConfiguredCommand(cmd, cwd, timeoutMs = DEFAULT_CMD_TIMEOUT_MS) {
  const res = spawnSync(cmd, {
    cwd,
    shell: true,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const combined = `${res.stdout || ""}${res.stderr ? (res.stdout ? "\n" : "") + res.stderr : ""}`;
  const fullRedacted = redactSecrets(combined);
  return {
    cmd: redactSecrets(cmd).redacted,
    exitCode: typeof res.status === "number" ? res.status : 1,
    output: fullRedacted.redacted,
    tail: tailLines(fullRedacted.redacted, 40),
    secretFindings: fullRedacted.findings,
    error: res.error ? redactSecrets(res.error.message).redacted : null,
  };
}

function writeReceipt(repoRoot, data) {
  const safeData = {
    ...data,
    testCmd: redactSecrets(data.testCmd || "").redacted,
    formatCmd: redactSecrets(data.formatCmd || "").redacted,
    lintCmd: redactSecrets(data.lintCmd || "").redacted,
    testTail: redactSecrets(data.testTail || "").redacted,
  };
  const absReceipt = path.join(repoRoot, RECEIPT_REL_PATH);
  atomicWriteJson(absReceipt, safeData, 0o600);
  return RECEIPT_REL_PATH.replace(/\\/g, "/");
}

function invalidateReceiptOnFailure(repoRoot, meta) {
  if (!fs.existsSync(path.join(repoRoot, RECEIPT_REL_PATH)) && !meta.forceWrite) {
    return null;
  }
  return writeReceipt(repoRoot, {
    headSha: meta.headSha ?? null,
    treeDigest: meta.treeDigest ?? null,
    specPath: meta.specPath ?? null,
    baseRef: meta.baseRef ?? null,
    testCmd: meta.testCmd ?? "",
    formatCmd: meta.formatCmd ?? "",
    lintCmd: meta.lintCmd ?? "",
    ok: false,
    testExitCode: meta.testExitCode ?? 1,
    testTail: meta.testTail ?? "",
    timestamp: new Date().toISOString(),
  });
}

const DEFAULT_DECISIONS_MAX_BYTES = DECISIONS_WARN_BYTES;
const DEFAULT_DECISIONS_KEEP_ENTRIES = 40;
const DEFAULT_DECISIONS_MIN_KEEP = 5;
const DEFAULT_DECISIONS_ARCHIVE_DIR = "docs/decisions-archive";
const FULL_DATE_RE = /(?<![A-Za-z0-9-])((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?![0-9])/;
const MONTH_DATE_RE = /(?<![A-Za-z0-9-])((?:19|20)\d{2})-(0[1-9]|1[0-2])(?![0-9-])/;
const ARCHIVE_BUCKET_RE = /^(?:\d{4}-\d{2}|undated)$/;
const BACKTICK_FENCE_RE = /^\s*(`{3,})[^`]*$/;
const TILDE_FENCE_RE = /^\s*(~{3,}).*$/;
const THEMATIC_BREAK_RE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const DATED_BULLET_RE = /^[-*]\s+(?:\*{0,2}|\[)(?:19|20)\d{2}-(?:0[1-9]|1[0-2])/;
const TOP_BULLET_RE = /^[-*]\s+\S/;
const SECTION_HEADING_RE = /^(#{2,3})\s+(.+?)\s*$/;

function detectDominantEol(text) {
  if (text.includes("\r\n")) return "\r\n";
  if (text.includes("\r") && !text.includes("\n")) return "\r";
  return "\n";
}

function extractDecisionDate(text) {
  const firstLine = String(text || "").split(/\r\n|\r|\n/, 1)[0] || "";
  const full = firstLine.match(FULL_DATE_RE);
  if (full) {
    return { date: full[0], bucket: `${full[1]}-${full[2]}` };
  }
  const month = firstLine.match(MONTH_DATE_RE);
  if (month) {
    return { date: month[0], bucket: `${month[1]}-${month[2]}` };
  }
  return { date: null, bucket: "undated" };
}

function compareDecisionDates(a, b) {
  if (a === b) return 0;
  if (a.length === 7 || b.length === 7) {
    const ma = a.slice(0, 7);
    const mb = b.slice(0, 7);
    if (ma === mb) return 0;
    return ma < mb ? -1 : 1;
  }
  return a < b ? -1 : 1;
}

function normalizeEntryKey(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n+$/, "")
    .trimEnd();
}

function atomicWriteText(filePath, content, mode = 0o644) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    fs.renameSync(tmpPath, filePath);
    fs.chmodSync(filePath, mode);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort temp cleanup.
    }
    throw err;
  }
}

function splitLinesPreserveEol(text) {
  if (!text) return [];
  const raw = text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) || [];
  if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop();
  return raw;
}

function stripEol(line) {
  return line.replace(/(?:\r\n|\r|\n)$/, "");
}

function updateFenceState(lineNoEol, state) {
  if (state.inFence) {
    const closeRe = state.char === "`" ? /^\s*(`+)\s*$/ : /^\s*(~+)\s*$/;
    const cm = lineNoEol.match(closeRe);
    if (cm && cm[1].length >= state.len) {
      state.inFence = false;
      state.char = "";
      state.len = 0;
    }
    return;
  }
  const bm = lineNoEol.match(BACKTICK_FENCE_RE);
  if (bm) {
    state.inFence = true;
    state.char = "`";
    state.len = bm[1].length;
    return;
  }
  const tm = lineNoEol.match(TILDE_FENCE_RE);
  if (tm) {
    state.inFence = true;
    state.char = "~";
    state.len = tm[1].length;
  }
}

function extractEol(line) {
  const m = String(line || "").match(/(?:\r\n|\r|\n)$/);
  return m ? m[0] : "";
}

function makeDecisionEntry(index, rawBlock, containerId = null, trailingSep = "") {
  const entryText = rawBlock.replace(/(?:\r\n|\r|\n)$/, "");
  const { date, bucket } = extractDecisionDate(entryText);
  return {
    index,
    text: entryText,
    date,
    bucket,
    keep: entryText.includes("<!-- keep -->"),
    bytes: Buffer.byteLength(entryText, "utf8"),
    containerId,
    trailingSep,
  };
}

function countDatedBulletsInRange(bullets, start, end) {
  return bullets.filter(
    (b) => b.index >= start && b.index < end && DATED_BULLET_RE.test(b.text)
  ).length;
}

function extractNonBlankLines(text) {
  return splitLinesPreserveEol(text)
    .map((l) => stripEol(l))
    .filter((l) => l.trim() !== "");
}

function checkLineConservation(originalText, renderedText) {
  const origLines = extractNonBlankLines(originalText);
  const nextLines = extractNonBlankLines(renderedText);
  if (origLines.length !== nextLines.length) return false;
  for (let i = 0; i < origLines.length; i++) {
    if (origLines[i] !== nextLines[i]) return false;
  }
  return true;
}

function hasProseBeforeFirstBulletInRange(rawLines, bullets, start, end) {
  const firstBullet = bullets.find((b) => b.index >= start && b.index < end);
  if (!firstBullet) {
    for (let i = start; i < end; i++) {
      if (stripEol(rawLines[i]).trim() !== "") return true;
    }
    return false;
  }
  for (let i = start; i < firstBullet.index; i++) {
    if (stripEol(rawLines[i]).trim() !== "") return true;
  }
  return false;
}

function parseDecisionEntries(text) {
  const rawLines = splitLinesPreserveEol(text);
  const eol = detectDominantEol(text);

  // Annotate non-fenced heading and bullet positions (CommonMark fences + thematic breaks respected).
  const fence = { inFence: false, char: "", len: 0 };
  const headings = [];
  const bullets = [];
  for (let i = 0; i < rawLines.length; i++) {
    const lineNoEol = stripEol(rawLines[i]);
    const wasInFence = fence.inFence;
    updateFenceState(lineNoEol, fence);
    if (wasInFence) continue;
    if (fence.inFence && !wasInFence) continue;
    const hm = lineNoEol.match(SECTION_HEADING_RE);
    if (hm) {
      headings.push({ index: i, level: hm[1].length, text: hm[2] });
      continue;
    }
    if (!THEMATIC_BREAK_RE.test(lineNoEol) && TOP_BULLET_RE.test(lineNoEol)) {
      bullets.push({ index: i, text: lineNoEol });
    }
  }

  let mode = "bullets";
  let minHeadingLevel = null;
  let useContainerSections = false;

  if (headings.length > 0) {
    const h2s = headings.filter((h) => h.level === 2);
    const h3s = headings.filter((h) => h.level === 3);
    const allH2Undated = h2s.every((h) => extractDecisionDate(h.text).date === null);
    const anyH3Dated = h3s.some((h) => extractDecisionDate(h.text).date !== null);

    // F11a / F11b / Layout 1: promote ### ADRs only when all ## headings are undated AND
    // either ### headings are dated (any h2s.length >= 1, e.g. ## Decision Log + ## References)
    // or there is a single undated ## wrapper around >= 2 ### peer entries.
    if (h2s.length >= 1 && h3s.length >= 2 && allH2Undated && (anyH3Dated || h2s.length === 1)) {
      const h3MultiDated = h3s.some((h, idx) => {
        const start = h.index + 1;
        const end = idx + 1 < h3s.length ? h3s[idx + 1].index : rawLines.length;
        const nextHeading = headings.find((nh) => nh.index > h.index && nh.level <= 3);
        const boundedEnd = nextHeading ? Math.min(end, nextHeading.index) : end;
        return countDatedBulletsInRange(bullets, start, boundedEnd) >= 2;
      });
      if (!h3MultiDated) {
        mode = "headings";
        minHeadingLevel = 3;
      } else {
        mode = "bullets";
        useContainerSections = true;
      }
    } else {
      minHeadingLevel = h2s.length > 0 ? 2 : 3;
      const topHeadings = minHeadingLevel === 2 ? h2s : h3s;

      if (topHeadings.length === 1) {
        const only = topHeadings[0];
        const nextBoundary =
          headings.find((nh) => nh.index > only.index && nh.level <= only.level)?.index ??
          rawLines.length;
        const datedInside = countDatedBulletsInRange(bullets, only.index + 1, nextBoundary);
        const hasProse = hasProseBeforeFirstBulletInRange(
          rawLines,
          bullets,
          only.index + 1,
          nextBoundary
        );
        const hasLeadingBullets = bullets.some((b) => b.index < only.index);
        // Layout 2 & F2 & F11b & N1: single dated section (< 2 dated bullets) OR single undated ADR
        // with prose (before first bullet or pure-prose with 0 bullets) stays 1 heading entry.
        if (
          !hasLeadingBullets &&
          ((extractDecisionDate(only.text).date !== null && datedInside < 2) ||
            (datedInside === 0 && hasProse))
        ) {
          mode = "headings";
        } else {
          mode = "bullets";
          useContainerSections = true;
        }
      } else if (topHeadings.length >= 2) {
        // Layouts 3 & 4 & F2: if ANY heading section (## or ###) holds >= 2 dated bullets,
        // treat headings as containers across ALL ## and ### headings so bullets rotate cleanly
        // without gluing sibling ### headings together.
        const hasMultiDatedBulletSection = headings.some((h, idx) => {
          const start = h.index + 1;
          const end = idx + 1 < headings.length ? headings[idx + 1].index : rawLines.length;
          return countDatedBulletsInRange(bullets, start, end) >= 2;
        });
        if (hasMultiDatedBulletSection) {
          mode = "bullets";
          useContainerSections = true;
        } else {
          mode = "headings";
        }
      }
    }
  }

  // Contiguous container-bullets mode: partition across ALL ## and ### headings with parent-h2
  // tracking, zero gaps over [0, rawLines.length), and leadingBullets bounded at headings[0].
  if (mode === "bullets" && useContainerSections && headings.length > 0) {
    const firstHeadingIdx = headings[0].index;
    const leadingBullets = bullets.filter((b) => b.index < firstHeadingIdx);
    const preambleEnd = leadingBullets.length > 0 ? leadingBullets[0].index : firstHeadingIdx;
    const preamble = rawLines.slice(0, preambleEnd).join("");

    const segments = [];
    const entries = [];
    let nextEntryIndex = 0;
    let currentH2Id = null;

    const addContainerSection = (secStart, secEnd, headingInfo) => {
      const hasHeading = Boolean(headingInfo);
      const id = segments.length;
      let parentId = null;
      if (hasHeading) {
        if (headingInfo.level === 2) {
          currentH2Id = id;
          parentId = null;
        } else {
          parentId = currentH2Id;
        }
      }

      const bodyStart = hasHeading ? secStart + 1 : secStart;
      const secBullets = bullets.filter((b) => b.index >= bodyStart && b.index < secEnd);

      if (secBullets.length === 0) {
        const hasStaticProse = rawLines
          .slice(bodyStart, secEnd)
          .some((l) => stripEol(l).trim() !== "");
        segments.push({
          kind: "container",
          id,
          level: hasHeading ? headingInfo.level : null,
          parentId,
          headerText: rawLines.slice(secStart, secEnd).join(""),
          hasStaticProse,
          entryIndices: [],
          trailingSep: "",
        });
        return;
      }

      const headerText = hasHeading ? rawLines.slice(secStart, secBullets[0].index).join("") : "";
      const hasStaticProse = hasHeading
        ? rawLines.slice(secStart + 1, secBullets[0].index).some((l) => stripEol(l).trim() !== "")
        : false;
      const entryIndices = [];

      for (let bi = 0; bi < secBullets.length; bi++) {
        const bStart = secBullets[bi].index;
        const bNext = bi + 1 < secBullets.length ? secBullets[bi + 1].index : secEnd;
        let sliceEnd = bNext;
        while (sliceEnd > bStart + 1 && stripEol(rawLines[sliceEnd - 1]).trim() === "") {
          sliceEnd -= 1;
        }
        const strippedEol = extractEol(rawLines[sliceEnd - 1]) || eol;
        const entryTrailingSep = `${strippedEol}${rawLines.slice(sliceEnd, bNext).join("")}`;
        const entry = makeDecisionEntry(
          nextEntryIndex++,
          rawLines.slice(bStart, sliceEnd).join(""),
          id,
          entryTrailingSep
        );
        entries.push(entry);
        entryIndices.push(entry.index);
      }

      segments.push({
        kind: "container",
        id,
        level: hasHeading ? headingInfo.level : null,
        parentId,
        headerText,
        hasStaticProse,
        entryIndices,
        trailingSep: "",
      });
    };

    if (leadingBullets.length > 0) {
      addContainerSection(leadingBullets[0].index, firstHeadingIdx, null);
    }
    for (let hi = 0; hi < headings.length; hi++) {
      const secStart = headings[hi].index;
      const secEnd = hi + 1 < headings.length ? headings[hi + 1].index : rawLines.length;
      addContainerSection(secStart, secEnd, headings[hi]);
    }

    // F12b: preserve user-authored empty placeholder headings (0 direct bullets & no child ### entries).
    const hasChildEntries = new Set();
    for (const seg of segments) {
      if (seg.kind === "container" && seg.parentId !== null && seg.entryIndices.length > 0) {
        hasChildEntries.add(seg.parentId);
      }
    }
    for (const seg of segments) {
      if (
        seg.kind === "container" &&
        seg.level !== null &&
        seg.entryIndices.length === 0 &&
        !hasChildEntries.has(seg.id)
      ) {
        seg.hasStaticProse = true;
      }
    }

    return {
      mode: "bullets",
      useContainerSections: true,
      eol,
      preamble,
      entries,
      segments,
    };
  }

  // Contiguous headings mode OR flat bullet mode (zero headings): cover [0, rawLines.length) with zero gaps.
  if (mode === "headings" && minHeadingLevel !== null) {
    const entryStarts = headings
      .filter((h) => h.level === minHeadingLevel)
      .map((h) => h.index);
    const stopBoundaries = headings
      .filter((h) => h.level <= minHeadingLevel)
      .map((h) => h.index);

    if (entryStarts.length === 0) {
      return {
        mode,
        useContainerSections: false,
        eol,
        preamble: text,
        entries: [],
        segments: [],
      };
    }

    const segments = [];
    const entries = [];
    const preamble = rawLines.slice(0, entryStarts[0]).join("");
    let cursor = entryStarts[0];

    for (let s = 0; s < entryStarts.length; s++) {
      const startIdx = entryStarts[s];
      if (cursor < startIdx) {
        segments.push({
          kind: "static",
          text: rawLines.slice(cursor, startIdx).join(""),
        });
      }
      let nextBoundary = rawLines.length;
      for (const b of stopBoundaries) {
        if (b > startIdx && b < nextBoundary) {
          nextBoundary = b;
          break;
        }
      }
      let sliceEnd = nextBoundary;
      while (sliceEnd > startIdx + 1 && stripEol(rawLines[sliceEnd - 1]).trim() === "") {
        sliceEnd -= 1;
      }
      const strippedEol = extractEol(rawLines[sliceEnd - 1]) || eol;
      const entry = makeDecisionEntry(s, rawLines.slice(startIdx, sliceEnd).join(""), null);
      entries.push(entry);
      const trailingSep = `${strippedEol}${rawLines.slice(sliceEnd, nextBoundary).join("")}`;
      segments.push({
        kind: "entry",
        entryIndex: entry.index,
        trailingSep,
      });
      cursor = nextBoundary;
    }

    if (cursor < rawLines.length) {
      segments.push({
        kind: "static",
        text: rawLines.slice(cursor).join(""),
      });
    }

    return {
      mode: "headings",
      useContainerSections: false,
      eol,
      preamble,
      entries,
      segments,
    };
  }

  // Flat bullet list with zero headings.
  const starts = bullets.map((b) => b.index);
  if (starts.length === 0) {
    return {
      mode,
      useContainerSections: false,
      eol,
      preamble: text,
      entries: [],
      segments: [],
    };
  }

  const preamble = rawLines.slice(0, starts[0]).join("");
  const entries = [];
  const segments = [];
  for (let s = 0; s < starts.length; s++) {
    const startIdx = starts[s];
    const nextBoundary = s + 1 < starts.length ? starts[s + 1] : rawLines.length;
    let sliceEnd = nextBoundary;
    while (sliceEnd > startIdx + 1 && stripEol(rawLines[sliceEnd - 1]).trim() === "") {
      sliceEnd -= 1;
    }
    const strippedEol = extractEol(rawLines[sliceEnd - 1]) || eol;
    const entry = makeDecisionEntry(s, rawLines.slice(startIdx, sliceEnd).join(""), null);
    entries.push(entry);
    segments.push({
      kind: "entry",
      entryIndex: entry.index,
      trailingSep: `${strippedEol}${rawLines.slice(sliceEnd, nextBoundary).join("")}`,
    });
  }

  return {
    mode: "bullets",
    useContainerSections: false,
    eol,
    preamble,
    entries,
    segments,
  };
}

function renderDecisionsContent(parsed, entries) {
  const { mode, useContainerSections, eol, preamble, segments } = parsed;
  const keptByIndex = new Map(entries.map((e) => [e.index, e]));

  if (useContainerSections && segments.length > 0) {
    // First pass: determine which container segments have kept bullets or static prose.
    const keepSeg = new Map();
    for (const seg of segments) {
      if (seg.kind === "static") {
        keepSeg.set(seg.id, true);
        continue;
      }
      const hasKeptBullet = seg.entryIndices.some((idx) => keptByIndex.has(idx));
      keepSeg.set(seg.id, Boolean(seg.hasStaticProse || hasKeptBullet));
    }
    // Second pass: keep parent h2 if any child h3 container is kept.
    for (const seg of segments) {
      if (seg.kind === "container" && seg.parentId !== null && keepSeg.get(seg.id)) {
        keepSeg.set(seg.parentId, true);
      }
    }

    const chunks = [];
    for (const seg of segments) {
      if (seg.kind === "static") {
        chunks.push(seg.text);
        continue;
      }
      if (!keepSeg.get(seg.id)) continue;
      const segEntries = seg.entryIndices
        .map((idx) => keptByIndex.get(idx))
        .filter(Boolean);
      if (segEntries.length === 0) {
        chunks.push(seg.headerText);
      } else {
        chunks.push(
          `${seg.headerText}${segEntries.map((e) => `${e.text}${e.trailingSep || eol}`).join("")}`
        );
      }
    }
    const out = `${preamble}${chunks.join("")}`;
    return out.replace(/(?:\r\n|\r|\n)+$/, eol);
  }

  if (segments.length > 0) {
    const chunks = [];
    for (const seg of segments) {
      if (seg.kind === "static") {
        chunks.push(seg.text);
        continue;
      }
      const entry = keptByIndex.get(seg.entryIndex);
      if (!entry) continue;
      const sep = seg.trailingSep || (mode === "headings" ? `${eol}${eol}` : eol);
      chunks.push(`${entry.text}${sep}`);
    }
    const out = `${preamble}${chunks.join("")}`;
    return out.replace(/(?:\r\n|\r|\n)+$/, eol);
  }

  if (entries.length === 0) {
    return preamble;
  }
  const sep = mode === "headings" ? `${eol}${eol}` : eol;
  return `${preamble}${entries.map((e) => e.text).join(sep)}${eol}`;
}

function detectChronologicalOrder(entries) {
  const dated = entries.filter((e) => e.date !== null);
  if (dated.length < 2) return "oldest-first";
  let asc = 0;
  let desc = 0;
  for (let i = 0; i < dated.length - 1; i++) {
    const cmp = compareDecisionDates(dated[i].date, dated[i + 1].date);
    if (cmp < 0) asc += 1;
    else if (cmp > 0) desc += 1;
  }
  return desc > asc ? "newest-first" : "oldest-first";
}

function isStrictSubpath(parentDir, childPath) {
  const rel = path.relative(parentDir, childPath);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function checkNoSymlinkChain(realRoot, absTarget, expectDir) {
  const rel = path.relative(realRoot, absTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, error: `Refusing path traversal outside repoDir: ${absTarget}` };
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = realRoot;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    const st = safeLstat(cur);
    if (!st) break;
    if (st.isSymbolicLink()) {
      return { ok: false, error: `Refusing to traverse symlink inside archive path: ${cur}` };
    }
    const isLast = i === parts.length - 1;
    if (!isLast || expectDir) {
      if (!st.isDirectory()) {
        return { ok: false, error: `Archive path component is not a directory: ${cur}` };
      }
    } else if (!st.isFile()) {
      return { ok: false, error: `Archive target is not a regular file: ${cur}` };
    }
  }
  return { ok: true };
}

function loadExistingArchiveKeys(content) {
  // Archive-aware top-level block extractor:
  // - Ignores fenced code blocks (CommonMark §4.5).
  // - Skips top-level H1 banner (`# DECISIONS Archive — ...`) outside heading blocks.
  // - Every `##` or `###` heading starts a top-level heading block extending until the next
  //   heading of equal or higher level (even when only 1 undated heading exists).
  // - Only top-level `-` / `*` bullets OUTSIDE any `##`/`###` heading block are standalone keys.
  const keys = new Set();
  const rawLines = splitLinesPreserveEol(content);
  const fence = { inFence: false, char: "", len: 0 };

  let blockStart = -1;
  let blockLevel = 0; // 0 = none, 2 = ##, 3 = ###, 99 = standalone bullet

  const flushBlock = (endIdx) => {
    if (blockStart < 0) return;
    let sliceEnd = endIdx;
    while (sliceEnd > blockStart + 1 && stripEol(rawLines[sliceEnd - 1]).trim() === "") {
      sliceEnd -= 1;
    }
    const blockText = rawLines.slice(blockStart, sliceEnd).join("");
    const key = normalizeEntryKey(blockText);
    if (key) keys.add(key);
    blockStart = -1;
    blockLevel = 0;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const lineNoEol = stripEol(rawLines[i]);
    const wasInFence = fence.inFence;
    updateFenceState(lineNoEol, fence);
    if (wasInFence || fence.inFence) continue;

    if (/^#\s+/.test(lineNoEol)) {
      flushBlock(i);
      continue;
    }
    const hm = lineNoEol.match(SECTION_HEADING_RE);
    if (hm) {
      const level = hm[1].length;
      if (blockLevel === 0 || blockLevel === 99 || level <= blockLevel) {
        flushBlock(i);
        blockStart = i;
        blockLevel = level;
      }
      continue;
    }
    if (
      (blockLevel === 0 || blockLevel === 99) &&
      !THEMATIC_BREAK_RE.test(lineNoEol) &&
      TOP_BULLET_RE.test(lineNoEol)
    ) {
      flushBlock(i);
      blockStart = i;
      blockLevel = 99;
    }
  }
  flushBlock(rawLines.length);
  return keys;
}

export function archiveDecisions(opts = {}) {
  const repoDirInput = opts.repoDir || process.cwd();
  const explicitMaxBytes = opts.maxBytes !== undefined;
  const explicitMinKeep = opts.minKeep !== undefined;
  const maxBytes = explicitMaxBytes ? opts.maxBytes : DEFAULT_DECISIONS_MAX_BYTES;
  const keepEntries =
    opts.keepEntries !== undefined ? opts.keepEntries : DEFAULT_DECISIONS_KEEP_ENTRIES;
  const minKeep = explicitMinKeep
    ? opts.minKeep
    : Math.min(DEFAULT_DECISIONS_MIN_KEEP, keepEntries);
  const dryRun = Boolean(opts.dryRun);
  const archiveDirInput = opts.archiveDir || DEFAULT_DECISIONS_ARCHIVE_DIR;

  const warnings = [];
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    return { ok: false, dryRun, changed: false, error: `maxBytes must be a positive integer (got ${maxBytes})`, warnings };
  }
  if (!Number.isInteger(keepEntries) || keepEntries < 1) {
    return { ok: false, dryRun, changed: false, error: `keepEntries must be a positive integer (got ${keepEntries})`, warnings };
  }
  if (!Number.isInteger(minKeep) || minKeep < 1) {
    return { ok: false, dryRun, changed: false, error: `minKeep must be a positive integer (got ${minKeep})`, warnings };
  }

  let realRepoDir;
  try {
    realRepoDir = fs.realpathSync(path.resolve(repoDirInput));
  } catch (err) {
    return {
      ok: false,
      dryRun,
      changed: false,
      error: `Invalid repoDir: ${err instanceof Error ? err.message : String(err)}`,
      warnings,
    };
  }

  // Validate archiveDir strictly stays inside realRepoDir and contains no symlinks.
  const absArchiveDir = path.resolve(realRepoDir, archiveDirInput);
  if (!isStrictSubpath(realRepoDir, absArchiveDir)) {
    return {
      ok: false,
      dryRun,
      changed: false,
      error: `Refusing archiveDir path traversal outside repoDir: ${archiveDirInput}`,
      warnings,
    };
  }
  const dirChain = checkNoSymlinkChain(realRepoDir, absArchiveDir, true);
  if (!dirChain.ok) {
    return { ok: false, dryRun, changed: false, error: dirChain.error, warnings };
  }
  if (fs.existsSync(absArchiveDir)) {
    const realArchiveDir = fs.realpathSync(absArchiveDir);
    if (!isStrictSubpath(realRepoDir, realArchiveDir)) {
      return {
        ok: false,
        dryRun,
        changed: false,
        error: `Refusing archiveDir escaping repoDir via realpath: ${archiveDirInput}`,
        warnings,
      };
    }
  }

  const decisionsPath = path.join(realRepoDir, "DECISIONS.md");
  const decStat = safeLstat(decisionsPath);
  if (!decStat) {
    return {
      ok: true,
      dryRun,
      changed: false,
      reason: "missing",
      decisionsPath,
      beforeBytes: 0,
      afterBytes: 0,
      totalEntries: 0,
      keptEntries: 0,
      archivedCount: 0,
      archiveFiles: [],
      warnings,
    };
  }
  if (decStat.isSymbolicLink()) {
    return {
      ok: false,
      dryRun,
      changed: false,
      decisionsPath,
      error: `Refusing to archive symlinked DECISIONS.md: ${decisionsPath}`,
      warnings,
    };
  }
  if (!decStat.isFile()) {
    return {
      ok: false,
      dryRun,
      changed: false,
      decisionsPath,
      error: `Refusing to archive non-regular DECISIONS.md: ${decisionsPath}`,
      warnings,
    };
  }
  const realDecisionsPath = fs.realpathSync(decisionsPath);
  if (!isStrictSubpath(realRepoDir, realDecisionsPath)) {
    return {
      ok: false,
      dryRun,
      changed: false,
      decisionsPath,
      error: `Refusing DECISIONS.md escaping repoDir: ${decisionsPath}`,
      warnings,
    };
  }

  const originalText = fs.readFileSync(decisionsPath, "utf8");
  const beforeBytes = Buffer.byteLength(originalText, "utf8");
  const parsed = parseDecisionEntries(originalText);
  const totalEntries = parsed.entries.length;

  if (beforeBytes <= maxBytes && totalEntries <= keepEntries) {
    return {
      ok: true,
      dryRun,
      changed: false,
      decisionsPath,
      beforeBytes,
      afterBytes: beforeBytes,
      totalEntries,
      keptEntries: totalEntries,
      archivedCount: 0,
      archiveFiles: [],
      warnings,
    };
  }

  if (totalEntries === 0) {
    return {
      ok: false,
      dryRun,
      changed: false,
      decisionsPath,
      beforeBytes,
      afterBytes: beforeBytes,
      totalEntries: 0,
      keptEntries: 0,
      archivedCount: 0,
      archiveFiles: [],
      error: "Could not segment DECISIONS.md into bullet or heading entries without risking data loss.",
      warnings,
    };
  }

  // Pre-write line-conservation guard: fail closed if rendering all entries would drop any non-blank line.
  const conservedAll = renderDecisionsContent(parsed, parsed.entries);
  if (!checkLineConservation(originalText, conservedAll)) {
    return {
      ok: false,
      dryRun,
      changed: false,
      decisionsPath,
      beforeBytes,
      afterBytes: beforeBytes,
      totalEntries,
      keptEntries: totalEntries,
      archivedCount: 0,
      archiveFiles: [],
      error: "Refusing to rewrite DECISIONS.md: parser conservation check failed",
      warnings,
    };
  }

  const order = detectChronologicalOrder(parsed.entries);
  const kept = [...parsed.entries];
  const archived = [];

  const findNextCandidateIndex = () => {
    if (parsed.useContainerSections) {
      let bestIdx = -1;
      for (let i = 0; i < kept.length; i++) {
        if (kept[i].keep) continue;
        if (bestIdx === -1) {
          bestIdx = i;
          continue;
        }
        const curDate = kept[i].date;
        const bestDate = kept[bestIdx].date;
        if (curDate === null && bestDate !== null) {
          bestIdx = i;
        } else if (curDate !== null && bestDate !== null) {
          const cmp = compareDecisionDates(curDate, bestDate);
          if (cmp < 0 || (cmp === 0 && order === "newest-first")) {
            bestIdx = i;
          }
        } else if (curDate === null && bestDate === null && order === "newest-first") {
          bestIdx = i;
        }
      }
      return bestIdx;
    }
    if (order === "newest-first") {
      for (let i = kept.length - 1; i >= 0; i--) {
        if (!kept[i].keep) return i;
      }
      return -1;
    }
    for (let i = 0; i < kept.length; i++) {
      if (!kept[i].keep) return i;
    }
    return -1;
  };

  let afterText = renderDecisionsContent(parsed, kept);
  let afterBytes = Buffer.byteLength(afterText, "utf8");

  // Phase 1: rotate oldest archivable entries down to minKeep while over maxBytes or keepEntries.
  while (kept.length > minKeep && (kept.length > keepEntries || afterBytes > maxBytes)) {
    const idx = findNextCandidateIndex();
    if (idx < 0) break;
    archived.push(kept.splice(idx, 1)[0]);
    afterText = renderDecisionsContent(parsed, kept);
    afterBytes = Buffer.byteLength(afterText, "utf8");
  }

  // Phase 2: when maxBytes was explicitly requested (without explicit minKeep), rotate down to 1
  // toward maxBytes; otherwise rotate below default minKeep only when exceeding the 20 KB hard cap.
  const hardCapBytes = Math.max(DECISIONS_HARD_BYTES, maxBytes);
  const phase2TargetBytes =
    explicitMaxBytes && !explicitMinKeep ? maxBytes : hardCapBytes;
  while (kept.length > 1 && afterBytes > phase2TargetBytes) {
    const idx = findNextCandidateIndex();
    if (idx < 0) break;
    archived.push(kept.splice(idx, 1)[0]);
    afterText = renderDecisionsContent(parsed, kept);
    afterBytes = Buffer.byteLength(afterText, "utf8");
  }

  if (afterBytes > maxBytes) {
    if (kept.length === 1) {
      warnings.push(
        `Single remaining DECISIONS.md entry exceeds target budget (${afterBytes} bytes > ${maxBytes} bytes); kept 1 newest entry to prevent emptying DECISIONS.md.`
      );
    } else if (kept.length <= minKeep) {
      warnings.push(
        `Kept ${kept.length} newest entries (minKeep=${minKeep}) totaling ${afterBytes} bytes (> ${maxBytes} bytes target, <= ${hardCapBytes} bytes hard cap).`
      );
    } else {
      warnings.push(
        `DECISIONS.md remains ${afterBytes} bytes (> ${maxBytes} bytes target) because remaining entries are marked <!-- keep -->.`
      );
    }
  }

  if (archived.length === 0) {
    return {
      ok: true,
      dryRun,
      changed: false,
      decisionsPath,
      beforeBytes,
      afterBytes: beforeBytes,
      totalEntries,
      keptEntries: kept.length,
      archivedCount: 0,
      archiveFiles: [],
      warnings,
    };
  }

  // Group archived entries by YYYY-MM / undated while preserving original relative order.
  archived.sort((a, b) => a.index - b.index);
  const byBucket = new Map();
  for (const entry of archived) {
    const bucket = ARCHIVE_BUCKET_RE.test(entry.bucket) ? entry.bucket : "undated";
    if (!byBucket.has(bucket)) byBucket.set(bucket, []);
    byBucket.get(bucket).push(entry);
  }

  const archivePlans = [];
  const archiveFiles = [];
  const sortedBuckets = [...byBucket.keys()].sort();
  for (const bucket of sortedBuckets) {
    const bucketEntries = byBucket.get(bucket);
    const targetPath = path.join(absArchiveDir, `${bucket}.md`);
    if (!isStrictSubpath(absArchiveDir, targetPath)) {
      return {
        ok: false,
        dryRun,
        changed: false,
        decisionsPath,
        error: `Refusing archive file escaping archiveDir: ${targetPath}`,
        warnings,
      };
    }
    const fileChain = checkNoSymlinkChain(realRepoDir, targetPath, false);
    if (!fileChain.ok) {
      return {
        ok: false,
        dryRun,
        changed: false,
        decisionsPath,
        error: fileChain.error,
        warnings,
      };
    }

    const exists = fs.existsSync(targetPath);
    const existingText = exists ? fs.readFileSync(targetPath, "utf8") : "";
    const preExistingKeys = exists ? loadExistingArchiveKeys(existingText) : new Set();
    const fileMode = exists ? fs.lstatSync(targetPath).mode & 0o777 : 0o644;

    const toAppend = [];
    for (const entry of bucketEntries) {
      const key = normalizeEntryKey(entry.text);
      if (exists && preExistingKeys.has(key)) {
        continue;
      }
      toAppend.push(entry);
    }

    const relArchivePath = path.relative(realRepoDir, targetPath).replace(/\\/g, "/");
    archiveFiles.push({
      path: relArchivePath,
      addedCount: toAppend.length,
    });

    if (toAppend.length === 0 && exists) {
      continue;
    }

    const archiveEol = exists ? detectDominantEol(existingText) : parsed.eol;
    const entrySep = parsed.mode === "headings" ? `${archiveEol}${archiveEol}` : archiveEol;
    const appendedBody = toAppend.map((e) => e.text).join(entrySep);

    let nextContent;
    if (!exists || !existingText.trim()) {
      nextContent = `# DECISIONS Archive — ${bucket}${archiveEol}${archiveEol}${appendedBody}${archiveEol}`;
    } else {
      // F13: when appending standalone bullet entries to an archive file containing ##/###
      // heading blocks, insert them right after the H1 banner (before the first ##/### heading)
      // so loadExistingArchiveKeys never swallows standalone bullets into a preceding heading block.
      let firstHeadingLineIdx = -1;
      let existingLines = null;
      if (parsed.mode === "bullets") {
        existingLines = splitLinesPreserveEol(existingText);
        const fState = { inFence: false, char: "", len: 0 };
        for (let li = 0; li < existingLines.length; li++) {
          const lineNoEol = stripEol(existingLines[li]);
          const wasInFence = fState.inFence;
          updateFenceState(lineNoEol, fState);
          if (wasInFence || fState.inFence) continue;
          if (SECTION_HEADING_RE.test(lineNoEol)) {
            firstHeadingLineIdx = li;
            break;
          }
        }
      }

      if (firstHeadingLineIdx >= 0 && existingLines) {
        const beforeHeading = existingLines
          .slice(0, firstHeadingLineIdx)
          .join("")
          .replace(/(?:\r\n|\r|\n)+$/, "");
        const fromHeading = existingLines.slice(firstHeadingLineIdx).join("");
        const lastBeforeLine =
          beforeHeading.split(/\r\n|\r|\n/).filter((l) => l.trim() !== "").pop() || "";
        const leadSep =
          !beforeHeading.trim()
            ? ""
            : !THEMATIC_BREAK_RE.test(lastBeforeLine) && TOP_BULLET_RE.test(lastBeforeLine)
              ? archiveEol
              : `${archiveEol}${archiveEol}`;
        nextContent = `${beforeHeading}${leadSep}${appendedBody}${archiveEol}${archiveEol}${fromHeading}`;
      } else {
        const trimmedEnd = existingText.replace(/(?:\r\n|\r|\n)$/, "");
        const joinSep = parsed.mode === "headings" ? `${archiveEol}${archiveEol}` : archiveEol;
        nextContent = `${trimmedEnd}${joinSep}${appendedBody}${archiveEol}`;
      }
    }

    archivePlans.push({
      targetPath,
      relArchivePath,
      nextContent,
      expectedBytes: Buffer.byteLength(nextContent, "utf8"),
      mode: fileMode,
    });
  }

  if (!dryRun) {
    // Atomic write order: write & verify every archive file FIRST, then rewrite DECISIONS.md.
    try {
      fs.mkdirSync(absArchiveDir, { recursive: true });
      for (const plan of archivePlans) {
        const recheck = checkNoSymlinkChain(realRepoDir, plan.targetPath, false);
        if (!recheck.ok) {
          return {
            ok: false,
            dryRun,
            changed: false,
            decisionsPath,
            error: recheck.error,
            warnings,
          };
        }
        atomicWriteText(plan.targetPath, plan.nextContent, plan.mode);
        const writtenStat = fs.lstatSync(plan.targetPath);
        if (!writtenStat.isFile() || writtenStat.size < plan.expectedBytes) {
          return {
            ok: false,
            dryRun,
            changed: false,
            decisionsPath,
            error: `Verification failed after writing archive file: ${plan.relArchivePath}`,
            warnings,
          };
        }
      }

      const decMode = decStat.mode & 0o777;
      atomicWriteText(decisionsPath, afterText, decMode);
    } catch (err) {
      return {
        ok: false,
        dryRun,
        changed: false,
        decisionsPath,
        error: err instanceof Error ? err.message : String(err),
        warnings,
      };
    }
  }

  return {
    ok: true,
    dryRun,
    changed: true,
    decisionsPath,
    beforeBytes,
    afterBytes,
    totalEntries,
    keptEntries: kept.length,
    archivedCount: archived.length,
    archiveFiles,
    warnings,
  };
}

export function runGateSpec(repoRoot, specPath = null, opts = {}) {
  let autoArchive = null;
  if (opts.autoArchive) {
    autoArchive = archiveDecisions({ repoDir: repoRoot });
    if (!autoArchive.ok) {
      return {
        command: "gate spec",
        ok: false,
        specPath: specPath || null,
        errors: [autoArchive.error || "Failed to auto-archive DECISIONS.md."],
        warnings: autoArchive.warnings || [],
        autoArchive,
      };
    }
  }
  const resolved = resolveActiveSpecPath(repoRoot, specPath);
  const result = validateSpec(repoRoot, resolved);
  const out = {
    command: "gate spec",
    ...result,
  };
  if (autoArchive) {
    out.autoArchive = autoArchive;
    if (autoArchive.warnings?.length) {
      out.warnings = [...(out.warnings || []), ...autoArchive.warnings];
    }
  }
  return out;
}

export function runGateDiff(repoRoot, specPath = null, opts = {}) {
  const errors = [];
  const warnings = [];
  const config = loadGateConfig(repoRoot, opts.cliOverrides || {});
  const resolvedSpec = resolveActiveSpecPath(repoRoot, specPath);
  const spec = validateSpec(repoRoot, resolvedSpec);

  if (!spec.ok) {
    const receiptPath = invalidateReceiptOnFailure(repoRoot, {
      specPath: spec.specPath,
      baseRef: config.baseBranch,
      testCmd: config.testCmd || "",
      formatCmd: config.formatCmd || "",
      lintCmd: config.lintCmd || "",
    });
    return {
      command: "gate diff",
      ok: false,
      specPath: spec.specPath,
      baseBranch: config.baseBranch,
      errors: [...spec.errors],
      warnings: [...spec.warnings],
      unlistedPaths: [],
      untaggedDeletes: [],
      secretFindings: [],
      lintResult: null,
      testResult: null,
      receiptPath,
    };
  }
  warnings.push(...spec.warnings);

  if (opts.format && config.formatCmd) {
    const fmtRes = runConfiguredCommand(config.formatCmd, repoRoot);
    if (fmtRes.secretFindings.length > 0) {
      const types = fmtRes.secretFindings.map((f) => f.type).join(", ");
      errors.push(`Format output leaked secret pattern (${types}) — redacted.`);
    }
    if (fmtRes.exitCode !== 0) {
      errors.push(
        `Formatter command failed (exit ${fmtRes.exitCode}): ${fmtRes.cmd}`
      );
    }
  }

  let changed;
  try {
    changed = collectChangedFiles(repoRoot, config.baseBranch);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const receiptPath = invalidateReceiptOnFailure(repoRoot, {
      specPath: spec.specPath,
      baseRef: config.baseBranch,
      testCmd: config.testCmd || "",
      formatCmd: config.formatCmd || "",
      lintCmd: config.lintCmd || "",
    });
    return {
      command: "gate diff",
      ok: false,
      specPath: spec.specPath,
      baseBranch: config.baseBranch,
      changedFiles: [],
      deletedFiles: [],
      unlistedPaths: [],
      untaggedDeletes: [],
      secretFindings: [],
      lintResult: null,
      testResult: null,
      receiptPath,
      errors: [msg],
      warnings,
    };
  }

  const resolvedBase = changed.resolvedBase;
  const trackedSet = new Set(changed.trackedChanged);
  const deletedSet = new Set(changed.deleted);

  const unlistedPaths = [];
  for (const filePath of changed.allChanged) {
    if (!trackedSet.has(filePath) && isIgnoredWorkflowStatePath(filePath)) {
      continue;
    }
    if (isAlwaysAllowedPath(filePath, spec.specPath, config.allowlistExtra)) {
      continue;
    }
    const allowed = spec.allowedPaths.some((entry) => matchesEntry(filePath, entry));
    if (!allowed) {
      unlistedPaths.push(filePath);
      errors.push(`Unlisted path outside Files Touched: ${filePath}`);
    }
  }

  const untaggedDeletes = [];
  for (const delPath of changed.deleted) {
    if (isAlwaysAllowedPath(delPath, spec.specPath, config.allowlistExtra)) {
      continue;
    }
    const tagged = spec.deletePaths.some((entry) => matchesEntry(delPath, entry));
    if (!tagged) {
      untaggedDeletes.push(delPath);
      errors.push(
        `Deleted tracked file not tagged Delete in Files Touched: ${delPath}`
      );
    }
  }

  let secretFindings = [];
  if (config.secretScan !== false) {
    const filesToScan = changed.allChanged.filter(
      (f) => !deletedSet.has(f) && (trackedSet.has(f) || !isIgnoredWorkflowStatePath(f))
    );
    secretFindings = scanFilesForSecrets(repoRoot, filesToScan, warnings);
    for (const hit of secretFindings) {
      errors.push(`Potential secret detected (${hit.type}) at ${hit.file}:${hit.line}`);
    }
  }

  const shouldRunTest =
    opts.test === true || (opts.test !== false && opts.noTest !== true && Boolean(config.testCmd));
  let lintResult = null;
  let testResult = null;
  let receiptPath = null;

  if (shouldRunTest && config.lintCmd) {
    lintResult = runConfiguredCommand(config.lintCmd, repoRoot);
    if (lintResult.secretFindings.length > 0) {
      const types = lintResult.secretFindings.map((f) => f.type).join(", ");
      errors.push(`Lint output leaked secret pattern (${types}) — redacted.`);
    }
    if (lintResult.exitCode !== 0) {
      errors.push(
        `Lint command failed (exit ${lintResult.exitCode}): ${lintResult.cmd}`
      );
    }
  }

  if (shouldRunTest) {
    if (!config.testCmd) {
      errors.push("No testCmd configured or auto-detected (pass --test-cmd or set .neonskill/gates.json).");
    } else {
      testResult = runConfiguredCommand(config.testCmd, repoRoot);
      if (testResult.secretFindings.length > 0) {
        const types = testResult.secretFindings.map((f) => f.type).join(", ");
        errors.push(`Test output leaked secret pattern (${types}) — redacted before saving receipt.`);
      }
      if (testResult.exitCode !== 0) {
        errors.push(
          `Test command failed (exit ${testResult.exitCode}): ${testResult.cmd}`
        );
      }

      const fp = computeTreeFingerprint(repoRoot, {
        specPath: spec.specPath,
        baseRef: resolvedBase,
        testCmd: config.testCmd || "",
        formatCmd: config.formatCmd || "",
        lintCmd: config.lintCmd || "",
      });

      receiptPath = writeReceipt(repoRoot, {
        headSha: fp.headSha,
        treeDigest: fp.treeDigest,
        specPath: spec.specPath,
        baseRef: resolvedBase,
        ok: errors.length === 0,
        testCmd: config.testCmd,
        formatCmd: config.formatCmd || "",
        lintCmd: config.lintCmd || "",
        testExitCode: testResult.exitCode,
        testTail: testResult.tail,
        timestamp: new Date().toISOString(),
      });
    }
  }

  if (!receiptPath && errors.length > 0) {
    const fp = computeTreeFingerprint(repoRoot, {
      specPath: spec.specPath,
      baseRef: resolvedBase,
      testCmd: config.testCmd || "",
      formatCmd: config.formatCmd || "",
      lintCmd: config.lintCmd || "",
    });
    receiptPath = invalidateReceiptOnFailure(repoRoot, {
      headSha: fp.headSha,
      treeDigest: fp.treeDigest,
      specPath: spec.specPath,
      baseRef: resolvedBase,
      testCmd: config.testCmd || "",
      formatCmd: config.formatCmd || "",
      lintCmd: config.lintCmd || "",
      testExitCode: 1,
      testTail: "",
    });
  }

  // F25: Commit allowlist-verified changes cleanly before review/ship.
  return {
    command: "gate diff",
    ok: errors.length === 0,
    specPath: spec.specPath,
    baseBranch: resolvedBase,
    changedFiles: changed.allChanged,
    deletedFiles: changed.deleted,
    unlistedPaths,
    untaggedDeletes,
    secretFindings,
    lintResult,
    testResult,
    receiptPath,
    errors,
    warnings,
  };
}

/**
 * F25 & F31: Deterministically stage and commit allowlist-verified dirty files (excluding
 * ignored workflow files) after gate diff passes so gate ship sees a clean tree.
 * Refuses protected base branches / detached HEAD and handles git rm / git mv staged deletions cleanly.
 */
export function commitVerifiedChanges(
  repoRoot,
  verifiedFiles = [],
  message = "chore(neonskill): stage verified changes",
  opts = {}
) {
  const branchCheck = checkNotOnBaseBranch(repoRoot, opts);
  if (!branchCheck.ok) {
    return {
      ok: false,
      committed: false,
      paths: [],
      error: branchCheck.error,
    };
  }

  let dirtyEntries;
  try {
    dirtyEntries = getFilteredDirtyEntries(repoRoot);
  } catch (err) {
    return {
      ok: false,
      committed: false,
      paths: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (dirtyEntries.length === 0) {
    return { ok: true, committed: false, paths: [], headSha: getHeadSha(repoRoot) };
  }

  const verifiedSet = new Set(verifiedFiles.map((f) => normalizePosix(f)));
  const pathsToStage = new Set();
  for (const entry of dirtyEntries) {
    if (!verifiedSet.has(entry.path)) {
      return {
        ok: false,
        committed: false,
        paths: [],
        error: `Refusing to commit unverified path not in gate diff result: ${entry.path}`,
      };
    }
    pathsToStage.add(entry.path);
    if (entry.origPath) {
      if (!verifiedSet.has(entry.origPath)) {
        return {
          ok: false,
          committed: false,
          paths: [],
          error: `Refusing to commit unverified original path not in gate diff result: ${entry.origPath}`,
        };
      }
      pathsToStage.add(entry.origPath);
    }
  }

  const ordered = [...pathsToStage].sort();
  const toAdd = [];
  const toRemoveCached = [];
  for (const rel of ordered) {
    const abs = path.join(repoRoot, rel);
    const stat = safeLstat(abs);
    if (stat) {
      toAdd.push(rel);
    } else if (isPathInGitIndex(repoRoot, rel)) {
      toRemoveCached.push(rel);
    }
    // Else: not on disk AND already removed from index (e.g., git rm / git mv) — deletion is already staged.
  }

  try {
    // Stage deletions BEFORE additions so replacing a directory (e.g., src/dir/x.mjs)
    // with a regular file (src/dir) never hits a git index D/F conflict.
    if (toRemoveCached.length > 0) {
      runGit(repoRoot, ["--literal-pathspecs", "rm", "--cached", "--quiet", "--", ...toRemoveCached]);
    }
    if (toAdd.length > 0) {
      runGit(repoRoot, ["--literal-pathspecs", "add", "--", ...toAdd]);
    }
    runGit(repoRoot, ["commit", "-m", message]);
    return { ok: true, committed: true, paths: ordered, headSha: getHeadSha(repoRoot) };
  } catch (err) {
    return {
      ok: false,
      committed: false,
      paths: ordered,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function safeLstat(abs) {
  try {
    return fs.lstatSync(abs, { throwIfNoEntry: false });
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      return null;
    }
    throw err;
  }
}

function readReceipt(repoRoot) {
  const abs = path.join(repoRoot, RECEIPT_REL_PATH);
  if (!fs.existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function buildPrBody({ spec, changedFiles, followUps, manualRepro, receipt }) {
  const lines = [];
  lines.push("## Summary");
  lines.push(spec.goal || `Implement changes defined in \`${spec.specPath}\`.`);
  lines.push("");

  lines.push("## Files Changed");
  if (changedFiles.length > 0) {
    for (const f of changedFiles) lines.push(`- \`${f}\``);
  } else {
    lines.push("- (no committed diff entries detected against base branch)");
  }
  lines.push("");

  if (followUps.length > 0) {
    lines.push("## Follow-ups");
    for (const item of followUps) {
      const label = item.id ? `**${item.id}**` : "Follow-up";
      const loc = item.fileLine ? ` (\`${item.fileLine}\`)` : "";
      lines.push(`- ${label}${loc}: ${item.summary || ""}`.trim());
    }
    lines.push("");
  }

  if (manualRepro) {
    lines.push("## Manual Reproduction");
    lines.push(manualRepro);
    lines.push("");
  }

  const safeCmd = redactSecrets(receipt.testCmd || "").redacted;
  const safeTail = redactSecrets(receipt.testTail || "(no output captured)").redacted;

  lines.push("## Verification");
  lines.push(`- Command: \`${safeCmd}\``);
  lines.push(`- Exit code: \`${receipt.testExitCode}\``);
  if (receipt.headSha) {
    lines.push(`- HEAD: \`${receipt.headSha}\``);
  }
  if (receipt.treeDigest) {
    lines.push(`- Tree digest: \`${receipt.treeDigest.slice(0, 12)}\``);
  }
  lines.push("");
  lines.push("```text");
  lines.push(safeTail);
  lines.push("```");
  lines.push("");

  lines.push("## Merge-Danger Call");
  const undoCost = spec?.undoCost || null;
  if (undoCost === "one-click") {
    lines.push("- One-click undo (reversible in 1 revert; verify blast radius before merging).");
  } else if (undoCost === "cleanup") {
    lines.push("- Cleanup undo (revert requires follow-up cleanup; verify blast radius before merging).");
  } else if (undoCost === "no-undo") {
    lines.push(
      "- No undo (irreversible / high blast radius — requires T5 Security audit and explicit owner sign-off before merging)."
    );
  } else {
    lines.push("- Two-way door (verify blast radius before merging).");
  }

  return lines.join("\n") + "\n";
}

function extractManualReproNote(repoRoot, specPath, reviewPath) {
  const sources = [];
  if (specPath) {
    const absSpec = path.isAbsolute(specPath) ? specPath : path.resolve(repoRoot, specPath);
    if (fs.existsSync(absSpec)) sources.push(fs.readFileSync(absSpec, "utf8"));
  }
  if (reviewPath && fs.existsSync(reviewPath)) {
    sources.push(fs.readFileSync(reviewPath, "utf8"));
  }
  for (const text of sources) {
    const match = text.match(/UntestableBug\s*[:—-]?\s*(.+)?/i);
    if (match) {
      const detail = (match[1] || "").trim();
      return detail
        ? `Manual verification required (UntestableBug): ${detail}`
        : "Manual verification required: change marked UntestableBug in SPEC/REVIEW.";
    }
  }
  return null;
}

export function runGateShip(repoRoot, specPath = null, opts = {}) {
  const errors = [];
  const warnings = [];
  const config = loadGateConfig(repoRoot, opts.cliOverrides || {});
  const spec = runGateSpec(repoRoot, specPath);

  if (!spec.ok) {
    return {
      command: "gate ship",
      ok: false,
      executed: false,
      specPath: spec.specPath,
      prBody: null,
      errors: [...spec.errors],
      warnings: [...spec.warnings],
    };
  }
  warnings.push(...spec.warnings);

  // F1: Resolve base ref strictly before proceeding.
  let resolvedBase;
  try {
    resolvedBase = resolveBaseRef(repoRoot, config.baseBranch);
  } catch (err) {
    return {
      command: "gate ship",
      ok: false,
      executed: false,
      specPath: spec.specPath,
      prBody: null,
      errors: [err instanceof Error ? err.message : String(err)],
      warnings,
    };
  }

  // F3: Fail closed when REVIEW.md is missing, REJECT/HOLD, or has unparsed findings.
  const reviewPath = path.join(repoRoot, "REVIEW.md");
  const review = parseReviewFile(reviewPath);
  if (!review.exists) {
    errors.push("REVIEW.md is missing (gate ship requires a completed review).");
  } else {
    if (review.verdict && review.verdict !== "PASS") {
      errors.push(`REVIEW.md verdict is ${review.verdict} — cannot ship.`);
    }
    if (review.parseError || review.unparsedFindingsWarning) {
      errors.push(`REVIEW.md parse failure: ${review.parseError || review.unparsedFindingsWarning}`);
    }
    if (review.openFixNow.length > 0 || review.legacySev12Count > 0) {
      const openIds = review.openFixNow.map((f) => f.id).join(", ");
      errors.push(
        `REVIEW.md has open Fix now / Severity 1-2 findings (${review.openFixNow.length} open, ${review.legacySev12Count} legacy sev 1-2): ${openIds}`
      );
    }
  }

  // F28: Enforce Reviewed-HEAD match when REVIEW.md or runner declares a reviewed commit SHA.
  const currentHead = getHeadSha(repoRoot);
  if (review.exists && currentHead) {
    for (const [label, sha] of [
      ["REVIEW.md Reviewed-HEAD", review.reviewedHead],
      ["runner expectedReviewedHead", opts.expectedReviewedHead],
    ]) {
      if (typeof sha === "string" && sha.trim()) {
        const normSha = sha.trim().toLowerCase();
        if (
          currentHead.toLowerCase() !== normSha &&
          !currentHead.toLowerCase().startsWith(normSha)
        ) {
          errors.push(
            `${label} (${normSha}) does not match current HEAD (${currentHead}). Re-run review after new commits before running gate ship.`
          );
        }
      }
    }
  }

  // F1, F9, F11: Strict NUL-delimited git checks for staged/tracked temp files.
  const staged = splitNul(runGit(repoRoot, ["diff", "--no-renames", "--name-only", "-z", "--cached"]));
  const tracked = splitNul(runGit(repoRoot, ["ls-files", "-z"]));
  const tempViolations = [...new Set([...staged, ...tracked])].filter(isTempPath);
  if (tempViolations.length > 0) {
    errors.push(
      `Temporary workflow file(s) are staged or tracked in git: ${tempViolations.join(", ")}`
    );
  }

  // F2: Refuse dirty working tree outside ignored workflow files so pushed commit equals verified tree.
  const dirtyEntries = getFilteredDirtyEntries(repoRoot);
  if (dirtyEntries.length > 0) {
    const paths = dirtyEntries.map((e) => e.path).join(", ");
    errors.push(
      `Working tree is dirty (${dirtyEntries.length} uncommitted/untracked path(s): ${paths}). Commit or clean changes before running gate ship.`
    );
  }

  if (errors.length > 0) {
    return {
      command: "gate ship",
      ok: false,
      executed: false,
      specPath: spec.specPath,
      review,
      tempViolations,
      prBody: null,
      errors,
      warnings,
    };
  }

  // F2: Validate receipt against exact HEAD + treeDigest + specPath + baseRef + commands.
  const fp = computeTreeFingerprint(repoRoot, {
    specPath: spec.specPath,
    baseRef: resolvedBase,
    testCmd: config.testCmd || "",
    formatCmd: config.formatCmd || "",
    lintCmd: config.lintCmd || "",
  });

  let receipt = readReceipt(repoRoot);
  const receiptFresh =
    receipt &&
    fp.headSha &&
    receipt.ok === true &&
    receipt.testExitCode === 0 &&
    receipt.headSha === fp.headSha &&
    receipt.treeDigest === fp.treeDigest &&
    receipt.specPath === spec.specPath &&
    receipt.baseRef === resolvedBase &&
    typeof receipt.testCmd === "string" &&
    receipt.testCmd.trim().length > 0 &&
    receipt.testCmd === (config.testCmd || "") &&
    (receipt.formatCmd || "") === (config.formatCmd || "") &&
    (receipt.lintCmd || "") === (config.lintCmd || "");

  if (!receiptFresh) {
    const diffCheck = runGateDiff(repoRoot, specPath, {
      test: true,
      cliOverrides: opts.cliOverrides,
    });
    if (!diffCheck.ok) {
      return {
        command: "gate ship",
        ok: false,
        executed: false,
        specPath: spec.specPath,
        review,
        tempViolations: [],
        prBody: null,
        errors: [
          "Fresh gate diff --test failed for current HEAD:",
          ...diffCheck.errors,
        ],
        warnings,
      };
    }
    receipt = readReceipt(repoRoot);
    if (!receipt || receipt.testExitCode !== 0 || receipt.ok !== true) {
      return {
        command: "gate ship",
        ok: false,
        executed: false,
        specPath: spec.specPath,
        review,
        tempViolations: [],
        prBody: null,
        errors: ["Missing passing test receipt after running gate diff --test."],
        warnings,
      };
    }
  }

  const changed = collectChangedFiles(repoRoot, resolvedBase);
  const extraFollowUps = Array.isArray(opts.extraFollowUps) ? opts.extraFollowUps : [];
  const mergedFollowUps = [...review.followUps];
  for (const item of extraFollowUps) {
    if (!mergedFollowUps.some((existing) => existing.id && existing.id === item.id)) {
      mergedFollowUps.push(item);
    }
  }

  const manualRepro = extractManualReproNote(repoRoot, spec.specPath, reviewPath);
  const prBody = buildPrBody({
    spec,
    changedFiles: changed.committed.length > 0 ? changed.committed : changed.allChanged,
    followUps: mergedFollowUps,
    manualRepro,
    receipt,
  });

  if (!opts.execute) {
    return {
      command: "gate ship",
      ok: true,
      executed: false,
      specPath: spec.specPath,
      baseBranch: resolvedBase,
      receipt,
      followUps: mergedFollowUps,
      prBody,
      errors: [],
      warnings,
    };
  }

  // F12: Hard-refuse pushing directly from base branch (or main/master) and pass --base to gh pr create.
  const currentBranch = getCurrentBranch(repoRoot);
  const baseBranchName = stripOriginPrefix(resolvedBase);
  if (
    !currentBranch ||
    currentBranch === baseBranchName ||
    currentBranch === "main" ||
    currentBranch === "master"
  ) {
    return {
      command: "gate ship",
      ok: false,
      executed: false,
      specPath: spec.specPath,
      baseBranch: resolvedBase,
      receipt,
      followUps: mergedFollowUps,
      prBody,
      errors: [
        `Refusing to push base branch "${currentBranch || "DETACHED"}". Switch to a feature branch before running gate ship --execute.`,
      ],
      warnings,
    };
  }

  const prTitle =
    (typeof opts.title === "string" && opts.title.trim()) ||
    spec.goal.slice(0, 72) ||
    `Ship ${spec.specPath}`;

  let tmpBodyFile = null;
  try {
    runGit(repoRoot, ["push", "-u", "origin", "HEAD"]);
    tmpBodyFile = path.join(
      os.tmpdir(),
      `neonskill-pr-body-${process.pid}-${Date.now()}.md`
    );
    fs.writeFileSync(tmpBodyFile, prBody, { encoding: "utf8", mode: 0o600 });
    const prOut = execFileSync(
      "gh",
      [
        "pr",
        "create",
        "--draft",
        "--base",
        baseBranchName,
        "--title",
        prTitle,
        "--body-file",
        tmpBodyFile,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    ).trim();
    return {
      command: "gate ship",
      ok: true,
      executed: true,
      specPath: spec.specPath,
      baseBranch: resolvedBase,
      receipt,
      followUps: mergedFollowUps,
      prBody,
      prUrl: prOut,
      errors: [],
      warnings,
    };
  } catch (err) {
    return {
      command: "gate ship",
      ok: false,
      executed: false,
      specPath: spec.specPath,
      baseBranch: resolvedBase,
      receipt,
      followUps: mergedFollowUps,
      prBody,
      errors: [err instanceof Error ? err.message : String(err)],
      warnings,
    };
  } finally {
    if (tmpBodyFile) {
      try {
        fs.rmSync(tmpBodyFile, { force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }
}

export function installGitHooks(repoRoot, opts = {}) {
  let hooksDir;
  let warning = null;
  try {
    const localHooksPath = runGit(
      repoRoot,
      ["config", "--local", "--get", "core.hooksPath"],
      { allowFail: true }
    ).trim();
    const globalHooksPath = runGit(
      repoRoot,
      ["config", "--get", "core.hooksPath"],
      { allowFail: true }
    ).trim();

    if (localHooksPath) {
      const expanded = expandHome(localHooksPath);
      hooksDir = path.isAbsolute(expanded)
        ? expanded
        : path.resolve(repoRoot, expanded);
    } else {
      const commonDirRaw = runGit(repoRoot, ["rev-parse", "--git-common-dir"]).trim();
      const commonDir = path.isAbsolute(commonDirRaw)
        ? commonDirRaw
        : path.resolve(repoRoot, commonDirRaw);
      hooksDir = path.join(commonDir, "hooks");
      if (globalHooksPath) {
        warning = `Global git core.hooksPath (${globalHooksPath}) overrides repo-local hooks and will prevent ${path.join(hooksDir, "pre-push")} from running until unset or configured locally.`;
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      hookPath: null,
      backupPath: null,
      warning: null,
    };
  }

  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, "pre-push");
  let backupPath = null;

  // F14: Use lstatSync to detect symlinks (including dangling symlinks) and refuse writing through them.
  const hookStat = fs.lstatSync(hookPath, { throwIfNoEntry: false });
  if (hookStat) {
    if (hookStat.isSymbolicLink()) {
      return {
        ok: false,
        error: `Refusing to write pre-push hook through symlink: ${hookPath}`,
        hookPath,
        backupPath: null,
        warning,
      };
    }
    if (!hookStat.isFile()) {
      return {
        ok: false,
        error: `Refusing to overwrite non-regular file at pre-push hook path: ${hookPath}`,
        hookPath,
        backupPath: null,
        warning,
      };
    }

    const existing = fs.readFileSync(hookPath, "utf8");
    const isManaged = existing.includes(MANAGED_HOOK_MARKER);
    if (!isManaged && !opts.force) {
      return {
        ok: false,
        error: `Refusing to overwrite existing non-neonskill pre-push hook at ${hookPath} without --force.`,
        hookPath,
        backupPath: null,
        warning,
      };
    }
    if (!isManaged && opts.force) {
      backupPath = `${hookPath}.pre-neonskill.bak`;
      // F27: Refuse writing backup through a symlink (including dangling symlink).
      const backupStat = fs.lstatSync(backupPath, { throwIfNoEntry: false });
      if (backupStat && backupStat.isSymbolicLink()) {
        return {
          ok: false,
          error: `Refusing to write hook backup through symlink: ${backupPath}`,
          hookPath,
          backupPath: null,
          warning,
        };
      }
      fs.copyFileSync(hookPath, backupPath);
      fs.chmodSync(backupPath, hookStat.mode);
    }
  }

  const script = `#!/usr/bin/env sh
${MANAGED_HOOK_MARKER}
set -e
REPO_ROOT="$(git rev-parse --show-toplevel)"
HAS_SPEC=""
for candidate in "$REPO_ROOT"/docs/specs/*/SPEC.md "$REPO_ROOT"/.scratch/specs/*/SPEC.md "$REPO_ROOT/SPEC.md"; do
  if [ -f "$candidate" ]; then
    HAS_SPEC="$candidate"
    break
  fi
done
if [ -z "$HAS_SPEC" ]; then
  exit 0
fi
if command -v neonskill >/dev/null 2>&1; then
  exec neonskill gate diff
fi
echo "neonskill pre-push hook skipped: neonskill binary not found in PATH" >&2
exit 0
`;

  fs.writeFileSync(hookPath, script, { encoding: "utf8", mode: 0o755 });
  fs.chmodSync(hookPath, 0o755);

  return {
    ok: true,
    hookPath,
    backupPath,
    marker: MANAGED_HOOK_MARKER,
    warning,
  };
}
