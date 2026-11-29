#!/usr/bin/env python3
"""Antigravity PostToolUse hook: append failed tool calls to team/failures.jsonl."""

from __future__ import annotations

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

SECRET_RE = re.compile(
    r"(AIza[0-9A-Za-z_\-]{20,}|gh[pousr]_[0-9A-Za-z]{20,}|sk-[0-9A-Za-z]{16,}|Bearer\s+[0-9A-Za-z._\-]+)"
)


def resolve_workspace(payload: dict) -> Path:
    """Resolve the workspace root from hook stdin payload or CWD fallback."""
    cwd = payload.get("cwd")
    if isinstance(cwd, str) and cwd and Path(cwd).is_dir():
        return Path(cwd)
    for item in payload.get("workspacePaths") or []:
        if isinstance(item, str) and item and Path(item).is_dir():
            return Path(item)
    here = Path.cwd()
    if here.name in {".agents", ".agent", "_agents", "_agent"}:
        return here.parent
    return here


def sanitize(text: str, limit: int = 300) -> str:
    """Redact common secret patterns and bound length."""
    cleaned = SECRET_RE.sub("[REDACTED]", text)
    cleaned = " ".join(cleaned.splitlines())
    if len(cleaned) > limit:
        return cleaned[: limit - 3] + "..."
    return cleaned


def summarize_args(args: dict) -> dict:
    """Keep only lightweight identifying fields for trajectory debugging."""
    summary: dict[str, str] = {}
    for key in ("CommandLine", "Path", "Target"):
        val = args.get(key)
        if isinstance(val, str) and val:
            summary[key] = sanitize(val, 200)
    return summary


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return 0

    error = payload.get("error")
    if not error:
        print("{}")
        return 0

    workspace = resolve_workspace(payload)
    team_dir = workspace / "team"
    team_dir.mkdir(parents=True, exist_ok=True)
    failures_file = team_dir / "failures.jsonl"

    tool_call = payload.get("toolCall") or {}
    entry = {
        "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "conversationId": str(payload.get("conversationId") or ""),
        "stepIdx": payload.get("stepIdx"),
        "tool": str(tool_call.get("name") or "unknown"),
        "args": summarize_args(tool_call.get("args") or {}),
        "error": sanitize(str(error), 500),
    }

    try:
        with failures_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass

    print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
