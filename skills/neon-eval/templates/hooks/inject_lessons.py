#!/usr/bin/env python3
"""Antigravity SessionStart hook: inject concise active lessons from team/lessons.md."""

from __future__ import annotations

import json
import sys
from pathlib import Path

MAX_LESSON_LINES = 25
MAX_CHARS = 2400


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


def extract_lessons(lessons_path: Path) -> str:
    """Return active bullet lines from team/lessons.md, bounded for prompt cache."""
    if not lessons_path.is_file():
        return ""
    lines: list[str] = []
    for raw in lessons_path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = raw.strip()
        if not stripped or stripped.startswith("#") or stripped.startswith("<!--"):
            continue
        if stripped.startswith(("- ", "* ")):
            lines.append(stripped)
        if len(lines) >= MAX_LESSON_LINES:
            break
    if not lines:
        return ""
    text = "\n".join(lines)
    if len(text) > MAX_CHARS:
        text = text[: MAX_CHARS - 3].rstrip() + "..."
    return text


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return 0

    workspace = resolve_workspace(payload)
    lessons_text = extract_lessons(workspace / "team" / "lessons.md")
    if not lessons_text:
        print("{}")
        return 0

    out = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": (
                        "Active project lessons from team/lessons.md "
                        "(apply scoped lessons; verify against current files):\n"
                        + lessons_text
                    )
                }
            }
        ]
    }
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
