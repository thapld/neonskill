import fs from "node:fs";
import path from "node:path";

export const SPEC_WARN_BYTES = 25 * 1024;
export const SPEC_HARD_BYTES = 40 * 1024;
export const DECISIONS_WARN_BYTES = 15 * 1024;
export const DECISIONS_WARN_LINES = 60;
export const DECISIONS_HARD_BYTES = 20 * 1024;
export const LESSONS_HARD_BYTES = 4 * 1024;
export const LESSONS_HARD_LINES = 25;
export const AGENTS_WARN_BYTES = 8 * 1024;
export const AGENTS_WARN_LINES = 80;

export function countLines(text) {
  if (!text) return 0;
  return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

export function countActiveLessonBullets(text) {
  if (!text) return 0;
  return text
    .split(/\r?\n/)
    .filter((line) => /^\s*[-*]\s+\S/.test(line)).length;
}

const LESSON_ARROW_RE = /→|->/;
const LESSON_LIST_LINE_RE = /^\s*(?:[-*]|\d+[.)])\s+(.+)$/;
const LESSON_EVIDENCE_RE =
  /\bevidence\s*:|\bPR\s*#\d+|[\w./-]+\.[a-zA-Z0-9]{1,8}:\d+|\b(?:tests?|checks?|lint|ci|gate)\s*[:#(\[`]/i;

export function normalizeLessonCue(rawCue) {
  let cue = String(rawCue || "").trim();
  while (true) {
    const next = cue
      .replace(/^\[[^\]]*\]\s*:?\s*/, "")
      .replace(/^\d{4}-\d{2}-\d{2}\s*(?:[:—–-]\s*)?/, "")
      .trim();
    if (next === cue) break;
    cue = next;
  }
  return cue.replace(/\s+/g, " ").toLowerCase();
}

export function findDuplicateLessonCues(text) {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const seen = new Map();
  const warnings = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(LESSON_LIST_LINE_RE);
    if (!m) continue;
    const body = m[1];
    const arrowMatch = body.match(LESSON_ARROW_RE);
    if (!arrowMatch) continue;
    const cue = normalizeLessonCue(body.slice(0, arrowMatch.index));
    if (!cue) continue;
    if (seen.has(cue)) {
      warnings.push(
        `docs/LESSONS.md line ${i + 1}: repeated lesson cue "${cue}" (2nd+ hit, first at line ${seen.get(cue)}) — graduate to a ~1s automated test/lint/ratchet check and delete the prose line.`
      );
    } else {
      seen.set(cue, i + 1);
    }
  }
  return warnings;
}

export function findUnstructuredLessonLines(text) {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  const warnings = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*[-*]\s+\S/.test(line)) continue;
    if (!LESSON_ARROW_RE.test(line) || !LESSON_EVIDENCE_RE.test(line)) {
      warnings.push(
        `docs/LESSONS.md line ${i + 1} lacks 3-part evidence format (<cue> → <lesson> (evidence: <file:line or check>)).`
      );
    }
  }
  return warnings;
}

export function normalizeRelPath(rawPath) {
  const cleaned = String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
  if (!cleaned) return { ok: false, error: "empty path" };
  if (cleaned.startsWith("/") || /^[A-Za-z]:\//.test(cleaned)) {
    return { ok: false, error: `absolute path not allowed: ${rawPath}` };
  }
  const segments = cleaned.split("/");
  if (segments.includes("..")) {
    return { ok: false, error: `path traversal not allowed: ${rawPath}` };
  }
  return { ok: true, path: cleaned };
}

function collectHeadings(specText) {
  const headings = [];
  const lines = specText.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      headings.push({ level: m[1].length, text: m[2].trim(), line: i + 1 });
    }
  }
  return headings;
}

export function validateGrillStatus(specText) {
  const lines = specText.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = line.match(/^\s*(?:[-*]\s*)?\*{0,2}Grill Status\s*:\*{0,2}\s*(.+?)\s*$/i);
    if (!match) continue;
    const value = match[1].replace(/^\*{1,2}|\*{1,2}$/g, "").trim();
    if (/^Completed\s*\([^)]+\)/i.test(value)) {
      return { ok: true, value };
    }
    if (
      /^Skipped\s*\((?:explicit user opt-out|trivial mechanical chore|single-point bugfix)(?:[^)]*)\)/i.test(
        value
      )
    ) {
      return { ok: true, value };
    }
    return {
      ok: false,
      value,
      error: `Invalid Grill Status reason: "${value}". Expected Completed (...) or Skipped (explicit user opt-out | trivial mechanical chore).`,
    };
  }
  return {
    ok: false,
    value: null,
    error:
      "Missing required 'Grill Status:' line (expected Completed (...) or Skipped (explicit user opt-out | trivial mechanical chore)).",
  };
}

export function parseFilesTouchedSection(specText) {
  const entries = [];
  const allowedSet = new Set();
  const deleteSet = new Set();
  const errors = [];
  const warnings = [];

  const lines = specText.split(/\r?\n/);
  let inFence = false;
  let inSection = false;
  let sectionLevel = 0;
  let foundHeading = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].trim();
      if (/^Files Touched\b/i.test(title)) {
        foundHeading = true;
        inSection = true;
        sectionLevel = level;
        continue;
      }
      if (inSection && level <= sectionLevel) {
        inSection = false;
      }
      continue;
    }

    if (!inSection) continue;

    const bullet = line.match(/^\s*[-*]\s+(.+?)\s*$/);
    if (!bullet) continue;
    const body = bullet[1].trim();
    if (!body) continue;

    const canonical = body.match(/^`([^`]+)`\s+(?:—|--|-)\s*(Create|Modify|Delete)\b/i);
    if (!canonical) {
      errors.push(
        `Malformed Files Touched entry at line ${idx + 1}: "${body}". Expected canonical format: - \`path/to/file\` — Create|Modify|Delete`
      );
      continue;
    }

    const norm = normalizeRelPath(canonical[1]);
    if (!norm.ok) {
      errors.push(`Invalid Files Touched path at line ${idx + 1}: ${norm.error}`);
      continue;
    }

    const rawAction = canonical[2].toLowerCase();
    const action =
      rawAction === "create"
        ? "Create"
        : rawAction === "modify"
          ? "Modify"
          : "Delete";

    const isGlob = /[*?[\]]/.test(norm.path);
    entries.push({
      path: norm.path,
      action,
      isGlob,
      line: idx + 1,
      raw: line,
    });
    allowedSet.add(norm.path);
    if (action === "Delete") {
      deleteSet.add(norm.path);
    }
  }

  if (foundHeading && entries.length === 0 && errors.length === 0) {
    warnings.push("Files Touched section is empty.");
  }

  return {
    foundHeading,
    entries,
    allowedPaths: [...allowedSet],
    deletePaths: [...deleteSet],
    errors,
    warnings,
  };
}

export const MISSING_DESIGN_COUNCIL_WARNING =
  "SPEC.md is missing a 'Design Council:' header — for non-trivial architecture/feature work, run a bounded 2-round cross-model Design Council (Neon draft -> Claude Opus high critique) before locking SPEC.md.";

export const NO_UNDO_DESIGN_COUNCIL_WARNING =
  'SPEC.md marks Undo Cost as "no-undo" — require Design Council + T5 Security Specialist (claude:fable high <90% weekly / fallback gemini-4-carbon high) + explicit owner sign-off before shipping.';

export const VALID_UNDO_COSTS = ["one-click", "cleanup", "no-undo"];

function hasBalancedTrailingParens(str) {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && i < str.length - 1) return false;
    }
  }
  return depth === 0;
}

function findTopLevelDashIndex(str) {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth += 1;
    else if (ch === ")" && depth > 0) depth -= 1;
    else if (depth === 0) {
      if (ch === "—" || ch === "–") return i;
      if (
        ch === "-" &&
        i > 0 &&
        /\s/.test(str[i - 1]) &&
        i + 1 < str.length &&
        /\s/.test(str[i + 1])
      ) {
        return i;
      }
    }
  }
  return -1;
}

function stripUndoCostDetail(raw) {
  let s = String(raw || "").trim();
  // Strip outer markdown bold/italic wrapping if matched as a whole.
  s = s.replace(/^\*{1,2}|\*{1,2}$/g, "").trim();
  // Strip enclosing backticks if the whole token is backticked (no internal backticks).
  if (s.startsWith("`") && s.endsWith("`") && s.slice(1, -1).indexOf("`") === -1) {
    s = s.slice(1, -1).trim();
  }
  // Loop until stable: strip trailing balanced parentheticals first, then strip
  // dash suffixes (—, –, or spaced " - ") ONLY at parenthesis depth 0 so dashes
  // inside "(...)" never break valid headers while "one-click (a — b) — extra" works.
  let prev;
  do {
    prev = s;
    const parenIdx = s.indexOf("(");
    if (parenIdx > 0) {
      const tail = s.slice(parenIdx).trim();
      if (hasBalancedTrailingParens(tail)) {
        s = s.slice(0, parenIdx).trim();
      }
    }
    const dashIdx = findTopLevelDashIndex(s);
    if (dashIdx > 0) {
      s = s.slice(0, dashIdx).trim();
    }
  } while (s !== prev);
  // Strip residual outer backticks or emphasis around the level token itself.
  s = s.replace(/^\*{1,2}|\*{1,2}$/g, "").replace(/^`+|`+$/g, "").trim();
  return s.replace(/\s+/g, " ").toLowerCase();
}

export function validateUndoCost(specText) {
  const lines = specText.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = line.match(
      /^\s*(?:[-*]\s*)?\*{0,2}Undo Cost\s*:\*{0,2}\s*(.*?)\s*$/i
    );
    if (!match) continue;

    const raw = match[1].replace(/^\*{1,2}|\*{1,2}$/g, "").trim();
    if (!raw) {
      return {
        present: true,
        level: null,
        value: "",
        warning: `Invalid Undo Cost value: "". Expected one of: ${VALID_UNDO_COSTS.join(", ")}.`,
      };
    }

    const head = stripUndoCostDetail(raw);
    let level = null;
    if (/^(?:one-click|one\s+click|one_click)(?:\s+undo)?$/.test(head)) {
      level = "one-click";
    } else if (/^cleanup(?:\s+undo)?$/.test(head)) {
      level = "cleanup";
    } else if (/^(?:no-undo|no\s+undo|no_undo)$/.test(head)) {
      level = "no-undo";
    }

    if (!level) {
      return {
        present: true,
        level: null,
        value: raw,
        warning: `Invalid Undo Cost value: "${raw}". Expected one of: ${VALID_UNDO_COSTS.join(", ")}.`,
      };
    }

    return {
      present: true,
      level,
      value: raw,
      warning: null,
    };
  }

  return {
    present: false,
    level: null,
    value: null,
    warning: null,
  };
}

function extractDesignCouncilTail(value, keyword) {
  const re = new RegExp(`^${keyword}(.*)$`, "i");
  const m = value.match(re);
  if (!m) return null;
  const rest = m[1].trim();
  if (!rest) return { matched: true, hasDetail: false, detail: "" };
  if (rest.startsWith("(")) {
    if (!hasBalancedTrailingParens(rest)) return null;
    const inner = rest.slice(1, -1).trim();
    return { matched: true, hasDetail: true, detail: inner };
  }
  const dash = rest.match(/^(?:—|–|-)\s*(.*)$/);
  if (dash) {
    return { matched: true, hasDetail: true, detail: dash[1].trim() };
  }
  return null;
}

export function validateDesignCouncil(specText, grillValue = null) {
  const lines = specText.split(/\r?\n/);
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    // F16: Match Design Council: consistently whether empty, trailing spaces, or populated.
    const match = line.match(
      /^\s*(?:[-*]\s*)?\*{0,2}Design Council\s*:\*{0,2}\s*(.*?)\s*$/i
    );
    if (!match) continue;
    const value = match[1]
      .replace(/^\*{1,2}|\*{1,2}$/g, "")
      .replace(/^`+|`+$/g, "")
      .trim();
    if (!value) {
      return {
        ok: false,
        present: true,
        status: null,
        value: "",
        warning: null,
        error:
          "Invalid Design Council header: value is empty. Expected converged, escalated-to-owner, or skipped (<reason>).",
      };
    }

    const converged = extractDesignCouncilTail(value, "converged");
    if (converged) {
      return { ok: true, present: true, status: "converged", value, warning: null, error: null };
    }
    const escalated = extractDesignCouncilTail(value, "escalated-to-owner");
    if (escalated) {
      return {
        ok: true,
        present: true,
        status: "escalated-to-owner",
        value,
        warning: null,
        error: null,
      };
    }
    const skipped = extractDesignCouncilTail(value, "skipped");
    if (skipped) {
      const reason = String(skipped.detail || "")
        .replace(/^reason\s*:\s*/i, "")
        .trim();
      if (!reason) {
        return {
          ok: false,
          present: true,
          status: "skipped",
          value,
          warning: null,
          error:
            "Invalid Design Council header: 'skipped' requires a non-empty reason (e.g. Design Council: skipped (trivial single-file chore)).",
        };
      }
      return { ok: true, present: true, status: "skipped", value, warning: null, error: null };
    }
    return {
      ok: false,
      present: true,
      status: null,
      value,
      warning: null,
      error: `Invalid Design Council status: "${value}". Expected converged, escalated-to-owner, or skipped (<reason>).`,
    };
  }

  // Inherit skip silently when Grill Status is explicitly skipped for a mechanical chore / single-point bugfix.
  if (
    grillValue &&
    /^Skipped\s*\((?:trivial mechanical chore|single-point bugfix)/i.test(grillValue)
  ) {
    return {
      ok: true,
      present: false,
      status: "skipped",
      value: null,
      warning: null,
      error: null,
    };
  }

  return {
    ok: true,
    present: false,
    status: null,
    value: null,
    warning: MISSING_DESIGN_COUNCIL_WARNING,
    error: null,
  };
}

export function validateSpec(repoRoot, specPath) {
  const errors = [];
  const warnings = [];
  const metrics = {
    specBytes: 0,
    specLines: 0,
    decisionsBytes: null,
    decisionsLines: null,
    lessonsBytes: null,
    lessonsActiveLines: null,
    agentsBytes: null,
    agentsLines: null,
  };

  if (!specPath) {
    return {
      ok: false,
      specPath: null,
      goal: "",
      grillStatus: null,
      undoCost: null,
      designCouncil: { present: false, status: null, value: null },
      entries: [],
      allowedPaths: [],
      deletePaths: [],
      errors: ["No active SPEC.md found (pass --spec <path>)."],
      warnings,
      metrics,
    };
  }

  const absSpec = path.isAbsolute(specPath)
    ? specPath
    : path.resolve(repoRoot, specPath);
  const relSpec = path.relative(repoRoot, absSpec).replace(/\\/g, "/");
  const displayPath = relSpec && !relSpec.startsWith("..") ? relSpec : absSpec;

  if (!fs.existsSync(absSpec)) {
    return {
      ok: false,
      specPath: displayPath,
      goal: "",
      grillStatus: null,
      undoCost: null,
      designCouncil: { present: false, status: null, value: null },
      entries: [],
      allowedPaths: [],
      deletePaths: [],
      errors: [`SPEC file not found: ${displayPath}`],
      warnings,
      metrics,
    };
  }

  const specText = fs.readFileSync(absSpec, "utf8");
  metrics.specBytes = Buffer.byteLength(specText, "utf8");
  metrics.specLines = countLines(specText);

  if (metrics.specBytes > SPEC_HARD_BYTES) {
    errors.push(
      `SPEC.md exceeds 40 KB hard cap (${metrics.specBytes} bytes > ${SPEC_HARD_BYTES}). Split large sections into sibling files.`
    );
  } else if (metrics.specBytes > SPEC_WARN_BYTES) {
    warnings.push(
      `SPEC.md exceeds 25 KB recommended budget (${metrics.specBytes} bytes > ${SPEC_WARN_BYTES}).`
    );
  }

  const decisionsPath = path.join(repoRoot, "DECISIONS.md");
  if (fs.existsSync(decisionsPath)) {
    const decText = fs.readFileSync(decisionsPath, "utf8");
    metrics.decisionsBytes = Buffer.byteLength(decText, "utf8");
    metrics.decisionsLines = countLines(decText);
    if (metrics.decisionsBytes > DECISIONS_HARD_BYTES) {
      errors.push(
        `DECISIONS.md exceeds 20 KB hard cap (${metrics.decisionsBytes} bytes > ${DECISIONS_HARD_BYTES}). Archive older entries to docs/decisions-archive/YYYY-MM.md. Run: neonskill gate archive-decisions`
      );
    } else if (
      metrics.decisionsBytes > DECISIONS_WARN_BYTES ||
      metrics.decisionsLines > DECISIONS_WARN_LINES
    ) {
      warnings.push(
        `DECISIONS.md exceeds recommended window (${metrics.decisionsBytes} bytes, ${metrics.decisionsLines} lines; target <= 15 KB / 60 lines).`
      );
    }
  }

  const lessonsPath = path.join(repoRoot, "docs", "LESSONS.md");
  if (fs.existsSync(lessonsPath)) {
    const lesText = fs.readFileSync(lessonsPath, "utf8");
    metrics.lessonsBytes = Buffer.byteLength(lesText, "utf8");
    metrics.lessonsActiveLines = countActiveLessonBullets(lesText);
    if (metrics.lessonsBytes > LESSONS_HARD_BYTES) {
      errors.push(
        `docs/LESSONS.md exceeds 4 KB hard cap (${metrics.lessonsBytes} bytes > ${LESSONS_HARD_BYTES}).`
      );
    }
    if (metrics.lessonsActiveLines > LESSONS_HARD_LINES) {
      errors.push(
        `docs/LESSONS.md exceeds 25 active bullet lines hard cap (${metrics.lessonsActiveLines} > ${LESSONS_HARD_LINES}).`
      );
    }
    warnings.push(...findUnstructuredLessonLines(lesText));
    warnings.push(...findDuplicateLessonCues(lesText));
  }

  const agentsPath = path.join(repoRoot, "AGENTS.md");
  if (fs.existsSync(agentsPath)) {
    const agentsText = fs.readFileSync(agentsPath, "utf8");
    metrics.agentsBytes = Buffer.byteLength(agentsText, "utf8");
    metrics.agentsLines = countLines(agentsText);
    if (
      metrics.agentsLines > AGENTS_WARN_LINES ||
      metrics.agentsBytes > AGENTS_WARN_BYTES
    ) {
      warnings.push(
        `AGENTS.md exceeds concise target (${metrics.agentsBytes} bytes, ${metrics.agentsLines} lines; warn > ${AGENTS_WARN_LINES} lines / 8 KB). Trim toward <= 60 lines via One-In, One-Out.`
      );
    }
  }

  const headings = collectHeadings(specText);
  const hasHeading = (pattern) => headings.some((h) => pattern.test(h.text));

  if (!hasHeading(/^Goal\b/i)) {
    errors.push("Missing required heading: Goal");
  }
  if (!hasHeading(/^Files Touched\b/i)) {
    errors.push("Missing required heading: Files Touched");
  }
  if (!hasHeading(/^Test Plan\b/i)) {
    errors.push("Missing required heading: Test Plan");
  }

  const grill = validateGrillStatus(specText);
  if (!grill.ok) {
    errors.push(grill.error);
  }

  const undoCost = validateUndoCost(specText);
  if (undoCost.warning) {
    warnings.push(undoCost.warning);
  }

  const designCouncil = validateDesignCouncil(specText, grill.value);
  if (!designCouncil.ok && designCouncil.error) {
    errors.push(designCouncil.error);
  } else if (
    designCouncil.warning &&
    undoCost.level !== "one-click" &&
    undoCost.level !== "no-undo"
  ) {
    warnings.push(designCouncil.warning);
  }

  if (
    undoCost.level === "no-undo" &&
    (!designCouncil.present || designCouncil.status === "skipped")
  ) {
    warnings.push(NO_UNDO_DESIGN_COUNCIL_WARNING);
  }

  const filesTouched = parseFilesTouchedSection(specText);
  errors.push(...filesTouched.errors);
  warnings.push(...filesTouched.warnings);

  const goal = extractGoalSummary(specText);

  return {
    ok: errors.length === 0,
    specPath: displayPath,
    goal,
    grillStatus: grill.value,
    undoCost: undoCost.level,
    designCouncil: {
      present: designCouncil.present,
      status: designCouncil.status,
      value: designCouncil.value,
    },
    entries: filesTouched.entries,
    allowedPaths: filesTouched.allowedPaths,
    deletePaths: filesTouched.deletePaths,
    errors,
    warnings,
    metrics,
  };
}

function extractGoalSummary(specText) {
  const lines = specText.split(/\r?\n/);
  let inGoal = false;
  let goalLevel = 0;
  let inFence = false;
  const body = [];
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (h) {
      if (/^Goal\b/i.test(h[2].trim())) {
        inGoal = true;
        goalLevel = h[1].length;
        continue;
      }
      if (inGoal && h[1].length <= goalLevel) break;
    }
    if (inGoal && line.trim()) {
      body.push(line.trim());
    }
  }
  return body.join(" ").trim();
}
