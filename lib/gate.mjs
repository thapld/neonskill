import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { loadGateConfig, resolveActiveSpecPath } from "./config.mjs";
import { validateSpec } from "./spec-parser.mjs";
import { parseReviewFile } from "./review-parser.mjs";

const RECEIPT_REL_PATH = path.join(".neonskill", "last-gate-diff.json");
const MANAGED_HOOK_MARKER = "# neonskill-managed-hook v3";
const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_CMD_TIMEOUT_MS = 10 * 60 * 1000;

const SECRET_PATTERNS = [
  { type: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { type: "GitHub Token", regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/ },
  { type: "GitHub Fine-Grained Token", regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { type: "Anthropic API Key", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { type: "OpenAI API Key", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { type: "Google API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { type: "Slack Token", regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { type: "Private Key", regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/ },
];

const TEMP_PATH_PATTERNS = [
  /^HANDOFF\.md$/,
  /^REVIEW\.md$/,
  /^\.scratch(?:\/|$)/,
  /^\.neonskill(?:\/|$)/,
];

function normalizePosix(p) {
  return String(p || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

function runGit(repoRoot, args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return "";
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

export function getHeadSha(repoRoot) {
  const sha = runGit(repoRoot, ["rev-parse", "HEAD"], { allowFail: true }).trim();
  return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
}

function splitLines(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((l) => normalizePosix(l))
    .filter(Boolean);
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
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`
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
    filePath === "docs/LESSONS.md"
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

export function collectChangedFiles(repoRoot, baseBranch) {
  const hasHead = Boolean(getHeadSha(repoRoot));
  const hasBase = hasHead && gitRefExists(repoRoot, baseBranch);

  const committed = hasBase
    ? splitLines(runGit(repoRoot, ["diff", "--name-only", `${baseBranch}...HEAD`], { allowFail: true }))
    : [];
  const staged = splitLines(runGit(repoRoot, ["diff", "--name-only", "--cached"], { allowFail: true }));
  const unstaged = splitLines(runGit(repoRoot, ["diff", "--name-only"], { allowFail: true }));
  const untracked = splitLines(
    runGit(repoRoot, ["ls-files", "--others", "--exclude-standard"], { allowFail: true })
  );

  const committedDeleted = hasBase
    ? splitLines(
        runGit(repoRoot, ["diff", "--name-only", "--diff-filter=D", `${baseBranch}...HEAD`], {
          allowFail: true,
        })
      )
    : [];
  const stagedDeleted = splitLines(
    runGit(repoRoot, ["diff", "--name-only", "--diff-filter=D", "--cached"], {
      allowFail: true,
    })
  );
  const unstagedDeleted = splitLines(
    runGit(repoRoot, ["diff", "--name-only", "--diff-filter=D"], { allowFail: true })
  );

  const trackedChanged = new Set([...committed, ...staged, ...unstaged]);
  const allChanged = new Set([...trackedChanged, ...untracked]);
  const deleted = new Set([...committedDeleted, ...stagedDeleted, ...unstagedDeleted]);

  return {
    committed,
    staged,
    unstaged,
    untracked,
    trackedChanged: [...trackedChanged].sort(),
    allChanged: [...allChanged].sort(),
    deleted: [...deleted].sort(),
  };
}

/**
 * Scan changed/added text files for high-signal secret patterns.
 * Returns { type, file, line } ONLY — never exposes raw secret values.
 */
export function scanFilesForSecrets(repoRoot, filePaths) {
  const findings = [];
  for (const relPath of filePaths) {
    const absPath = path.join(repoRoot, relPath);
    let st;
    try {
      st = fs.lstatSync(absPath);
    } catch {
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_SCAN_FILE_BYTES) {
      continue;
    }
    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      continue;
    }
    const probeLen = Math.min(buf.length, 8192);
    let isBinary = false;
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) {
        isBinary = true;
        break;
      }
    }
    if (isBinary) continue;

    const lines = buf.toString("utf8").split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx];
      for (const pat of SECRET_PATTERNS) {
        if (pat.regex.test(lineText)) {
          findings.push({ type: pat.type, file: relPath, line: idx + 1 });
          // Avoid double-reporting Anthropic sk-ant-* under OpenAI sk-*.
          if (pat.type === "Anthropic API Key") break;
        }
      }
    }
  }
  return findings;
}

/**
 * Executes an explicitly configured repo command (formatCmd/lintCmd/testCmd)
 * in the foreground using a shell so compound npm/shell scripts work as written.
 * User paths and CLI arguments are never passed through this function.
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
  return {
    cmd,
    exitCode: typeof res.status === "number" ? res.status : 1,
    output: combined,
    tail: tailLines(combined, 40),
    error: res.error ? res.error.message : null,
  };
}

export function runGateSpec(repoRoot, specPath = null) {
  const resolved = resolveActiveSpecPath(repoRoot, specPath);
  const result = validateSpec(repoRoot, resolved);
  return {
    command: "gate spec",
    ...result,
  };
}

export function runGateDiff(repoRoot, specPath = null, opts = {}) {
  const errors = [];
  const warnings = [];
  const config = loadGateConfig(repoRoot, opts.cliOverrides || {});
  const resolvedSpec = resolveActiveSpecPath(repoRoot, specPath);
  const spec = validateSpec(repoRoot, resolvedSpec);

  if (!spec.ok) {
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
      receiptPath: null,
    };
  }
  warnings.push(...spec.warnings);

  if (opts.format && config.formatCmd) {
    const fmtRes = runConfiguredCommand(config.formatCmd, repoRoot);
    if (fmtRes.exitCode !== 0) {
      errors.push(
        `Formatter command failed (exit ${fmtRes.exitCode}): ${config.formatCmd}`
      );
    }
  }

  const changed = collectChangedFiles(repoRoot, config.baseBranch);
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
    secretFindings = scanFilesForSecrets(repoRoot, filesToScan);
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
    if (lintResult.exitCode !== 0) {
      errors.push(
        `Lint command failed (exit ${lintResult.exitCode}): ${config.lintCmd}`
      );
    }
  }

  if (shouldRunTest) {
    if (!config.testCmd) {
      errors.push("No testCmd configured or auto-detected (pass --test-cmd or set .neonskill/gates.json).");
    } else {
      testResult = runConfiguredCommand(config.testCmd, repoRoot);
      if (testResult.exitCode !== 0) {
        errors.push(
          `Test command failed (exit ${testResult.exitCode}): ${config.testCmd}`
        );
      }
      const headSha = getHeadSha(repoRoot);
      const receipt = {
        headSha,
        specPath: spec.specPath,
        ok: errors.length === 0,
        testCmd: config.testCmd,
        testExitCode: testResult.exitCode,
        testTail: testResult.tail,
        timestamp: new Date().toISOString(),
      };
      const absReceipt = path.join(repoRoot, RECEIPT_REL_PATH);
      atomicWriteJson(absReceipt, receipt, 0o600);
      receiptPath = RECEIPT_REL_PATH.replace(/\\/g, "/");
    }
  }

  return {
    command: "gate diff",
    ok: errors.length === 0,
    specPath: spec.specPath,
    baseBranch: config.baseBranch,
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

  lines.push("## Verification");
  lines.push(`- Command: \`${receipt.testCmd}\``);
  lines.push(`- Exit code: \`${receipt.testExitCode}\``);
  if (receipt.headSha) {
    lines.push(`- HEAD: \`${receipt.headSha}\``);
  }
  lines.push("");
  lines.push("```text");
  lines.push(receipt.testTail || "(no output captured)");
  lines.push("```");
  lines.push("");

  lines.push("## Merge-Danger Call");
  lines.push("- Two-way door (verify blast radius before merging).");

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

  const reviewPath = path.join(repoRoot, "REVIEW.md");
  const review = parseReviewFile(reviewPath);
  if (review.openFixNow.length > 0 || review.legacySev12Count > 0) {
    const openIds = review.openFixNow.map((f) => f.id).join(", ");
    errors.push(
      `REVIEW.md has open Fix now / Severity 1-2 findings (${review.openFixNow.length} open, ${review.legacySev12Count} legacy sev 1-2): ${openIds}`
    );
  }

  const staged = splitLines(runGit(repoRoot, ["diff", "--name-only", "--cached"], { allowFail: true }));
  const tracked = splitLines(runGit(repoRoot, ["ls-files"], { allowFail: true }));
  const tempViolations = [...new Set([...staged, ...tracked])].filter(isTempPath);
  if (tempViolations.length > 0) {
    errors.push(
      `Temporary workflow file(s) are staged or tracked in git: ${tempViolations.join(", ")}`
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

  const headSha = getHeadSha(repoRoot);
  let receipt = readReceipt(repoRoot);
  const receiptFresh =
    receipt &&
    headSha &&
    receipt.headSha === headSha &&
    receipt.ok === true &&
    receipt.testExitCode === 0 &&
    typeof receipt.testCmd === "string" &&
    receipt.testCmd.trim().length > 0;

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

  const changed = collectChangedFiles(repoRoot, config.baseBranch);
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
      receipt,
      followUps: mergedFollowUps,
      prBody,
      errors: [],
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
      ["pr", "create", "--draft", "--title", prTitle, "--body-file", tmpBodyFile],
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
      hooksDir = path.isAbsolute(localHooksPath)
        ? localHooksPath
        : path.resolve(repoRoot, localHooksPath);
    } else {
      const commonDirRaw = runGit(repoRoot, ["rev-parse", "--git-common-dir"]).trim();
      const commonDir = path.isAbsolute(commonDirRaw)
        ? commonDirRaw
        : path.resolve(repoRoot, commonDirRaw);
      hooksDir = path.join(commonDir, "hooks");
      if (globalHooksPath) {
        warning = `Global git core.hooksPath (${globalHooksPath}) is configured; installed repo-local hook at ${path.join(hooksDir, "pre-push")} without modifying global hooks.`;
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

  if (fs.existsSync(hookPath)) {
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
      fs.copyFileSync(hookPath, backupPath);
      const st = fs.statSync(hookPath);
      fs.chmodSync(backupPath, st.mode);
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
