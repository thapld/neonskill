import fs from "node:fs";
import path from "node:path";
import {
  AGENTS_WARN_LINES,
  DECISIONS_HARD_BYTES,
  DECISIONS_WARN_BYTES,
  LESSONS_HARD_BYTES,
  LESSONS_HARD_LINES,
  countActiveLessonBullets,
  countLines,
  findDuplicateLessonCues,
} from "./spec-parser.mjs";

export const AGENTS_SOFT_LINES = 60;
export const AGENTS_HARD_LINES = AGENTS_WARN_LINES;
export const HANDOFF_WARN_BYTES = 10 * 1024;
export const HANDOFF_MAX_AGE_DAYS = 14;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const STALE_MODEL_IDS = [
  "opus-4-6",
  "opus-5-5",
  "sonnet-5-5",
  "gpt-5.6",
  "gemini-4-hydrogen",
];

const STALE_MODEL_RE =
  /(?<![a-z0-9])(opus-4-6|opus-5-5|sonnet-5-5|gpt-5\.6|gemini-4-hydrogen)(?![a-z0-9])/gi;

const KNOWN_REPO_PREFIXES = [
  ".agents/",
  ".github/",
  ".neonskill/",
  ".claude/",
  ".cursor/",
  ".windsurf/",
  "lib/",
  "src/",
  "skills/",
  "scripts/",
  "docs/",
  "tests/",
  "test/",
  "bin/",
  "agents/",
  "plugins/",
  "app/",
  "packages/",
  "pkg/",
  "cmd/",
  "internal/",
];

const FILE_EXT_RE = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;
const REPO_REL_PATH_RE =
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/;
const PLACEHOLDER_SEGMENT_RE = /\bYYYY\b|YYYY-MM|MM-DD|\bSLUG\b/i;
const INLINE_BACKTICK_RE = /(`+)([^`]+?)\1/g;

const LESSON_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "when", "not", "use",
  "are", "but", "you", "your", "can", "will", "all", "has", "have", "was",
  "were", "into", "out", "over", "under", "then", "than", "also", "only",
  "never", "always", "before", "after", "evidence",
]);

function isStrictSubpath(baseReal, candidate) {
  const rel = path.relative(baseReal, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function readSafeRepoFile(realRoot, relPath, skippedSymlinks) {
  const segments = relPath.split("/").filter(Boolean);
  if (segments.length === 0 || segments.includes("..")) return null;

  let current = realRoot;
  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]);
    let lstat;
    try {
      lstat = fs.lstatSync(current);
    } catch {
      return null;
    }
    if (lstat.isSymbolicLink()) {
      skippedSymlinks.push(path.relative(realRoot, current).replace(/\\/g, "/"));
      return null;
    }
    if (i < segments.length - 1 && !lstat.isDirectory()) {
      return null;
    }
    if (i === segments.length - 1 && !lstat.isFile()) {
      return null;
    }
  }

  let realFile;
  try {
    realFile = fs.realpathSync(current);
  } catch {
    return null;
  }
  if (!isStrictSubpath(realRoot, realFile)) {
    skippedSymlinks.push(relPath);
    return null;
  }

  const stat = fs.statSync(realFile);
  const text = fs.readFileSync(realFile, "utf8");
  return {
    relPath,
    text,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
    lines: countLines(text),
  };
}

function listLocalSkillFiles(realRoot, skippedSymlinks) {
  const skillsDir = path.join(realRoot, ".agents", "skills");
  let cur = realRoot;
  for (const seg of [".agents", "skills"]) {
    cur = path.join(cur, seg);
    let lstat;
    try {
      lstat = fs.lstatSync(cur);
    } catch {
      return [];
    }
    if (lstat.isSymbolicLink()) {
      skippedSymlinks.push(path.relative(realRoot, cur).replace(/\\/g, "/"));
      return [];
    }
    if (!lstat.isDirectory()) return [];
  }

  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const entryRel = `.agents/skills/${entry.name}`;
    const entryAbs = path.join(skillsDir, entry.name);
    let lstat;
    try {
      lstat = fs.lstatSync(entryAbs);
    } catch {
      continue;
    }
    if (lstat.isSymbolicLink()) {
      skippedSymlinks.push(entryRel);
      continue;
    }
    if (!lstat.isDirectory()) continue;

    const skillRel = `${entryRel}/SKILL.md`;
    const file = readSafeRepoFile(realRoot, skillRel, skippedSymlinks);
    if (file) files.push(file);
  }
  return files;
}

/**
 * Split text into line objects while tracking CommonMark-style fenced code blocks
 * (3+ backticks or 3+ tildes). Fence delimiter lines are marked inFence: true.
 */
function splitLinesWithFenceState(text) {
  const rawLines = String(text || "").split(/\r?\n/);
  const result = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!inFence) {
      const openMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2] || "";
        // CommonMark: backtick fence info strings may not contain backticks.
        if (marker[0] !== "`" || !info.includes("`")) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          result.push({ lineNumber: i + 1, text: line, inFence: true });
          continue;
        }
      }
      result.push({ lineNumber: i + 1, text: line, inFence: false });
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(line)) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      result.push({ lineNumber: i + 1, text: line, inFence: true });
    }
  }
  return result;
}

function extractCandidateRepoPath(rawSpan) {
  const trimmed = String(rawSpan || "").trim();
  if (!trimmed) return null;
  if (/\s/.test(trimmed)) return null;
  if (/^[-~/#@$]/.test(trimmed)) return null;
  if (/^[A-Za-z]:/.test(trimmed)) return null;
  if (/:\/\//.test(trimmed) || /^(?:https?|mailto|file):/i.test(trimmed)) return null;
  if (/[*?{}[\]<>$|"';()]/.test(trimmed)) return null;
  if (trimmed.includes("...") || trimmed.includes("//")) return null;

  let cleaned = trimmed
    .replace(/#[^#]*$/, "")
    .replace(/:\d+(?::\d+)?$/, "")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");

  if (!cleaned || !cleaned.includes("/")) return null;
  if (cleaned.startsWith("/") || cleaned.split("/").includes("..")) return null;
  if (PLACEHOLDER_SEGMENT_RE.test(cleaned)) return null;
  if (!REPO_REL_PATH_RE.test(cleaned)) return null;

  const hasKnownPrefix = KNOWN_REPO_PREFIXES.some((prefix) =>
    cleaned.startsWith(prefix)
  );
  const lastSeg = cleaned.slice(cleaned.lastIndexOf("/") + 1);
  const hasFileExt = FILE_EXT_RE.test(lastSeg) && !/^v?\d+\.\d+$/i.test(lastSeg);

  if (!hasKnownPrefix && !hasFileExt) return null;
  return cleaned;
}

function checkStalePaths(realRoot, file, findings) {
  const seen = new Set();
  for (const line of splitLinesWithFenceState(file.text)) {
    if (line.inFence) continue;
    INLINE_BACKTICK_RE.lastIndex = 0;
    let match;
    while ((match = INLINE_BACKTICK_RE.exec(line.text)) !== null) {
      const candidate = extractCandidateRepoPath(match[2]);
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);

      const absTarget = path.resolve(realRoot, candidate);
      if (!isStrictSubpath(realRoot, absTarget)) continue;

      let lstat;
      try {
        lstat = fs.lstatSync(absTarget);
      } catch (err) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") {
          findings.push({
            code: "stale_path",
            severity: "warn",
            file: file.relPath,
            line: line.lineNumber,
            value: candidate,
            message: `${file.relPath}:${line.lineNumber} references missing repo path \`${candidate}\`.`,
            suggestion: "Update or remove the stale path reference.",
          });
        }
        continue;
      }

      if (lstat.isSymbolicLink()) {
        // Broken internal symlinks count as stale; outside symlinks are skipped safely.
        try {
          const targetReal = fs.realpathSync(absTarget);
          if (!isStrictSubpath(realRoot, targetReal)) continue;
        } catch {
          findings.push({
            code: "stale_path",
            severity: "warn",
            file: file.relPath,
            line: line.lineNumber,
            value: candidate,
            message: `${file.relPath}:${line.lineNumber} references dangling symlink \`${candidate}\`.`,
            suggestion: "Update or remove the stale path reference.",
          });
        }
      }
    }
  }
}

function checkStaleModels(file, findings) {
  const seen = new Set();
  for (const line of splitLinesWithFenceState(file.text)) {
    if (line.inFence) continue;
    STALE_MODEL_RE.lastIndex = 0;
    let match;
    while ((match = STALE_MODEL_RE.exec(line.text)) !== null) {
      const modelId = match[1].toLowerCase();
      if (seen.has(modelId)) continue;
      seen.add(modelId);
      findings.push({
        code: "stale_model",
        severity: "warn",
        file: file.relPath,
        line: line.lineNumber,
        value: modelId,
        message: `${file.relPath}:${line.lineNumber} pins legacy model ID \`${modelId}\`.`,
        suggestion: "Run: neonskill routing check",
      });
    }
  }
}

function normalizeLessonBulletText(rawLine) {
  let body = String(rawLine || "")
    .replace(/^\s*(?:[-*]|\d+[.)])\s+/, "")
    .trim();
  while (true) {
    const next = body
      .replace(/^\[[^\]]*\]\s*:?\s*/, "")
      .replace(/^\d{4}-\d{2}-\d{2}\s*(?:[:—–-]\s*)?/, "")
      .trim();
    if (next === body) break;
    body = next;
  }
  body = body.replace(/\(evidence:[^)]*\)/gi, "").trim();
  return body
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeLesson(normText) {
  return new Set(
    normText
      .split(" ")
      .filter((w) => w.length >= 3 && !LESSON_STOPWORDS.has(w))
  );
}

function checkLessonsRatchet(file, findings) {
  const cueWarnings = findDuplicateLessonCues(file.text);
  const flaggedCueLines = new Set();

  for (const msg of cueWarnings) {
    const lineMatch = msg.match(/line\s+(\d+)/i);
    const lineNumber = lineMatch ? Number.parseInt(lineMatch[1], 10) : null;
    if (lineNumber) flaggedCueLines.add(lineNumber);
    findings.push({
      code: "ratchet_candidate",
      severity: "warn",
      file: file.relPath,
      line: lineNumber,
      message: msg,
      suggestion: "Graduate this repeated lesson into a <=1s test/lint/hook and delete the prose.",
    });
  }

  const bullets = [];
  for (const line of splitLinesWithFenceState(file.text)) {
    if (line.inFence) continue;
    if (!/^\s*(?:[-*]|\d+[.)])\s+\S/.test(line.text)) continue;
    const norm = normalizeLessonBulletText(line.text);
    if (!norm) continue;
    bullets.push({
      lineNumber: line.lineNumber,
      norm,
      tokens: tokenizeLesson(norm),
    });
  }

  const seenExact = new Map();
  const flaggedLines = new Set(flaggedCueLines);

  for (let i = 0; i < bullets.length; i++) {
    const cur = bullets[i];
    if (flaggedLines.has(cur.lineNumber)) {
      if (!seenExact.has(cur.norm)) seenExact.set(cur.norm, cur.lineNumber);
      continue;
    }

    if (seenExact.has(cur.norm)) {
      const firstLine = seenExact.get(cur.norm);
      const snippet = cur.norm.length > 60 ? `${cur.norm.slice(0, 60)}...` : cur.norm;
      flaggedLines.add(cur.lineNumber);
      findings.push({
        code: "ratchet_candidate",
        severity: "warn",
        file: file.relPath,
        line: cur.lineNumber,
        message: `${file.relPath}:${cur.lineNumber} duplicates lesson "${snippet}" from line ${firstLine} — graduate to an automated check and remove duplicate prose.`,
        suggestion: "Graduate into a <=1s lint/test/hook and delete the prose line.",
      });
      continue;
    }
    seenExact.set(cur.norm, cur.lineNumber);

    if (cur.tokens.size < 4) continue;
    for (let j = 0; j < i; j++) {
      const prev = bullets[j];
      if (prev.tokens.size < 4) continue;
      let shared = 0;
      for (const tok of cur.tokens) {
        if (prev.tokens.has(tok)) shared++;
      }
      if (shared < 4) continue;
      const union = cur.tokens.size + prev.tokens.size - shared;
      const jaccard = union > 0 ? shared / union : 0;
      if (jaccard >= 0.75) {
        const snippet = cur.norm.length > 60 ? `${cur.norm.slice(0, 60)}...` : cur.norm;
        flaggedLines.add(cur.lineNumber);
        findings.push({
          code: "ratchet_candidate",
          severity: "warn",
          file: file.relPath,
          line: cur.lineNumber,
          message: `${file.relPath}:${cur.lineNumber} is a near-duplicate of line ${prev.lineNumber} (${Math.round(jaccard * 100)}% overlap: "${snippet}") — merge or graduate into a <=1s check.`,
          suggestion: "Merge duplicate bullets or graduate to an automated ratchet check.",
        });
        break;
      }
    }
  }
}

/**
 * Strictly read-only zero-token hygiene pre-scanner for neon-cleanup Meditate Mode.
 */
export function runGateMeditate(repoPath = process.cwd(), options = {}) {
  const nowMs =
    typeof options.now === "number" && Number.isFinite(options.now)
      ? options.now
      : Date.now();

  if (typeof repoPath !== "string" || !repoPath.trim()) {
    return {
      command: "gate meditate",
      ok: false,
      error: "Repository path must be a non-empty string.",
      findings: [],
      hardBreaches: [],
      warnings: [],
    };
  }

  let realRoot;
  try {
    const resolved = path.resolve(repoPath);
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return {
        command: "gate meditate",
        ok: false,
        error: `Repository path is not a directory: ${resolved}`,
        findings: [],
        hardBreaches: [],
        warnings: [],
      };
    }
    realRoot = fs.realpathSync(resolved);
  } catch (err) {
    return {
      command: "gate meditate",
      ok: false,
      error: `Invalid repository path: ${err instanceof Error ? err.message : String(err)}`,
      findings: [],
      hardBreaches: [],
      warnings: [],
    };
  }

  const skippedSymlinks = [];
  const findings = [];
  const budgets = {};

  const agents = readSafeRepoFile(realRoot, "AGENTS.md", skippedSymlinks);
  const decisions = readSafeRepoFile(realRoot, "DECISIONS.md", skippedSymlinks);
  const lessons = readSafeRepoFile(realRoot, "docs/LESSONS.md", skippedSymlinks);
  const handoff = readSafeRepoFile(realRoot, "HANDOFF.md", skippedSymlinks);
  const memory = readSafeRepoFile(realRoot, "MEMORY.md", skippedSymlinks);
  const neon = readSafeRepoFile(realRoot, "NEON.md", skippedSymlinks);
  const localSkills = listLocalSkillFiles(realRoot, skippedSymlinks);

  const scannedFiles = [
    agents,
    decisions,
    lessons,
    handoff,
    memory,
    neon,
    ...localSkills,
  ]
    .filter(Boolean)
    .map((f) => f.relPath);

  // Budget: AGENTS.md
  if (agents) {
    let status = "ok";
    if (agents.lines > AGENTS_HARD_LINES) {
      status = "hard";
      findings.push({
        code: "budget_breach",
        severity: "hard",
        file: "AGENTS.md",
        line: null,
        value: agents.lines,
        message: `AGENTS.md is ${agents.lines} lines (hard limit: ${AGENTS_HARD_LINES}).`,
        suggestion: "Prune or move procedures into on-demand skills/references to get <= 60 lines.",
      });
    } else if (agents.lines > AGENTS_SOFT_LINES) {
      status = "warn";
      findings.push({
        code: "budget_warning",
        severity: "warn",
        file: "AGENTS.md",
        line: null,
        value: agents.lines,
        message: `AGENTS.md is ${agents.lines} lines (target: <= ${AGENTS_SOFT_LINES}).`,
        suggestion: "Trim non-essential prose or push details to on-demand skills.",
      });
    }
    budgets["AGENTS.md"] = { present: true, lines: agents.lines, bytes: agents.bytes, status };
  }

  // Budget: DECISIONS.md
  if (decisions) {
    let status = "ok";
    if (decisions.bytes > DECISIONS_HARD_BYTES) {
      status = "hard";
      findings.push({
        code: "budget_breach",
        severity: "hard",
        file: "DECISIONS.md",
        line: null,
        value: decisions.bytes,
        message: `DECISIONS.md is ${decisions.bytes} bytes (hard limit: ${DECISIONS_HARD_BYTES}).`,
        suggestion: "Run: neonskill gate archive-decisions",
      });
    } else if (decisions.bytes > DECISIONS_WARN_BYTES) {
      status = "warn";
      findings.push({
        code: "budget_warning",
        severity: "warn",
        file: "DECISIONS.md",
        line: null,
        value: decisions.bytes,
        message: `DECISIONS.md is ${decisions.bytes} bytes (warning threshold: ${DECISIONS_WARN_BYTES}).`,
        suggestion: "Run: neonskill gate archive-decisions",
      });
    }
    budgets["DECISIONS.md"] = { present: true, lines: decisions.lines, bytes: decisions.bytes, status };
  }

  // Budget: docs/LESSONS.md
  if (lessons) {
    const activeBullets = countActiveLessonBullets(lessons.text);
    const overBullets = activeBullets > LESSONS_HARD_LINES;
    const overBytes = lessons.bytes > LESSONS_HARD_BYTES;
    const status = overBullets || overBytes ? "warn" : "ok";
    if (overBullets || overBytes) {
      findings.push({
        code: "budget_warning",
        severity: "warn",
        file: "docs/LESSONS.md",
        line: null,
        value: { activeBullets, bytes: lessons.bytes },
        message: `docs/LESSONS.md has ${activeBullets} active bullets and ${lessons.bytes} bytes (budget: <= ${LESSONS_HARD_LINES} bullets and <= ${LESSONS_HARD_BYTES} bytes).`,
        suggestion: "Graduate repeated lessons to checks or FIFO-rotate oldest bullets.",
      });
    }
    budgets["docs/LESSONS.md"] = {
      present: true,
      lines: lessons.lines,
      activeBullets,
      bytes: lessons.bytes,
      status,
    };
  }

  // Budget & staleness: HANDOFF.md
  if (handoff) {
    const ageDays = Math.max(0, Math.floor((nowMs - handoff.mtimeMs) / MS_PER_DAY));
    let status = "ok";
    if (handoff.bytes > HANDOFF_WARN_BYTES) {
      status = "warn";
      findings.push({
        code: "budget_warning",
        severity: "warn",
        file: "HANDOFF.md",
        line: null,
        value: handoff.bytes,
        message: `HANDOFF.md is ${handoff.bytes} bytes (warning threshold: ${HANDOFF_WARN_BYTES}).`,
        suggestion: "Condense or archive expired HANDOFF.md notes.",
      });
    }
    if (nowMs - handoff.mtimeMs > HANDOFF_MAX_AGE_DAYS * MS_PER_DAY) {
      status = "warn";
      findings.push({
        code: "stale_handoff",
        severity: "warn",
        file: "HANDOFF.md",
        line: null,
        value: ageDays,
        message: `HANDOFF.md was last modified ${ageDays} days ago (threshold: ${HANDOFF_MAX_AGE_DAYS} days).`,
        suggestion: "Verify whether this handoff is expired and archive or remove it after approval.",
      });
    }
    budgets["HANDOFF.md"] = {
      present: true,
      lines: handoff.lines,
      bytes: handoff.bytes,
      ageDays,
      status,
    };
  }

  // Duplicate steering: NEON.md coexisting with AGENTS.md
  if (agents && neon) {
    findings.push({
      code: "duplicate_steering",
      severity: "warn",
      file: "NEON.md",
      line: null,
      value: "AGENTS.md",
      message: "NEON.md coexists with AGENTS.md (duplicate steering files risk drift and extra tokens).",
      suggestion: "Merge unique rules into AGENTS.md and retire NEON.md after owner approval.",
    });
  }

  // Dead repo-relative path references (AGENTS.md and docs/LESSONS.md)
  if (agents) checkStalePaths(realRoot, agents, findings);
  if (lessons) checkStalePaths(realRoot, lessons, findings);

  // Ratchet graduation candidates (docs/LESSONS.md)
  if (lessons) checkLessonsRatchet(lessons, findings);

  // Stale pinned model names (AGENTS.md, MEMORY.md, local .agents/skills/*/SKILL.md — NOT DECISIONS.md)
  if (agents) checkStaleModels(agents, findings);
  if (memory) checkStaleModels(memory, findings);
  for (const skillFile of localSkills) {
    checkStaleModels(skillFile, findings);
  }

  const hardBreaches = findings.filter((f) => f.severity === "hard");
  const earlyExit = findings.length < 3 && hardBreaches.length === 0;
  const status = earlyExit ? "clean" : "needs_meditate";
  const warnings = findings
    .filter((f) => f.severity === "warn")
    .map((f) => f.message);

  return {
    command: "gate meditate",
    ok: true,
    repoRoot: realRoot,
    status,
    earlyExit,
    scannedFiles,
    skippedSymlinks,
    budgets,
    findings,
    hardBreaches,
    warnings,
  };
}

export function formatMeditateReport(result) {
  if (!result || !result.ok) {
    return `ERROR (gate meditate): ${result?.error || "Unknown error"}`;
  }

  const lines = [];
  if (result.earlyExit) {
    lines.push(
      `CLEAN (gate meditate): ${result.repoRoot} — ${result.findings.length} finding(s), 0 hard breaches (early exit)`
    );
  } else {
    lines.push(
      `NEEDS MEDITATE (gate meditate): ${result.repoRoot} — status: ${result.status} (${result.findings.length} finding(s), ${result.hardBreaches.length} hard breach(es))`
    );
  }

  lines.push(
    `Scanned (${result.scannedFiles.length}): ${result.scannedFiles.length > 0 ? result.scannedFiles.join(", ") : "(none)"}`
  );
  if (result.skippedSymlinks?.length) {
    lines.push(`Skipped symlinks (${result.skippedSymlinks.length}): ${result.skippedSymlinks.join(", ")}`);
  }

  for (const f of result.findings) {
    const tag = f.severity === "hard" ? "HARD" : "WARN";
    lines.push(`  [${tag}] (${f.code}) ${f.message}`);
    if (f.suggestion) {
      lines.push(`         -> ${f.suggestion}`);
    }
  }

  if (result.earlyExit) {
    lines.push("Early-exit gate met: no file churn needed.");
  } else {
    lines.push("Next: run neon-cleanup Meditate Mode (references/meditate.md) — read-only plan, approval required before edits.");
  }

  return lines.join("\n");
}
