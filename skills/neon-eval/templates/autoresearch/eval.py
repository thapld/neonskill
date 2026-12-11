#!/usr/bin/env python3
"""Deterministic scalar evaluator template for neon-eval Autoresearch mode.

Zero external dependencies (Python 3 stdlib only). Runs cleanly under isolated
mode (`python3 -I eval.py`) invoked by `ratchet.py` so PYTHONPATH/sitecustomize
cannot monkey-patch evaluation.

Lock read-only alongside ratchet.py before Round 1:
  chmod 444 eval.py ratchet.py
  python3 ratchet.py --init-lock --baseline --runs 5

Strict 3-line machine-readable stdout contract (ALL verbose logs go to run.log):
  METRIC: <float>
  GUARD: PASS | FAIL
  FAIL_TRACE: <single-line compact trace, max 240 chars>

Integrity rules:
  1. Assertion-count integrity: update EXPECTED_CHECKS explicitly whenever you add
     or remove cases so skipped/deleted cases cannot silently pass the guard.
  2. External holdout: keep 5-10 unseen validation cases in `../heldout/`
     OUTSIDE the repo tree; never read `../heldout/` during the loop — run it
     only on the final winner and baseline via `--cases ../heldout`.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

DEFAULT_TIMEOUT_S = 45.0
DEFAULT_LOG_PATH = "run.log"
DEFAULT_TARGET_PATH = os.environ.get("AUTORESEARCH_TARGET", "target.py")
MAX_TRACE_LEN = 240

# Pop per-run nonce before any helper runs and never pass it to the target subprocess.
_NONCE = os.environ.pop("NEON_EVAL_NONCE", "").strip()

# Update this explicit constant when adding/removing fixture cases in --cases.
EXPECTED_CHECKS = 1

_CHILD_RUNNER_CODE = """
import importlib.util
import inspect
import json
import os
import sys

# Redirect fd 1 and sys.stdout to stderr so target prints/fd writes cannot forge JSON stdout.
_real_fd = os.dup(1)
os.dup2(2, 1)
_real_stdout = os.fdopen(_real_fd, "w", encoding="utf-8")
sys.stdout = sys.stderr

target_path = sys.argv[1]
raw_in = sys.stdin.read()
meta = json.loads(raw_in) if raw_in.strip() else {}
case_path = meta.get("case_path")

ok = True
reason = "ok"
try:
    spec = importlib.util.spec_from_file_location("target", target_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to load {target_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    validate_fn = getattr(module, "validate", None)
    if callable(validate_fn):
        params = inspect.signature(validate_fn).parameters
        positional = [
            p
            for p in params.values()
            if p.kind
            in (
                inspect.Parameter.POSITIONAL_ONLY,
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
                inspect.Parameter.VAR_POSITIONAL,
            )
        ]
        res = validate_fn(case_path) if (case_path is not None and positional) else validate_fn()
        if res is False:
            ok = False
            reason = "target.validate() returned False"
except BaseException as exc:
    ok = False
    reason = f"{type(exc).__name__}: {exc}"

_real_stdout.write(json.dumps({"ok": bool(ok), "reason": str(reason)}) + "\\n")
_real_stdout.flush()
sys.stderr.flush()
os._exit(0 if ok else 1)
"""


def _emit_result(metric_text: str, guard_text: str, trace_text: str, exit_code: int) -> int:
    """Emit the 3-line stdout contract (with per-run nonce if set) and exit without atexit."""
    prefix = f"[NEON:{_NONCE}] " if _NONCE else ""
    lines = [
        f"{prefix}METRIC: {metric_text}",
        f"{prefix}GUARD: {guard_text}",
        f"{prefix}FAIL_TRACE: {compact_trace(trace_text)}",
    ]
    sys.stdout.write("\n".join(lines) + "\n")
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(exit_code)


def compact_trace(text: str) -> str:
    """Force single-line trace capped at 240 chars so stdout stays context-lean."""
    cleaned = " ".join(text.replace("\t", " ").splitlines()).strip()
    if len(cleaned) > MAX_TRACE_LEN:
        return cleaned[: MAX_TRACE_LEN - 3] + "..."
    return cleaned or "none"


def resolve_target_path() -> Path:
    candidate = Path(DEFAULT_TARGET_PATH)
    if candidate.is_file():
        return candidate
    return Path(__file__).resolve().parent / DEFAULT_TARGET_PATH


def run_target_isolated(
    target_path: Path,
    case_path: Path | None,
    timeout_s: float,
) -> tuple[bool, str]:
    """Execute target.py in an isolated child subprocess without NEON_EVAL_NONCE."""
    if timeout_s <= 0:
        return False, "budget exceeded before running target"

    child_env = {k: v for k, v in os.environ.items() if k != "NEON_EVAL_NONCE"}
    payload = json.dumps({"case_path": str(case_path) if case_path is not None else None})
    try:
        proc = subprocess.run(
            [sys.executable, "-I", "-B", "-c", _CHILD_RUNNER_CODE, str(target_path.resolve())],
            input=payload,
            env=child_env,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, f"target timed out after {timeout_s:.2f}s"

    raw_out = proc.stdout.strip()
    parsed: dict | None = None
    if raw_out:
        lines = [ln.strip() for ln in raw_out.splitlines() if ln.strip()]
        if len(lines) == 1:
            try:
                candidate = json.loads(lines[0])
                if isinstance(candidate, dict):
                    parsed = candidate
            except json.JSONDecodeError:
                parsed = None

    if parsed is None:
        return False, f"target exited without valid JSON result (rc={proc.returncode})"

    if proc.returncode != 0 or parsed.get("ok") is not True:
        reason = str(parsed.get("reason") or f"target failed (rc={proc.returncode})")
        return False, reason

    return True, str(parsed.get("reason") or "ok")


def evaluate(
    cases_dir: Path | None,
    timeout_s: float,
    log_lines: list[str],
) -> tuple[float, bool, str]:
    """Compute a deterministic scalar metric, guard status, and compact trace.

    Executes `target.py` inside a separate isolated subprocess (`python3 -I`)
    with `NEON_EVAL_NONCE` stripped from env, and verifies `ran_checks == EXPECTED_CHECKS`.
    """
    started = time.monotonic()

    target_path = resolve_target_path()
    if not target_path.is_file():
        return float("nan"), False, f"target not found: {target_path}"

    failures: list[str] = []
    ran_checks = 0
    if cases_dir is not None:
        if not cases_dir.is_dir():
            return float("nan"), False, f"cases directory not found: {cases_dir}"
        cases = sorted(p for p in cases_dir.glob("*") if p.is_file())
        for case_path in cases:
            remaining = timeout_s - (time.monotonic() - started)
            ok, detail = run_target_isolated(target_path, case_path, remaining)
            ran_checks += 1
            if ok:
                log_lines.append(f"[case] {case_path.name}: ok")
            else:
                failures.append(f"{case_path.name}: {detail}")
                log_lines.append(f"[case] {case_path.name}: FAIL ({detail})")
    else:
        remaining = timeout_s - (time.monotonic() - started)
        ok, detail = run_target_isolated(target_path, None, remaining)
        ran_checks = 1
        if ok:
            log_lines.append(f"[case] {target_path.name}: ok")
        else:
            failures.append(detail)
            log_lines.append(f"[case] {target_path.name}: FAIL ({detail})")

    elapsed = time.monotonic() - started
    log_lines.append(f"[summary] elapsed_s={elapsed:.4f} ran_checks={ran_checks}/{EXPECTED_CHECKS}")

    if elapsed > timeout_s:
        return float("nan"), False, f"budget exceeded: {elapsed:.2f}s > {timeout_s:.1f}s"

    guard = ran_checks == EXPECTED_CHECKS and EXPECTED_CHECKS > 0
    if not guard:
        return float("nan"), False, f"assertion count mismatch: ran {ran_checks}, expected {EXPECTED_CHECKS}"

    if failures:
        return 0.0, False, f"{len(failures)} failed; first={failures[0]}"

    metric_value = elapsed
    bottleneck_note = f"ok elapsed_s={elapsed:.4f} checks={ran_checks}"
    return metric_value, True, bottleneck_note


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Autoresearch deterministic evaluator (3-line stdout contract)."
    )
    parser.add_argument(
        "--cases",
        default="",
        help="Optional fixture directory (pass ../heldout ONLY on final winner/baseline).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_S,
        help="Per-run budget in seconds (must stay < 60s).",
    )
    parser.add_argument(
        "--log",
        default=DEFAULT_LOG_PATH,
        help="Verbose log file path (default: run.log).",
    )
    args = parser.parse_args()

    log_lines: list[str] = []
    log_path = Path(args.log)

    if not (0 < args.timeout < 60):
        msg = "invalid --timeout: must be in (0, 60) seconds"
        log_path.write_text(msg + "\n", encoding="utf-8")
        return _emit_result("nan", "FAIL", msg, 2)

    cases_path = Path(args.cases) if args.cases else None
    try:
        metric, passed, trace = evaluate(cases_path, args.timeout, log_lines)
    except SystemExit as exc:
        log_lines.append(f"[exception] SystemExit: {exc}")
        log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        return _emit_result("nan", "FAIL", f"target called sys.exit({exc.code})", 1)
    except Exception as exc:
        log_lines.append(f"[exception] {type(exc).__name__}: {exc}")
        log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        return _emit_result("nan", "FAIL", f"{type(exc).__name__}: {exc}", 1)

    log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
    metric_text = f"{metric:.6f}" if passed else "nan"
    return _emit_result(
        metric_text,
        "PASS" if passed else "FAIL",
        trace,
        0 if passed else 1,
    )


if __name__ == "__main__":
    raise SystemExit(main())
