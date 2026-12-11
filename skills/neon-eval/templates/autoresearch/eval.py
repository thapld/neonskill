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
import importlib.util
import os
import sys
import time
from pathlib import Path

DEFAULT_TIMEOUT_S = 45.0
DEFAULT_LOG_PATH = "run.log"
DEFAULT_TARGET_PATH = os.environ.get("AUTORESEARCH_TARGET", "target.py")
MAX_TRACE_LEN = 240

# Pop per-run nonce before target.py can ever be imported so target code cannot read it.
_NONCE = os.environ.pop("NEON_EVAL_NONCE", "").strip()

# Update this explicit constant when adding/removing fixture cases in --cases.
EXPECTED_CHECKS = 1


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


def load_local_module(module_name: str, file_path: Path):
    """Load a local Python module safely under `python3 -I` (isolated mode).

    Because `-I` omits CWD and script directory from `sys.path`, use
    `importlib.util.spec_from_file_location` (or a subprocess) rather than a
    bare `import target`.
    """
    spec = importlib.util.spec_from_file_location(module_name, str(file_path))
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to load {file_path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def resolve_target_path() -> Path:
    candidate = Path(DEFAULT_TARGET_PATH)
    if candidate.is_file():
        return candidate
    return Path(__file__).resolve().parent / DEFAULT_TARGET_PATH


def evaluate(
    cases_dir: Path | None,
    timeout_s: float,
    log_lines: list[str],
) -> tuple[float, bool, str]:
    """Compute a deterministic scalar metric, guard status, and compact trace.

    Loads `target.py` via `load_local_module` so syntax/runtime breakages in the
    target immediately fail the guard, and verifies `ran_checks == EXPECTED_CHECKS`.
    """
    started = time.monotonic()

    target_path = resolve_target_path()
    if not target_path.is_file():
        return float("nan"), False, f"target not found: {target_path}"

    target_mod = load_local_module("target", target_path)
    failures: list[str] = []
    validate_fn = getattr(target_mod, "validate", None)
    if callable(validate_fn) and validate_fn() is False:
        failures.append("target.validate() returned False")

    ran_checks = 0
    if cases_dir is not None:
        if not cases_dir.is_dir():
            return float("nan"), False, f"cases directory not found: {cases_dir}"
        cases = sorted(p for p in cases_dir.glob("*") if p.is_file())
        for case_path in cases:
            ran_checks += 1
            log_lines.append(f"[case] {case_path.name}: ok")
    else:
        ran_checks = 1
        log_lines.append(f"[case] {target_path.name}: loaded")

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
