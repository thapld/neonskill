import fs from "node:fs";

function normalizeTriage(raw) {
  if (!raw) return null;
  const s = String(raw)
    .replace(/[`*]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  if (s === "fix now" || s === "open" || s === "must fix") return "fix_now";
  if (s === "follow up" || s === "followup" || s === "deferred") return "follow_up";
  if (
    s === "not a problem" ||
    s === "wontfix" ||
    s === "won't fix" ||
    s === "invalid"
  ) {
    return "not_a_problem";
  }
  if (s === "fixed" || s === "resolved" || s === "closed") return "fixed";
  return null;
}

const BRACKET_TRIAGE_MAP = new Map([
  ["fix now", "fix_now"],
  ["must fix", "fix_now"],
  ["follow up", "follow_up"],
  ["followup", "follow_up"],
  ["fixed", "fixed"],
  ["not a problem", "not_a_problem"],
  ["won't fix", "not_a_problem"],
  ["wont fix", "not_a_problem"],
]);

function normalizeBracketTriage(raw) {
  if (!raw) return null;
  const s = String(raw)
    .replace(/[`*]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  return BRACKET_TRIAGE_MAP.get(s) || null;
}

const TRIAGE_SOURCE_PRIORITY = {
  bracket: 1,
  status: 2,
  triage: 3,
};

/**
 * Extract triage ONLY from explicit structured markers:
 *   - line/bullet-start metadata key-value: `triage: ...`, `**Triage:** ...`, `status: ...`, `disposition: ...`
 *   - exact known bracket tags: `[Fix now]`, `[Follow-up]`, `[Fixed]`, `[Not a problem]`, `[Won't fix]`
 * Precedence: line-start `triage:`/`disposition:` > line-start `status:` > bracket tag.
 * NEVER match `status:` or `triage:` mid-sentence inside prose lines.
 * NEVER infer triage from incidental prose words like `[closed]`, `[invalid]`, or `(closed)`.
 */
function extractStructuredTriageWithSource(line, { allowDirective = true } = {}) {
  // 1. Line/bullet-start key-value metadata only (never mid-sentence prose).
  if (allowDirective) {
    const kv = line.match(
      /^\s*(?:[-*•]\s+)?[*_`]{0,2}(triage|disposition|status)[*_`]{0,2}\s*:[*_`]{0,2}\s*`?([^`|;\n]+?)`?\s*$/i
    );
    if (kv) {
      const key = kv[1].toLowerCase();
      const val = kv[2].replace(/^[*_`]+|[*_`]+$/g, "").trim();
      const t = normalizeTriage(val);
      if (t) {
        return {
          triage: t,
          source: key === "status" ? "status" : "triage",
        };
      }
    }
  }

  // 2. Exact bracket tags matching an explicit known triage label (NOT [closed] / [invalid]).
  const bracketMatches = [...line.matchAll(/\[([^\]]+)\]/g)];
  for (const m of bracketMatches) {
    const t = normalizeBracketTriage(m[1]);
    if (t) return { triage: t, source: "bracket" };
  }

  return null;
}

function applyTriageUpdate(current, line) {
  const tri = extractStructuredTriageWithSource(line, { allowDirective: true });
  if (!tri) return;
  const currentPriority = current.triageSource
    ? (TRIAGE_SOURCE_PRIORITY[current.triageSource] || 0)
    : 0;
  const nextPriority = TRIAGE_SOURCE_PRIORITY[tri.source] || 0;
  if (!current.triage || nextPriority > currentPriority) {
    current.triage = tri.triage;
    current.triageSource = tri.source;
  }
}

function extractSeverity(text) {
  const m =
    text.match(/(?:^|[\s|;•*-])\*{0,2}`?severity`?\*{0,2}\s*[:=]\*{0,2}\s*`?([123])\b/i) ||
    text.match(/\bsev(?:erity)?\s*([123])\b/i) ||
    text.match(/\[S([123])\]/i);
  return m ? Number.parseInt(m[1], 10) : null;
}

function extractFileLine(text) {
  const m = text.match(/([A-Za-z0-9_./-]+\.[A-Za-z0-9]+:\d+)/);
  return m ? m[1] : null;
}

const PASS_VERDICT_TOK = "(?:PASS|PASSED|APPROVED|SHIP)";
const REJECT_VERDICT_TOK =
  "(?:REJECT|REJECTED|HOLD|FAIL|FAILED|BLOCK|BLOCKED|NEEDS[- ]WORK)";
const TEMPLATE_VERDICT_RE = new RegExp(
  `^(?:${PASS_VERDICT_TOK}\\s*[|/]\\s*${REJECT_VERDICT_TOK}|${REJECT_VERDICT_TOK}\\s*[|/]\\s*${PASS_VERDICT_TOK})(?:\\s*[|/]\\s*(?:${PASS_VERDICT_TOK}|${REJECT_VERDICT_TOK}))*$`,
  "i"
);
const REJECT_START_RE = new RegExp(
  `^${REJECT_VERDICT_TOK}(?:$|[\\s.,;:!/?|()\\-—–])`,
  "i"
);
const PASS_START_RE = new RegExp(
  `^${PASS_VERDICT_TOK}(?:$|[\\s.,;:!()\\-—–])`,
  "i"
);
const PASS_THEN_ALT_REJECT_RE = new RegExp(
  `^${PASS_VERDICT_TOK}\\s*[|/]\\s*${REJECT_VERDICT_TOK}(?:$|[\\s.,;:!/?|()\\-—–])`,
  "i"
);
const PASS_THEN_SLASH_OR_PIPE_RE = new RegExp(
  `^${PASS_VERDICT_TOK}\\s*[|/]`,
  "i"
);

function parseVerdictLine(line) {
  const m = line.match(
    /^\s*(?:#{1,4}\s+|[-*]\s+)?[*_`]*VERDICT[*_`]*\s*:(.*)$/i
  );
  if (!m) return null;

  // F3: Strip inline Markdown formatting (*, _, `) from the right-hand side before checking tokens.
  const rhs = m[1]
    .replace(/[*`]/g, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!rhs) {
    return { kind: "unrecognized", raw: "(empty)" };
  }

  // Ignore ONLY explicit choice/template placeholders where PASS and a rejecting token are separated by | or /.
  if (TEMPLATE_VERDICT_RE.test(rhs) || PASS_THEN_ALT_REJECT_RE.test(rhs)) {
    return { kind: "template", raw: rhs };
  }

  // Rejecting word at start of RHS wins regardless of trailing rationale or slash/dash suffixes.
  if (REJECT_START_RE.test(rhs)) {
    return { kind: "reject", verdict: "REJECT", raw: rhs };
  }

  // Passing word at start of RHS (not followed by | or /).
  if (PASS_START_RE.test(rhs) && !PASS_THEN_SLASH_OR_PIPE_RE.test(rhs)) {
    return { kind: "pass", verdict: "PASS", raw: rhs };
  }

  // Any other VERDICT: line fails closed.
  return { kind: "unrecognized", raw: rhs };
}

function hasExplicitCleanPassText(text) {
  return /\b(?:no|zero|0)\s+(?:open\s+)?(?:findings|issues|bugs|defects|blockers)\b/i.test(
    text
  );
}

function hasUnparsedFindingSignals(text) {
  return (
    /\b(?:critical\s+bug|critical\s+issue|blocker|must[- ]fix|fix\s+now|regression)\b/i.test(text) ||
    /\b(?:\d+)\s+(?:critical|major|high|sev(?:erity)?\s*[12])\s+(?:bugs?|issues?|findings?|defects?)\b/i.test(text) ||
    /\b(?:severity|sev)\s*[:=]?\s*[12]\b/i.test(text)
  );
}

function classifyFinding(finding, buckets) {
  const triage =
    finding.triage || (finding.severity === 3 ? "follow_up" : "fix_now");
  const normalized = { ...finding, triage };

  if (triage === "fix_now") {
    buckets.openFixNow.push(normalized);
  } else if (triage === "follow_up") {
    buckets.followUps.push(normalized);
  } else if (triage === "not_a_problem") {
    buckets.closedNotAProblem.push(normalized);
  } else if (triage === "fixed") {
    buckets.fixed.push(normalized);
  }

  // F19: only count UNRESOLVED legacy severity 1-2 findings against ship gate.
  if (
    finding.legacy &&
    (finding.severity === 1 || finding.severity === 2) &&
    triage === "fix_now"
  ) {
    buckets.legacySev12Count += 1;
  }
  buckets.findings.push(normalized);
}

function cleanSummary(rest, fallbackId) {
  const cleaned = rest
    .replace(/\[(?:fix\s+now|follow[- ]?up|followup|fixed|not\s+a\s+problem|won'?t\s+fix|must\s+fix)\]/gi, "")
    .replace(/^\*{1,2}|\*{1,2}$/g, "")
    .trim();
  return cleaned || fallbackId;
}

function stripFencesWithRecovery(lines, { maxIndent = null } = {}) {
  const visible = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceStartIdx = -1;
  let unclosedFence = false;

  const indentPrefix = maxIndent === null ? "\\s*" : ` {0,${maxIndent}}`;
  const openRe = new RegExp(`^${indentPrefix}(\`{3,}|~{3,})(.*)$`);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const open = line.match(openRe);
      if (open) {
        const marker = open[1];
        const info = open[2] || "";
        // CommonMark: backtick fence info string cannot contain backticks.
        if (marker[0] !== "`" || !info.includes("`")) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
          fenceStartIdx = i;
          continue;
        }
      }
      visible.push(line);
      continue;
    }

    const closeRe = new RegExp(`^${indentPrefix}${fenceChar}{${fenceLen},}\\s*$`);
    if (closeRe.test(line)) {
      inFence = false;
      fenceChar = "";
      fenceLen = 0;
      fenceStartIdx = -1;
    }
  }

  if (inFence && fenceStartIdx >= 0) {
    unclosedFence = true;
    // Recover content after the unclosed fence so findings aren't silently swallowed.
    for (let i = fenceStartIdx + 1; i < lines.length; i++) {
      const recoveryRe = new RegExp(`^${indentPrefix}${fenceChar}{${fenceLen},}`);
      if (!recoveryRe.test(lines[i])) {
        visible.push(lines[i]);
      }
    }
  }

  return { lines: visible, unclosedFence, unclosedFenceLine: fenceStartIdx + 1 };
}

export function parseReviewFile(reviewPath) {
  const empty = {
    exists: false,
    ok: false,
    verdict: null,
    unrecognizedVerdict: null,
    reviewedHead: null,
    hasPassVerdict: false,
    openFixNow: [],
    followUps: [],
    closedNotAProblem: [],
    fixed: [],
    lessons: [],
    legacySev12Count: 0,
    findings: [],
    unparsedFindingsWarning: null,
    parseError: "REVIEW.md not found",
  };

  if (!reviewPath || !fs.existsSync(reviewPath)) {
    return empty;
  }

  const text = fs.readFileSync(reviewPath, "utf8");
  const rawLines = text.split(/\r?\n/);
  const { lines, unclosedFence, unclosedFenceLine } = stripFencesWithRecovery(rawLines);

  const buckets = {
    exists: true,
    ok: true,
    verdict: null,
    unrecognizedVerdict: null,
    reviewedHead: null,
    hasPassVerdict: false,
    openFixNow: [],
    followUps: [],
    closedNotAProblem: [],
    fixed: [],
    lessons: [],
    legacySev12Count: 0,
    findings: [],
    unparsedFindingsWarning: null,
    parseError: null,
  };

  if (unclosedFence) {
    buckets.parseError = `Unclosed code fence starting at line ${unclosedFenceLine} in REVIEW.md`;
    buckets.unparsedFindingsWarning = buckets.parseError;
  }

  let current = null;
  let legacySeq = 0;
  let hasReject = false;
  let hasPass = false;
  const unrecognizedVerdicts = [];

  const flushCurrent = () => {
    if (!current) return;
    if (current.legacy && current.severity === null && !current.triage) {
      // Ignore plain numbered markdown items that aren't severity/triage findings.
      current = null;
      return;
    }
    if (!current.fileLine) {
      current.fileLine = extractFileLine(current.body.join("\n"));
    }
    current.summary = current.summary.trim();
    classifyFinding(current, buckets);
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const verdictInfo = parseVerdictLine(line);
    if (verdictInfo) {
      if (verdictInfo.kind === "reject") {
        hasReject = true;
      } else if (verdictInfo.kind === "pass") {
        hasPass = true;
      } else if (verdictInfo.kind === "unrecognized") {
        unrecognizedVerdicts.push(verdictInfo.raw);
      }
      continue;
    }

    const reviewedHeadMatch = line.match(
      /^\s*(?:[-*]\s+)?\*{0,2}Reviewed-HEAD\*{0,2}\s*:\*{0,2}\s*`?([0-9a-f]{7,40})`?\s*$/i
    );
    if (reviewedHeadMatch) {
      buckets.reviewedHead = reviewedHeadMatch[1].toLowerCase();
      continue;
    }

    const lessonMatch = line.match(
      /^\s*(?:[-*]\s*)?\*{0,2}LESSON\*{0,2}\s*:\s*(.+?)\s*$/i
    );
    if (lessonMatch) {
      buckets.lessons.push(lessonMatch[1].replace(/\*{1,2}$/, "").trim());
      continue;
    }

    // Markdown table row containing persistent F<n> ID.
    const tableRow = line.match(/^\s*\|\s*[`*]*\[?(F\d+)\]?[`*]*\s*\|(.+)\|\s*$/i);
    if (tableRow) {
      flushCurrent();
      const id = tableRow[1].toUpperCase();
      const cols = tableRow[2].split("|").map((c) => c.trim());
      let triage = null;
      let triagePriority = 0;
      for (const col of cols) {
        const tri = extractStructuredTriageWithSource(col, { allowDirective: true });
        if (tri) {
          const p = TRIAGE_SOURCE_PRIORITY[tri.source] || 0;
          if (!triage || p > triagePriority) {
            triage = tri.triage;
            triagePriority = p;
          }
        }
      }
      if (!triage) {
        for (let c = cols.length - 1; c >= 0; c--) {
          const parsed = normalizeTriage(cols[c]);
          if (parsed) {
            triage = parsed;
            break;
          }
        }
      }
      const joined = cols.join(" | ");
      classifyFinding(
        {
          id,
          legacy: false,
          severity: extractSeverity(joined),
          triage,
          fileLine: extractFileLine(joined),
          summary: cols[0] || id,
          body: [line],
        },
        buckets
      );
      continue;
    }

    // Top-level metadata continuation bullets MUST belong to the active finding (not start a new one).
    if (
      current &&
      /^\s+[-*]\s+/.test(line) &&
      !/^\s+[-*]\s+(?:\*{0,2}\[?\*{0,2}`?F\d+`?\*{0,2}\]?\*{0,2})(?:\s|$|[—–:\-])/.test(line)
    ) {
      current.body.push(line);
      if (current.severity === null) {
        const sev = extractSeverity(line);
        if (sev !== null) current.severity = sev;
      }
      applyTriageUpdate(current, line);
      if (!current.fileLine) {
        const fl = extractFileLine(line);
        if (fl) current.fileLine = fl;
      }
      continue;
    }

    // Persistent ID heading or bullet (supports optional indentation, ### Finding F1:, - **[F1]**, - `F1`, 1. **F1**).
    const idStart = line.match(
      /^\s*(?:#{2,4}\s+(?:Finding\s+)?|[-*]\s+|\d+\.\s+)\*{0,2}\[?\*{0,2}`?(F\d+)`?\*{0,2}\]?\*{0,2}\s*(?:[—–:\-]\s*)?(.*)$/i
    );
    if (idStart) {
      flushCurrent();
      const id = idStart[1].toUpperCase();
      const rest = idStart[2] || "";
      const triInfo = extractStructuredTriageWithSource(rest, { allowDirective: false });
      current = {
        id,
        legacy: false,
        severity: extractSeverity(rest),
        triage: triInfo ? triInfo.triage : null,
        triageSource: triInfo ? triInfo.source : null,
        fileLine: extractFileLine(rest),
        summary: cleanSummary(rest, id),
        body: [rest],
      };
      continue;
    }

    // Standalone paragraph starting with **F1** or **[F1]**
    const idParagraph = line.match(
      /^\s*\*{2}\[?(F\d+)\]?\*{2}\s*(?:[—–:\-]\s*)?(.*)$/i
    );
    if (idParagraph) {
      flushCurrent();
      const id = idParagraph[1].toUpperCase();
      const rest = idParagraph[2] || "";
      const triInfo = extractStructuredTriageWithSource(rest, { allowDirective: false });
      current = {
        id,
        legacy: false,
        severity: extractSeverity(rest),
        triage: triInfo ? triInfo.triage : null,
        triageSource: triInfo ? triInfo.source : null,
        fileLine: extractFileLine(rest),
        summary: cleanSummary(rest, id),
        body: [rest],
      };
      continue;
    }

    // Legacy numbered finding heading: ### Finding 1 ... or ### 1. SQL injection
    const legacyHeading = line.match(
      /^#{2,4}\s+(?:Finding\s+)?(\d+)[.:—–\s]+(.+)$/i
    );
    if (legacyHeading) {
      flushCurrent();
      legacySeq += 1;
      const rest = legacyHeading[2];
      const triInfo = extractStructuredTriageWithSource(rest, { allowDirective: false });
      current = {
        id: `legacy-${legacyHeading[1] || legacySeq}`,
        legacy: true,
        severity: extractSeverity(rest),
        triage: triInfo ? triInfo.triage : null,
        triageSource: triInfo ? triInfo.source : null,
        fileLine: extractFileLine(rest),
        summary: cleanSummary(rest, `legacy-${legacyHeading[1] || legacySeq}`),
        body: [rest],
      };
      continue;
    }

    // Any other heading terminates the active finding block.
    if (/^#{1,4}\s+/.test(line)) {
      flushCurrent();
      continue;
    }

    // Legacy numbered list item (avoid nested sub-bullets).
    const legacyBullet = line.match(/^(\d+)\.\s+(.+)$/);
    if (legacyBullet) {
      const rest = legacyBullet[2];
      const hasLegacyMarker =
        extractSeverity(rest) !== null ||
        /file:line/i.test(rest) ||
        extractFileLine(rest) !== null;
      if (hasLegacyMarker || !current || !current.legacy) {
        flushCurrent();
        legacySeq += 1;
        const triInfo = extractStructuredTriageWithSource(rest, { allowDirective: false });
        current = {
          id: `legacy-${legacyBullet[1] || legacySeq}`,
          legacy: true,
          severity: extractSeverity(rest),
          triage: triInfo ? triInfo.triage : null,
          triageSource: triInfo ? triInfo.source : null,
          fileLine: extractFileLine(rest),
          summary: cleanSummary(rest, `legacy-${legacyBullet[1] || legacySeq}`),
          body: [rest],
        };
        continue;
      }
    }

    if (current) {
      current.body.push(line);
      if (current.severity === null) {
        const sev = extractSeverity(line);
        if (sev !== null) current.severity = sev;
      }
      applyTriageUpdate(current, line);
      if (!current.fileLine) {
        const fl = extractFileLine(line);
        if (fl) current.fileLine = fl;
      }
    }
  }

  flushCurrent();

  // F3: Resolve final verdict — REJECT always beats PASS; unrecognized VERDICT fails closed.
  if (hasReject) {
    buckets.verdict = "REJECT";
    buckets.hasPassVerdict = false;
  } else if (hasPass) {
    buckets.verdict = "PASS";
    buckets.hasPassVerdict = true;
  }

  if (unrecognizedVerdicts.length > 0) {
    buckets.unrecognizedVerdict = unrecognizedVerdicts[0];
    buckets.parseError =
      buckets.parseError ||
      `Unrecognized VERDICT in REVIEW.md: ${unrecognizedVerdicts.join(", ")}`;
    buckets.ok = false;
  }

  const nonFenceText = lines.join("\n").trim();

  // Fail closed on explicit rejecting verdict.
  if (buckets.verdict && buckets.verdict !== "PASS") {
    buckets.parseError =
      buckets.parseError || `REVIEW.md verdict is ${buckets.verdict}`;
    buckets.ok = false;
    return buckets;
  }

  // Fail closed on unrecognized VERDICT line.
  if (unrecognizedVerdicts.length > 0) {
    buckets.ok = false;
    return buckets;
  }

  // Fail closed on unclosed fence.
  if (unclosedFence) {
    buckets.ok = false;
    return buckets;
  }

  // Fail closed on empty review or unparsed finding-like prose without PASS.
  if (buckets.findings.length === 0 && !buckets.hasPassVerdict) {
    if (!nonFenceText) {
      buckets.parseError = "REVIEW.md is empty and has no VERDICT: PASS";
      buckets.unparsedFindingsWarning = buckets.parseError;
      buckets.ok = false;
    } else if (hasUnparsedFindingSignals(nonFenceText)) {
      buckets.unparsedFindingsWarning =
        "REVIEW.md contains finding-like prose that failed to parse into structured findings.";
      buckets.parseError = buckets.unparsedFindingsWarning;
      buckets.ok = false;
    } else if (!hasExplicitCleanPassText(nonFenceText)) {
      buckets.unparsedFindingsWarning =
        "REVIEW.md has no structured findings and no explicit VERDICT: PASS.";
      buckets.parseError = buckets.unparsedFindingsWarning;
      buckets.ok = false;
    }
  }

  if (buckets.openFixNow.length > 0 || buckets.legacySev12Count > 0) {
    buckets.ok = false;
  }

  return buckets;
}

const COUNCIL_VERDICT_TOK = "(?:CONVERGED|CHALLENGE|DISAGREE)";
const COUNCIL_TEMPLATE_RE = new RegExp(
  `^${COUNCIL_VERDICT_TOK}(?:\\s*[|/]\\s*${COUNCIL_VERDICT_TOK})+$`,
  "i"
);
const COUNCIL_EXACT_RE = {
  DISAGREE: /^DISAGREE[.!]?$/i,
  CHALLENGE: /^CHALLENGE[.!]?$/i,
  CONVERGED: /^CONVERGED[.!]?$/i,
};

function isIndentedCodeLine(line) {
  // F23: Any 4+ leading spaces OR any leading whitespace containing a tab (e.g. " \tVERDICT:").
  return /^(?: {4,}| *\t)/.test(line);
}

function stripHtmlCommentsOutsideCode(text) {
  // F30: Protect inline backtick spans so literal `<!--` / `-->` never swallow verdicts or challenges.
  const spans = [];
  const protectedText = String(text || "").replace(/`[^`\n]*`/g, (m) => {
    const idx = spans.length;
    spans.push(m);
    return `\u0000CODE${idx}\u0000`;
  });
  const stripped = protectedText.replace(/<!--[\s\S]*?-->/g, (m) =>
    m.replace(/[^\n]/g, "")
  );
  return stripped.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => spans[Number(i)]);
}

function unwrapSoleOuterFence(rawText) {
  // F28: Unwrap ONLY when the ENTIRE input (ignoring surrounding blank lines) is wrapped
  // in a single top-level backtick markdown fence with NO nested fence inside and NO text outside.
  // NEVER return trimmed text when not unwrapping so leading indentation ("    " / " \t") is preserved.
  const original = String(rawText || "");
  const trimmed = original.trim();
  if (!trimmed) return original;
  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 2) return original;
  const openMatch = lines[0].match(/^(`{3,})[a-zA-Z0-9_-]*\s*$/);
  if (!openMatch) return original;
  const fenceLen = openMatch[1].length;
  const closeRe = new RegExp(`^\`{${fenceLen},}\\s*$`);
  // Closing fence must be the LAST line and must NOT appear earlier inside.
  if (!closeRe.test(lines[lines.length - 1])) return original;
  for (let i = 1; i < lines.length - 1; i++) {
    if (closeRe.test(lines[i])) return original;
    // Do NOT unwrap when nested code fences exist inside (preserves F2 nested-fence guard).
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(lines[i])) return original;
  }
  return lines.slice(1, -1).join("\n");
}

const DISPOSITION_PRIORITY = {
  accept: 1,
  counter: 1,
  open_trade_off: 2,
};

function parseCouncilVerdictLine(line) {
  if (isIndentedCodeLine(line)) return null;
  const m = line.match(/^\s*(?:#{1,4}\s+|[-*]\s+)?[*_`]*VERDICT[*_`]*\s*:(.*)$/i);
  if (!m) return null;
  const rhs = m[1]
    .replace(/[*`]/g, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!rhs) return { kind: "unrecognized", raw: "(empty)" };
  if (COUNCIL_TEMPLATE_RE.test(rhs)) return { kind: "template", raw: rhs };
  // F2: Accept ONLY bare VERDICT: CONVERGED | CHALLENGE | DISAGREE (optional trailing '.' or '!').
  if (COUNCIL_EXACT_RE.DISAGREE.test(rhs)) return { kind: "verdict", verdict: "DISAGREE", raw: rhs };
  if (COUNCIL_EXACT_RE.CHALLENGE.test(rhs)) return { kind: "verdict", verdict: "CHALLENGE", raw: rhs };
  if (COUNCIL_EXACT_RE.CONVERGED.test(rhs)) return { kind: "verdict", verdict: "CONVERGED", raw: rhs };
  return { kind: "unrecognized", raw: rhs };
}

function normalizeDisposition(raw) {
  const cleaned = String(raw || "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (/^accept\b/.test(cleaned)) return "accept";
  if (/^counter\b/.test(cleaned)) return "counter";
  if (/^open\s+trade[- ]?off\b/.test(cleaned)) return "open_trade_off";
  return null;
}

/**
 * F14: Deterministic parser for Round 2 Lead rebuttal dispositions.
 * Supports:
 *   - Canonical one-line: `C1 [a.mjs:1]: Accept — ...` / `C1: Accept, ...` / `C1: Accept. ...`
 *   - Multi-line field under a C<n> heading/bullet: `**Decision:** Open Trade-off`
 *   - Markdown table row: `| C2 | Open Trade-off | ... |`
 * When the same C<n> appears multiple times, Open Trade-off wins (fail-closed).
 */
export function parseCouncilRebuttal(rawText, expectedChallengeIds = []) {
  const text = String(rawText || "");
  if (!text.trim()) {
    return {
      ok: expectedChallengeIds.length === 0,
      dispositions: [],
      openTradeOffs: [],
      missingIds: expectedChallengeIds.map((id) => id.toUpperCase()),
      error: expectedChallengeIds.length > 0 ? "Council rebuttal is empty (fail-closed)." : null,
    };
  }
  const fenced = stripFencesWithRecovery(text.split(/\r?\n/), { maxIndent: 3 });
  const lines = stripHtmlCommentsOutsideCode(fenced.lines.join("\n")).split(/\r?\n/);
  const dispositions = [];
  const byId = new Map();
  let currentId = null;

  const record = (id, disposition, summary) => {
    const upper = id.toUpperCase();
    const prev = byId.get(upper);
    const entry = {
      id: upper,
      disposition,
      summary: String(summary || "").trim(),
    };
    dispositions.push(entry);
    // F14: Open Trade-off always beats Accept / Counter for the same ID (fail-closed).
    if (!prev || (DISPOSITION_PRIORITY[disposition] || 0) >= (DISPOSITION_PRIORITY[prev.disposition] || 0)) {
      byId.set(upper, entry);
    }
  };

  for (const line of lines) {
    if (isIndentedCodeLine(line)) continue;

    // 1. Markdown table row: | C2 | Open Trade-off | summary |
    const tableRow = line.match(/^\s*\|\s*[*_`]*\[?(C\d+)\]?[*_`]*\s*\|([^|]+)\|(.*)$/i);
    if (tableRow) {
      const disp = normalizeDisposition(tableRow[2]);
      if (disp) {
        const restCols = tableRow[3]
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean)
          .join(" | ");
        record(tableRow[1], disp, restCols || tableRow[2].trim());
        currentId = null;
        continue;
      }
    }

    // 2. Canonical one-line (supports optional [file:line] and :, —, –, -, ,, . separators)
    const oneLine = line.match(
      /^ {0,3}(?:[-*]\s+)?[*_`]*\[?`?(C\d+)`?\]?[*_`]*\s*(?:\[[^\]]+\]\s*)?[:—–\-.)]\s*[*_`]*\s*(Accept|Counter|Open\s+Trade[- ]?off)\b[*_`]*\s*(?:[:—–\-,.]\s*(.*))?$/i
    );
    if (oneLine) {
      const disp = normalizeDisposition(oneLine[2]);
      if (disp) {
        record(oneLine[1], disp, oneLine[3] || "");
        currentId = oneLine[1].toUpperCase();
        continue;
      }
    }

    // 3. Heading or bare C<n> block opener for multi-line **Decision:** field
    const opener = line.match(/^ {0,3}(?:#{1,4}\s+|[-*]\s+)?[*_`]*\[?`?(C\d+)`?\]?[*_`]*\s*(?:[:—–\-.)].*|\s+.*)?$/i);
    if (opener) {
      currentId = opener[1].toUpperCase();
      continue;
    }

    // 4. Multi-line field: **Decision:** Open Trade-off / Disposition: Accept
    if (currentId) {
      const field = line.match(
        /^\s*(?:[-*]\s+)?[*_`]*(?:decision|disposition)[*_`]*\s*:[*_`]*\s*(Accept|Counter|Open\s+Trade[- ]?off)\b[*_`]*\s*(?:[:—–\-,.]\s*(.*))?$/i
      );
      if (field) {
        const disp = normalizeDisposition(field[1]);
        if (disp) {
          record(currentId, disp, field[2] || "");
        }
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) {
        currentId = null;
      }
    }
  }

  const openTradeOffs = [...byId.values()]
    .filter((d) => d.disposition === "open_trade_off")
    .map((d) => ({ id: d.id, summary: d.summary || d.id }));

  const missingIds = expectedChallengeIds
    .map((id) => String(id).toUpperCase())
    .filter((id) => !byId.has(id));

  if (missingIds.length > 0) {
    return {
      ok: false,
      dispositions: [...byId.values()],
      openTradeOffs,
      missingIds,
      error: `Council rebuttal missing explicit disposition (Accept / Counter / Open Trade-off) for: ${missingIds.join(", ")} (fail-closed).`,
    };
  }

  return {
    ok: true,
    dispositions: [...byId.values()],
    openTradeOffs,
    missingIds: [],
    error: null,
  };
}

/**
 * Extract `Open Trade-off` entries from a Round 2 Lead rebuttal.
 */
export function parseOpenTradeOffs(rawText) {
  return parseCouncilRebuttal(rawText, []).openTradeOffs;
}

function isChallengeMarkedResolved(text) {
  const s = String(text || "");
  // F23 & F27: Negated/unresolved phrasing overrides [resolved] (bare fail/fails allowed; 'still fails' stays blocked).
  if (/\b(?:unresolved|not\s+(?:fully\s+)?resolved|still\s+(?:open|leaks?|fails?|broken|unsafe))\b/i.test(s)) {
    return false;
  }
  return /(?:\[\s*resolved\s*\]|\(\s*resolved\s*\)|\bstatus\s*:\s*resolved\b)/i.test(s);
}

/**
 * F18 & F3: Broad matcher covering all realistic LLM challenge formats:
 *   - C1: ..., C1 - ..., C1 — ..., C1 [...] ..., C1. ..., C1) ...
 *   - **C1. Title**, **C1:** ..., **C1** ..., bare **C1**
 *   - ### C1 SQL injection, ## C1: ...
 *   - | C1 | lib/auth.mjs:42 | SQL injection |
 *   - Optional bullet (- , * ) and up to 3 leading spaces.
 */
function matchCouncilChallengeLine(line) {
  // Markdown table row: | C1 | ... |
  const tableMatch = line.match(/^ {0,3}\|\s*[*_`]*\[?`?(C\d+)`?\]?[*_`]*\s*\|(.+)\|\s*$/i);
  if (tableMatch) {
    return {
      id: tableMatch[1].toUpperCase(),
      rest: tableMatch[2]
        .split("|")
        .map((c) => c.trim())
        .filter(Boolean)
        .join(" | "),
    };
  }

  // Heading, bullet, bold, or plain line starting with C<n> (up to 3 spaces indent)
  const stdMatch = line.match(
    /^ {0,3}(?:#{1,4}\s+|[-*]\s+|\d+\.\s+)?[*_`]*\[?`?(C\d+)`?\]?(?:[*_`]*\s*[:—–\-.)]|[*_`]+\s*|\s+(?=\S))(.*)$/i
  );
  if (!stdMatch) return null;

  // Ensure heading-less bare `C1` without punctuation/bold only matches standalone or C1 [...] / C1 title
  const id = stdMatch[1].toUpperCase();
  const restRaw = (stdMatch[2] || "").replace(/^[*_`]+|[*_`]+$/g, "").trim();
  const isStrictFormat =
    /^ {0,3}(?:#{1,4}\s+|[-*]\s+|\d+\.\s+)/.test(line) ||
    /^ {0,3}[*_`]+\s*\[?`?C\d+`?\]?/i.test(line) ||
    /^ {0,3}\[?`?C\d+`?\]?[*_`]*\s*[:—–\-.)(\[]/i.test(line) ||
    /^ {0,3}\[?`?C\d+`?\]?[*_`]*\s*$/i.test(line);
  if (!isStrictFormat) return null;

  return { id, rest: restRaw };
}

/**
 * Fail-closed deterministic parser for T4 Design Council Challenger / T5 Security output.
 * Parses bare line-start VERDICT: CONVERGED | CHALLENGE | DISAGREE (ignoring code fences,
 * tilde fences, nested fences, indented code blocks, HTML comments, and template lines)
 * and numbered challenges C1..Cn.
 */
export function parseCouncilCritique(rawText, opts = {}) {
  const raw = unwrapSoleOuterFence(String(rawText || ""));
  const round = Number.isInteger(opts?.round) ? opts.round : 1;
  if (!raw.trim()) {
    return {
      ok: false,
      verdict: null,
      challenges: [],
      error: "Council critique is empty (fail-closed).",
    };
  }

  const { lines: fencedLines, unclosedFence, unclosedFenceLine } = stripFencesWithRecovery(
    raw.split(/\r?\n/),
    { maxIndent: 3 }
  );
  if (unclosedFence) {
    return {
      ok: false,
      verdict: null,
      challenges: [],
      error: `Unclosed code fence starting at line ${unclosedFenceLine} in council critique (fail-closed).`,
    };
  }
  // F30: Strip HTML comments AFTER stripping fenced code blocks and protecting inline backtick spans.
  const lines = stripHtmlCommentsOutsideCode(fencedLines.join("\n")).split(/\r?\n/);

  let hasDisagree = false;
  let hasChallenge = false;
  let hasConverged = false;
  const unrecognized = [];
  const challenges = [];
  let current = null;

  const flush = () => {
    if (!current) return;
    const joined = current.body.join("\n");
    if (!current.fileLine) {
      current.fileLine = extractFileLine(joined);
    }
    current.openTradeOff = /open\s+trade[- ]?off/i.test(joined);
    current.resolved = isChallengeMarkedResolved(joined);
    current.summary = current.summary.trim() || current.id;
    challenges.push({
      id: current.id,
      fileLine: current.fileLine,
      summary: current.summary,
      body: joined.trim(),
      openTradeOff: current.openTradeOff,
      resolved: current.resolved,
    });
    current = null;
  };

  for (const line of lines) {
    if (isIndentedCodeLine(line)) {
      if (current) current.body.push(line);
      continue;
    }

    const v = parseCouncilVerdictLine(line);
    if (v) {
      if (v.kind === "verdict") {
        if (v.verdict === "DISAGREE") hasDisagree = true;
        else if (v.verdict === "CHALLENGE") hasChallenge = true;
        else if (v.verdict === "CONVERGED") hasConverged = true;
      } else if (v.kind === "unrecognized") {
        unrecognized.push(v.raw);
      }
      continue;
    }

    const cMatch = matchCouncilChallengeLine(line);
    if (cMatch) {
      flush();
      current = {
        id: cMatch.id,
        fileLine: extractFileLine(cMatch.rest),
        summary: cMatch.rest.replace(/^\*{1,2}|\*{1,2}$/g, "").trim(),
        body: [cMatch.rest],
      };
      continue;
    }

    if (/^#{1,4}\s+/.test(line)) {
      flush();
      continue;
    }

    if (current) {
      current.body.push(line);
    }
  }
  flush();

  if (unrecognized.length > 0) {
    return {
      ok: false,
      verdict: null,
      challenges,
      error: `Unrecognized council VERDICT: ${unrecognized.join(", ")} (fail-closed).`,
    };
  }

  let verdict = null;
  if (hasDisagree) verdict = "DISAGREE";
  else if (hasChallenge) verdict = "CHALLENGE";
  else if (hasConverged) verdict = "CONVERGED";

  if (!verdict) {
    return {
      ok: false,
      verdict: null,
      challenges,
      error:
        "Council critique missing valid VERDICT: CONVERGED | CHALLENGE | DISAGREE (fail-closed).",
    };
  }

  if ((verdict === "CHALLENGE" || verdict === "DISAGREE") && challenges.length === 0) {
    return {
      ok: false,
      verdict,
      challenges: [],
      error: `Council verdict is ${verdict} with 0 parseable C1..Cn challenges (fail-closed).`,
    };
  }

  // F3: Reject contradictory CONVERGED verdicts alongside open/present challenges.
  if (verdict === "CONVERGED" && challenges.length > 0) {
    if (round < 2 || opts?.forbidAnyChallenge) {
      return {
        ok: false,
        verdict,
        challenges,
        error: `Contradictory council verdict: CONVERGED with ${challenges.length} challenge(s) (${challenges.map((c) => c.id).join(", ")}) (fail-closed).`,
      };
    }
    const unresolved = challenges.filter((c) => !c.resolved);
    if (unresolved.length > 0) {
      return {
        ok: false,
        verdict,
        challenges,
        error: `Contradictory council verdict: CONVERGED with unresolved challenge(s) (${unresolved.map((c) => c.id).join(", ")}) (fail-closed).`,
      };
    }
  }

  return {
    ok: true,
    verdict,
    challenges,
    error: null,
  };
}

export function parseCouncilCritiqueFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return {
      ok: false,
      verdict: null,
      challenges: [],
      error: `Council critique file not found: ${filePath} (fail-closed).`,
    };
  }
  return parseCouncilCritique(fs.readFileSync(filePath, "utf8"));
}
