#!/usr/bin/env python3
"""Antigravity Stop hook: block premature completion while fast tests are red.

Strictly per-repo opt-in via <repo>/team/harness.json:
  {"fastTestCmd": "<fast unit test cmd>", "stopHook": true}
or NEON_TEST_CMD env var. Dormant ({}) in all other repositories.
"""

from __future__ import annotations

import hashlib
import json
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

# Optional fallback when copying standalone hooks into a single repo:
# DEFAULT_TEST_CMD = "npm run test:unit"
DEFAULT_TEST_CMD = ""
MAX_ATTEMPTS = 3
TIMEOUT_SECONDS = 45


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


def load_harness_config(workspace: Path) -> dict:
    """Read <workspace>/team/harness.json safely, returning {} if missing/invalid."""
    harness_path = workspace / "team" / "harness.json"
    if not harness_path.is_file():
        return {}
    try:
        data = json.loads(harness_path.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def has_uncommitted_changes(workspace: Path) -> bool:
    """Skip test guard when the workspace has no modified or untracked code changes."""
    try:
        res = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=str(workspace),
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if res.returncode != 0:
            return False
        return bool(res.stdout.strip())
    except Exception:
        return False


def state_path_for(workspace: Path, conversation_id: str) -> Path:
    key = f"{workspace.resolve()}:{conversation_id or 'default'}"
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return Path(tempfile.gettempdir()) / f"neonskill-stop-{digest}.json"


def read_attempts(path: Path) -> int:
    if not path.is_file():
        return 0
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return int(data.get("attempts", 0))
    except Exception:
        return 0


def write_attempts(path: Path, attempts: int) -> None:
    try:
        if attempts <= 0:
            path.unlink(missing_ok=True)
        else:
            path.write_text(json.dumps({"attempts": attempts}), encoding="utf-8")
    except OSError:
        pass


def tail_lines(text: str, count: int = 20) -> str:
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return "\n".join(lines[-count:])


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return 0

    term_reason = str(payload.get("terminationReason") or "")
    if term_reason and term_reason != "NO_TOOL_CALL":
        print("{}")
        return 0

    workspace = resolve_workspace(payload)
    if workspace is None:
        print("{}")
        return 0

    env_cmd = os.environ.get("NEON_TEST_CMD", "").strip()
    harness = load_harness_config(workspace)
    harness_cmd = ""
    if harness.get("stopHook") is True:
        raw_cmd = harness.get("fastTestCmd")
        if isinstance(raw_cmd, str):
            harness_cmd = raw_cmd.strip()

    test_cmd_str = env_cmd or harness_cmd or DEFAULT_TEST_CMD.strip()
    if not test_cmd_str:
        print("{}")
        return 0

    if not has_uncommitted_changes(workspace):
        print("{}")
        return 0

    conv_id = str(payload.get("conversationId") or "default")
    counter_file = state_path_for(workspace, conv_id)
    attempts = read_attempts(counter_file)
    if attempts >= MAX_ATTEMPTS:
        write_attempts(counter_file, 0)
        print("{}")
        return 0

    try:
        cmd = shlex.split(test_cmd_str)
        res = subprocess.run(
            cmd,
            cwd=str(workspace),
            capture_output=True,
            text=True,
            timeout=TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired:
        attempts += 1
        write_attempts(counter_file, attempts)
        print(
            json.dumps(
                {
                    "decision": "continue",
                    "reason": (
                        f"Fast Stop-hook verification (`{test_cmd_str}`) timed out after "
                        f"{TIMEOUT_SECONDS}s (attempt {attempts}/{MAX_ATTEMPTS}). "
                        "Fix or disable the Stop hook if the suite is too slow."
                    ),
                }
            )
        )
        return 0
    except Exception as exc:
        print(json.dumps({"decision": "allow", "note": str(exc)}))
        return 0

    if res.returncode == 0:
        write_attempts(counter_file, 0)
        print("{}")
        return 0

    attempts += 1
    write_attempts(counter_file, attempts)
    combined = (res.stdout or "") + "\n" + (res.stderr or "")
    snippet = tail_lines(combined, 20) or f"exit status {res.returncode}"
    print(
        json.dumps(
            {
                "decision": "continue",
                "reason": (
                    f"Fast verification (`{test_cmd_str}`) failed (attempt {attempts}/{MAX_ATTEMPTS}). "
                    f"Fix the failing check or report blockers:\n{snippet}"
                ),
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
