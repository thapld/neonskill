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
  1. Assertion-count integrity: assert an exact minimum/expected count of checks
     (`expected_checks`) so skipped/deleted cases cannot silently pass the guard.
  2. External holdout: keep 5-10 unseen validation cases in `../heldout/`
     OUTSIDE the repo tree; never read `../heldout/` during the loop — run it
     only on the final winner and baseline via `--cases ../heldout`.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
import time
from pathlib import Path

DEFAULT_TIMEOUT_S = 45.0
DEFAULT_LOG_PATH = "run.log"
MAX_TRACE_LEN = 240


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


def evaluate(
    cases_dir: Path | None,
    timeout_s: float,
    log_lines: list[str],
) -> tuple[float, bool, str]:
    """Compute a deterministic scalar metric, guard status, and compact trace.

    Replace this body with your deterministic measurement (e.g., latency p95,
    bundle size in KB, parser/scraper accuracy, or prompt format rubric).

    Returns:
      (metric_float, guard_passed, fail_or_bottleneck_trace)
    """
    started = time.monotonic()

    # Example deterministic check with assertion-count integrity:
    # 1) Load target via `load_local_module("target", Path(__file__).resolve().parent / "target.py")`
    # 2) Run all deterministic test cases and verify `ran_checks >= expected_checks`
    cases = sorted(cases_dir.glob("*")) if cases_dir and cases_dir.is_dir() else []
    expected_checks = len(cases)
    ran_checks = 0
    failures: list[str] = []

    for case_path in cases:
        ran_checks += 1
        log_lines.append(f"[case] {case_path.name}: ok")

    elapsed = time.monotonic() - started
    log_lines.append(f"[summary] elapsed_s={elapsed:.4f} ran_checks={ran_checks}/{expected_checks}")

    if elapsed > timeout_s:
        return float("nan"), False, f"budget exceeded: {elapsed:.2f}s > {timeout_s:.1f}s"

    # Assertion-count integrity guard: fail if checks were skipped or dropped.
    if ran_checks != expected_checks:
        return float("nan"), False, f"assertion count mismatch: ran {ran_checks}, expected {expected_checks}"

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

    if args.timeout <= 0 or args.timeout >= 60:
        msg = "invalid --timeout: must be in (0, 60) seconds"
        log_path.write_text(msg + "\n", encoding="utf-8")
        print("METRIC: nan")
        print("GUARD: FAIL")
        print(f"FAIL_TRACE: {compact_trace(msg)}")
        return 2

    cases_path = Path(args.cases) if args.cases else None
    try:
        metric, passed, trace = evaluate(cases_path, args.timeout, log_lines)
    except Exception as exc:
        log_lines.append(f"[exception] {type(exc).__name__}: {exc}")
        log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        print("METRIC: nan")
        print("GUARD: FAIL")
        print(f"FAIL_TRACE: {compact_trace(f'{type(exc).__name__}: {exc}')}")
        return 1

    log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
    metric_text = f"{metric:.6f}" if passed else "nan"
    print(f"METRIC: {metric_text}")
    print(f"GUARD: {'PASS' if passed else 'FAIL'}")
    print(f"FAIL_TRACE: {compact_trace(trace)}")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
