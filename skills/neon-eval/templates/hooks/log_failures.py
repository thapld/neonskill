#!/usr/bin/env python3
"""Antigravity PostToolUse hook: append failed tool calls to team/failures.jsonl."""

from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

MAX_LOG_BYTES = 2 * 1024 * 1024
TRIM_KEEP_BYTES = 1 * 1024 * 1024

_SECRET_KEY_RE = (
    r"(?:(?:[a-z0-9_-]*[-_])?(?:password|passwd|pwd|secret|token|api[-_]?key|apikey|private[-_]?key)"
    r"|aws[-_]?secret[-_]?access[-_]?key)"
)

SECRET_RE = re.compile(
    r"("
    r"AIza[0-9A-Za-z_\-]{20,}"
    r"|gh[pousr]_[0-9A-Za-z]{20,}"
    r"|github_pat_[0-9A-Za-z_]{20,}"
    r"|sk-[0-9A-Za-z_\-]{16,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|ASIA[0-9A-Z]{16}"
    r"|xox[baprs]-[0-9A-Za-z\-]{10,}"
    r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"
    r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*"
    r"|(?i:Authorization:\s*(?:Bearer|Basic|Token)\s+\S+)"
    r"|Bearer\s+[0-9A-Za-z._\-+/=]+"
    r"|[a-zA-Z][a-zA-Z0-9+.-]*://[^/\s:@]+:[^\s/]+@"
    rf"|(?i:\"{_SECRET_KEY_RE}\"\s*:\s*\"(?:\\.|[^\"\\])*\")"
    rf"|(?i:'{_SECRET_KEY_RE}'\s*:\s*'(?:\\.|[^'\\])*')"
    rf"|(?i:--{_SECRET_KEY_RE}(?:=|\s+)(?:\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|\S+))"
    rf"|(?i:{_SECRET_KEY_RE}\s*[:=]\s*(?:\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|[^\s'\",;]+))"
    r")"
)


def resolve_workspace(payload: dict) -> Path | None:
    """Resolve the workspace root from hook stdin payload or safe CWD fallback."""
    candidates: list[Path] = []
    for item in payload.get("workspacePaths") or []:
        if isinstance(item, str) and item:
            p = Path(item)
            if p.is_dir() and p not in candidates:
                candidates.append(p)
    cwd = payload.get("cwd")
    cwd_path = Path(cwd) if isinstance(cwd, str) and cwd and Path(cwd).is_dir() else None

    ordered: list[Path] = []
    if cwd_path is not None:
        ordered.append(cwd_path)
    for p in candidates:
        if p not in ordered:
            ordered.append(p)

    for cand in ordered:
        if (cand / "team" / "harness.json").is_file():
            return cand
    for cand in ordered:
        if (cand / "team").is_dir():
            return cand
    if candidates:
        return candidates[0]
    if cwd_path is not None:
        return cwd_path

    if os.environ.get("PLUGIN_ROOT"):
        return None
    here = Path.cwd()
    if here.name in {".agents", ".agent", "_agents", "_agent"}:
        return here.parent
    if (here / "plugin.json").is_file() or (here.parent / "plugin.json").is_file():
        return None
    return here


def is_neon_eval_enabled(workspace: Path) -> bool:
    """Require explicit opt-in marker team/harness.json with {\"neonEval\": true}."""
    harness_path = workspace / "team" / "harness.json"
    if harness_path.is_symlink() or not harness_path.is_file():
        return False
    try:
        data = json.loads(harness_path.read_text(encoding="utf-8", errors="replace"))
    except Exception:
        return False
    return isinstance(data, dict) and data.get("neonEval") is True


def sanitize(text: str, limit: int = 300) -> str:
    """Redact common secret patterns and bound length."""
    cleaned = SECRET_RE.sub("[REDACTED]", text)
    cleaned = " ".join(cleaned.splitlines())
    if len(cleaned) > limit:
        return cleaned[: limit - 3] + "..."
    return cleaned


def summarize_args(args: object) -> dict:
    """Keep only lightweight identifying fields for trajectory debugging."""
    if not isinstance(args, dict):
        return {}
    summary: dict[str, str] = {}
    for key in ("CommandLine", "Path", "Target"):
        val = args.get(key)
        if isinstance(val, str) and val:
            summary[key] = sanitize(val, 200)
    return summary


def rotate_if_oversized(failures_file: Path, max_bytes: int = MAX_LOG_BYTES) -> None:
    """Keep failures.jsonl bounded by trimming oldest lines when exceeding max_bytes."""
    if failures_file.is_symlink() or not failures_file.is_file():
        return
    try:
        size = failures_file.stat().st_size
    except OSError:
        return
    if size <= max_bytes:
        return
    try:
        raw = failures_file.read_bytes()
        keep_target = min(TRIM_KEEP_BYTES, max_bytes // 2)
        if len(raw) > keep_target:
            tail = raw[-keep_target:]
            nl_idx = tail.find(b"\n")
            trimmed = tail[nl_idx + 1 :] if nl_idx != -1 else tail
        else:
            trimmed = raw
        failures_file.write_bytes(trimmed)
    except OSError:
        pass


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return 0

    if not isinstance(payload, dict):
        print("{}")
        return 0

    error = payload.get("error")
    if not error:
        print("{}")
        return 0

    workspace = resolve_workspace(payload)
    if workspace is None or not is_neon_eval_enabled(workspace):
        print("{}")
        return 0

    team_dir = workspace / "team"
    if not team_dir.is_dir():
        print("{}")
        return 0

    failures_file = team_dir / "failures.jsonl"
    if failures_file.is_symlink():
        print("{}")
        return 0

    tool_call_raw = payload.get("toolCall")
    tool_call = tool_call_raw if isinstance(tool_call_raw, dict) else {}
    entry = {
        "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "conversationId": str(payload.get("conversationId") or ""),
        "stepIdx": payload.get("stepIdx"),
        "tool": str(tool_call.get("name") or "unknown"),
        "args": summarize_args(tool_call.get("args")),
        "error": sanitize(str(error), 500),
    }

    try:
        rotate_if_oversized(failures_file)
        with failures_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass

    print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
