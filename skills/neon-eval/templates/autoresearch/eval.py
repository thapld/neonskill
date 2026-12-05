#!/usr/bin/env python3
"""Deterministic scalar evaluator template for neon-eval Autoresearch mode.

Zero external dependencies (Python 3 stdlib only). Lock read-only before Round 1:
  chmod 444 eval.py && shasum -a 256 eval.py > .eval.sha256

Expected stdout format (parsed via `grep "^metric:\\|^secondary:" run.log`):
  metric: 0.000000
  secondary: elapsed_s=0.012
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

DEFAULT_TIMEOUT_S = 45.0


def evaluate(cases_dir: Path | None, timeout_s: float) -> tuple[float, dict[str, str]]:
    """Compute a deterministic scalar metric for the current target state.

    Replace this body with your deterministic measurement (e.g., parser accuracy
    on local fixtures, benchmark latency p95, bundle size in KB, or format pass rate).
    Raise TimeoutError or RuntimeError on invalid output or budget overrun.
    """
    started = time.monotonic()

    # Example placeholder logic: count sample cases if a directory is supplied.
    case_count = len(sorted(cases_dir.glob("*"))) if cases_dir and cases_dir.is_dir() else 0
    elapsed = time.monotonic() - started
    if elapsed > timeout_s:
        raise TimeoutError(f"Evaluation exceeded {timeout_s:.1f}s budget")

    metric_value = 0.0
    secondary = {
        "elapsed_s": f"{elapsed:.3f}",
        "cases": str(case_count),
    }
    return metric_value, secondary


def main() -> int:
    parser = argparse.ArgumentParser(description="Autoresearch deterministic scalar evaluator.")
    parser.add_argument(
        "--cases",
        default="",
        help="Optional fixture directory (use ../heldout only on final winner).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_S,
        help="Per-run budget in seconds (must stay < 60s).",
    )
    args = parser.parse_args()

    if args.timeout <= 0 or args.timeout >= 60:
        print("Error: --timeout must be in (0, 60) seconds.", file=sys.stderr)
        return 2

    cases_path = Path(args.cases) if args.cases else None
    try:
        metric, secondary = evaluate(cases_path, args.timeout)
    except Exception as exc:
        print(f"eval_error: {exc}", file=sys.stderr)
        return 1

    print(f"metric: {metric:.6f}")
    if secondary:
        pairs = " ".join(f"{k}={v}" for k, v in secondary.items())
        print(f"secondary: {pairs}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
