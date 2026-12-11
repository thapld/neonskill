#!/usr/bin/env python3
"""Antigravity Stop hook: block premature completion while fast tests are red.

Strictly per-repo opt-in + trust-on-first-use via <repo>/team/harness.json:
  {"neonEval": true, "fastTestCmd": "<fast unit test cmd>", "stopHook": true}
Trusted SHA-256 hashes live in ~/.config/neonskill/trusted.json (or NEON_EVAL_TRUST_FILE).
Dormant ({}) in all untrusted or non-opted-in repositories.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import shlex
import signal
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

# Optional fallback when copying standalone hooks into a single repo:
# DEFAULT_TEST_CMD = "npm run test:unit"
DEFAULT_TEST_CMD = ""
MAX_ATTEMPTS = 3
try:
    _env_timeout = float(os.environ.get("NEON_STOP_TIMEOUT_S", "45"))
    TIMEOUT_SECONDS: float = _env_timeout if _env_timeout > 0 else 45.0
except ValueError:
    TIMEOUT_SECONDS = 45.0


def get_trust_file() -> Path:
    override = os.environ.get("NEON_EVAL_TRUST_FILE", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".config" / "neonskill" / "trusted.json"


def get_cache_dir() -> Path:
    override = os.environ.get("NEON_EVAL_CACHE_DIR", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".cache" / "neonskill" / "stop-guard"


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


def read_harness_bytes_and_config(workspace: Path) -> tuple[bytes | None, str | None, dict]:
    """Read <workspace>/team/harness.json bytes once, compute SHA-256, and parse JSON."""
    harness_path = workspace / "team" / "harness.json"
    if harness_path.is_symlink() or not harness_path.is_file():
        return None, None, {}
    try:
        raw_bytes = harness_path.read_bytes()
        digest = hashlib.sha256(raw_bytes).hexdigest().lower()
        data = json.loads(raw_bytes.decode("utf-8", errors="replace"))
        return raw_bytes, digest, data if isinstance(data, dict) else {}
    except Exception:
        return None, None, {}


def load_harness_config(workspace: Path) -> dict:
    """Read <workspace>/team/harness.json safely, returning {} if missing/invalid."""
    _, _, data = read_harness_bytes_and_config(workspace)
    return data


def compute_harness_sha256(workspace: Path) -> str | None:
    _, digest, _ = read_harness_bytes_and_config(workspace)
    return digest


def trust_repo_harness(repo_dir: Path) -> tuple[bool, str]:
    """Compute SHA-256 of <repo_dir>/team/harness.json and record in user trust store."""
    resolved_repo = repo_dir.resolve()
    harness_path = resolved_repo / "team" / "harness.json"
    if harness_path.is_symlink() or not harness_path.is_file():
        return False, f"Error: missing or symlinked harness file: {harness_path}"
    try:
        raw_bytes = harness_path.read_bytes()
    except OSError as exc:
        return False, f"Error: unable to read {harness_path}: {exc}"
    try:
        parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
    except Exception as exc:
        return False, f"Error: invalid JSON in {harness_path}: {exc}"
    if not isinstance(parsed, dict):
        return False, f"Error: {harness_path} must contain a JSON object"

    digest = hashlib.sha256(raw_bytes).hexdigest().lower()
    raw_cmd = parsed.get("fastTestCmd")
    fast_cmd = raw_cmd.strip() if isinstance(raw_cmd, str) else ""

    trust_file = get_trust_file()
    if trust_file.is_symlink():
        return False, f"Error: refusing to write symlinked trust file: {trust_file}"

    data: dict = {}
    if trust_file.is_file():
        try:
            loaded = json.loads(trust_file.read_text(encoding="utf-8", errors="replace"))
            if isinstance(loaded, dict):
                data = loaded
        except Exception:
            data = {}

    data[str(resolved_repo)] = {
        "sha256": digest,
        "harness": str(harness_path),
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }

    trust_file.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(trust_file.parent, 0o700)
    fd = os.open(str(trust_file), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(data, indent=2) + "\n")
    os.chmod(trust_file, 0o600)
    return True, f"Trusted {harness_path} (sha256={digest}, fastTestCmd={json.dumps(fast_cmd)}) -> {trust_file}"


def is_harness_trusted(workspace: Path, actual_digest: str | None = None) -> tuple[bool, str]:
    """Verify <workspace>/team/harness.json SHA-256 against the user trust store."""
    resolved_repo = workspace.resolve()
    actual = actual_digest or compute_harness_sha256(resolved_repo)
    if not actual:
        return False, "missing or unreadable team/harness.json"

    trust_file = get_trust_file()
    if trust_file.is_symlink() or not trust_file.is_file():
        return False, f"no trust store at {trust_file}"

    try:
        data = json.loads(trust_file.read_text(encoding="utf-8", errors="replace"))
    except Exception as exc:
        return False, f"unreadable trust store: {exc}"

    if not isinstance(data, dict):
        return False, "invalid trust store format"

    entry = data.get(str(resolved_repo))
    if not isinstance(entry, dict) and isinstance(data.get("repos"), dict):
        entry = data["repos"].get(str(resolved_repo))
    if not isinstance(entry, dict):
        return False, f"repository not trusted: {resolved_repo}"

    expected = entry.get("sha256")
    if not isinstance(expected, str):
        return False, "missing sha256 in trust entry"
    expected_norm = expected.strip().lower()
    if len(expected_norm) != 64 or any(c not in "0123456789abcdef" for c in expected_norm):
        return False, "invalid sha256 in trust entry"

    if not hmac.compare_digest(actual, expected_norm):
        return False, "team/harness.json SHA-256 mismatch (re-run --trust-harness after review)"

    return True, actual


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
    return get_cache_dir() / f"neonskill-stop-{digest}.json"


def read_state(path: Path) -> tuple[int, bool]:
    if path.is_symlink() or not path.is_file():
        return 0, False
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return 0, False
        return int(data.get("attempts", 0)), bool(data.get("exhausted", False))
    except Exception:
        return 0, False


def write_state(path: Path, attempts: int, exhausted: bool) -> None:
    try:
        if attempts <= 0 and not exhausted:
            if not path.is_symlink():
                path.unlink(missing_ok=True)
            return
        cache_dir = path.parent
        if cache_dir.is_symlink():
            return
        cache_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(cache_dir, 0o700)
        if path.is_symlink():
            return
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(json.dumps({"attempts": attempts, "exhausted": exhausted}) + "\n")
        os.chmod(path, 0o600)
    except OSError:
        pass


def tail_lines(text: str, count: int = 20) -> str:
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return "\n".join(lines[-count:])


def terminate_process_group(proc: subprocess.Popen[str]) -> None:
    """Terminate an entire process group cleanly after timeout."""
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except OSError:
        pass
    try:
        proc.wait(timeout=2)
        return
    except subprocess.TimeoutExpired:
        pass
    except Exception:
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        pass
    try:
        proc.wait(timeout=2)
    except Exception:
        pass


def handle_cli_args(argv: list[str]) -> int | None:
    if not argv:
        return None
    if argv[0] == "--trust":
        if len(argv) < 2 or not argv[1].strip():
            print("Usage: no_done_while_red.py --trust <repo_dir>", file=sys.stderr)
            return 1
        ok, msg = trust_repo_harness(Path(argv[1]))
        stream = sys.stdout if ok else sys.stderr
        print(msg, file=stream)
        return 0 if ok else 1
    if argv[0].startswith("--trust="):
        repo_arg = argv[0].split("=", 1)[1].strip()
        if not repo_arg:
            print("Usage: no_done_while_red.py --trust=<repo_dir>", file=sys.stderr)
            return 1
        ok, msg = trust_repo_harness(Path(repo_arg))
        stream = sys.stdout if ok else sys.stderr
        print(msg, file=stream)
        return 0 if ok else 1
    return None


def main() -> int:
    cli_rc = handle_cli_args(sys.argv[1:])
    if cli_rc is not None:
        return cli_rc

    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print("{}")
        return 0

    if not isinstance(payload, dict):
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

    _, harness_digest, harness = read_harness_bytes_and_config(workspace)
    if harness.get("neonEval") is not True or harness.get("stopHook") is not True:
        print("{}")
        return 0

    trusted, trust_reason = is_harness_trusted(workspace, actual_digest=harness_digest)
    if not trusted:
        print(
            f"[neon-eval] Stop guard skipped untrusted harness in {workspace}: {trust_reason}",
            file=sys.stderr,
        )
        print("{}")
        return 0

    env_cmd = os.environ.get("NEON_TEST_CMD", "").strip()
    raw_cmd = harness.get("fastTestCmd")
    harness_cmd = raw_cmd.strip() if isinstance(raw_cmd, str) else ""

    test_cmd_str = env_cmd or harness_cmd or DEFAULT_TEST_CMD.strip()
    if not test_cmd_str:
        print("{}")
        return 0

    if not has_uncommitted_changes(workspace):
        print("{}")
        return 0

    conv_id = str(payload.get("conversationId") or "default")
    counter_file = state_path_for(workspace, conv_id)
    attempts, exhausted = read_state(counter_file)
    if exhausted or attempts >= MAX_ATTEMPTS:
        write_state(counter_file, max(attempts, MAX_ATTEMPTS), True)
        print("{}")
        return 0

    proc: subprocess.Popen[str] | None = None
    try:
        cmd = shlex.split(test_cmd_str)
        if not cmd:
            print("{}")
            return 0
        proc = subprocess.Popen(
            cmd,
            cwd=str(workspace),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        stdout, stderr = proc.communicate(timeout=TIMEOUT_SECONDS)
        returncode = proc.returncode
    except subprocess.TimeoutExpired:
        if proc is not None:
            terminate_process_group(proc)
        attempts += 1
        write_state(counter_file, attempts, attempts >= MAX_ATTEMPTS)
        print(
            json.dumps(
                {
                    "decision": "continue",
                    "reason": (
                        f"Fast Stop-hook verification (`{test_cmd_str}`) timed out after "
                        f"{TIMEOUT_SECONDS:g}s (attempt {attempts}/{MAX_ATTEMPTS}). "
                        "Fix or disable the Stop hook if the suite is too slow."
                    ),
                }
            )
        )
        return 0
    except Exception as exc:
        print(f"[neon-eval] Stop guard execution error: {exc}", file=sys.stderr)
        print("{}")
        return 0

    if returncode == 0:
        write_state(counter_file, 0, False)
        print("{}")
        return 0

    attempts += 1
    write_state(counter_file, attempts, attempts >= MAX_ATTEMPTS)
    combined = (stdout or "") + "\n" + (stderr or "")
    snippet = tail_lines(combined, 20) or f"exit status {returncode}"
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
