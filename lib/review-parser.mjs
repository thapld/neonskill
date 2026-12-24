import fs from "node:fs";

function normalizeTriage(raw) {
  if (!raw) return null;
  const s = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (s === "fix now" || s === "open" || s === "must fix") return "fix_now";
  if (s === "follow up" || s === "followup" || s === "deferred") return "follow_up";
  if (s === "not a problem" || s === "wontfix" || s === "won't fix" || s === "invalid") {
    return "not_a_problem";
  }
  if (s === "fixed" || s === "resolved" || s === "closed") return "fixed";
  return null;
}

function extractInlineTriage(line) {
  const bracketMatches = [...line.matchAll(/\[([^\]]+)\]/g)];
  for (const m of bracketMatches) {
    const t = normalizeTriage(m[1]);
    if (t) return t;
  }
  const parenMatches = [...line.matchAll(/\(([^)]+)\)/g)];
  for (const m of parenMatches) {
    const t = normalizeTriage(m[1]);
    if (t) return t;
  }
  const kv = line.match(/(?:triage|status|disposition)\*{0,2}\s*:\s*`?([^`|,\n]+)`?/i);
  if (kv) {
    const t = normalizeTriage(kv[1]);
    if (t) return t;
  }
  return null;
}

function extractSeverity(text) {
  const m =
    text.match(/(?:^|\W)`?severity`?\*{0,2}\s*[:=]\s*`?([123])\b/i) ||
    text.match(/\bsev(?:erity)?\s*([123])\b/i) ||
    text.match(/\[S([123])\]/i);
  return m ? Number.parseInt(m[1], 10) : null;
}

function extractFileLine(text) {
  const m = text.match(/([A-Za-z0-9_./-]+\.[A-Za-z0-9]+:\d+)/);
  return m ? m[1] : null;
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
  if (finding.legacy && (finding.severity === 1 || finding.severity === 2)) {
    buckets.legacySev12Count += 1;
  }
  buckets.findings.push(normalized);
}

export function parseReviewFile(reviewPath) {
  const empty = {
    exists: false,
    openFixNow: [],
    followUps: [],
    closedNotAProblem: [],
    fixed: [],
    lessons: [],
    legacySev12Count: 0,
    findings: [],
  };

  if (!reviewPath || !fs.existsSync(reviewPath)) {
    return empty;
  }

  const text = fs.readFileSync(reviewPath, "utf8");
  const lines = text.split(/\r?\n/);

  const buckets = {
    exists: true,
    openFixNow: [],
    followUps: [],
    closedNotAProblem: [],
    fixed: [],
    lessons: [],
    legacySev12Count: 0,
    findings: [],
  };

  let inFence = false;
  let current = null;
  let legacySeq = 0;

  const flushCurrent = () => {
    if (!current) return;
    if (current.legacy && current.severity === null) {
      // Ignore plain numbered markdown items that aren't severity findings.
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
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const lessonMatch = line.match(
      /^\s*(?:[-*]\s*)?\*{0,2}LESSON\*{0,2}\s*:\s*(.+?)\s*$/i
    );
    if (lessonMatch) {
      buckets.lessons.push(lessonMatch[1].replace(/\*{1,2}$/, "").trim());
      continue;
    }

    // Markdown table row containing persistent F<n> ID.
    const tableRow = line.match(/^\|\s*\*{0,2}(F\d+)\*{0,2}\s*\|(.+)\|$/i);
    if (tableRow) {
      flushCurrent();
      const id = tableRow[1].toUpperCase();
      const cols = tableRow[2].split("|").map((c) => c.trim());
      let triage = null;
      for (let c = cols.length - 1; c >= 0; c--) {
        const parsed = normalizeTriage(cols[c].replace(/\*/g, ""));
        if (parsed) {
          triage = parsed;
          break;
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

    // New persistent ID heading or list item: ### F1 — Title [Fix now], - [F1] ..., 1. **F1** ...
    const idStart = line.match(
      /^(?:#{2,4}\s+|[-*]\s+|\d+\.\s+)\[?\*{0,2}(F\d+)\*{0,2}\]?\s*(?:[—–:\-]\s*)?(.*)$/i
    );
    if (idStart) {
      flushCurrent();
      const id = idStart[1].toUpperCase();
      const rest = idStart[2] || "";
      current = {
        id,
        legacy: false,
        severity: extractSeverity(rest),
        triage: extractInlineTriage(rest),
        fileLine: extractFileLine(rest),
        summary: rest.replace(/\[[^\]]+\]/g, "").replace(/\([^)]*(?:fix|follow|not a|fixed)[^)]*\)/gi, "").trim() || id,
        body: [rest],
      };
      continue;
    }

    // Legacy numbered finding heading: ### Finding 1 ... or ### 1. ...
    const legacyHeading = line.match(
      /^#{2,4}\s+(?:Finding\s+)?(\d+)[.:—–\s]+(.+)$/i
    );
    if (legacyHeading) {
      flushCurrent();
      legacySeq += 1;
      const rest = legacyHeading[2];
      current = {
        id: `legacy-${legacyHeading[1] || legacySeq}`,
        legacy: true,
        severity: extractSeverity(rest),
        triage: extractInlineTriage(rest),
        fileLine: extractFileLine(rest),
        summary: rest,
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
        current = {
          id: `legacy-${legacyBullet[1] || legacySeq}`,
          legacy: true,
          severity: extractSeverity(rest),
          triage: extractInlineTriage(rest),
          fileLine: extractFileLine(rest),
          summary: rest,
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
      if (!current.triage) {
        const tri = extractInlineTriage(line);
        if (tri) current.triage = tri;
      }
      if (!current.fileLine) {
        const fl = extractFileLine(line);
        if (fl) current.fileLine = fl;
      }
    }
  }

  flushCurrent();
  return buckets;
}
