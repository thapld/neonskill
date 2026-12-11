#!/usr/bin/env python3
"""Lightweight golden eval runner for neon-eval (stdlib only).

Reads markdown cases from evals/golden/*.md, runs each case's `check_cmd`
(or evaluates a supplied trajectory JSONL), enforces max_trajectory_steps,
and emits a summary JSON + Markdown/text report.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shlex
import subprocess
import time
from pathlib import Path

try:
    _env_timeout = float(os.environ.get("NEON_GOLDEN_TIMEOUT_S", "60"))
    DEFAULT_TIMEOUT_S: float = _env_timeout if (_env_timeout > 0 and math.isfinite(_env_timeout)) else 60.0
except ValueError:
    DEFAULT_TIMEOUT_S = 60.0


def parse_nonneg_int(val: object, field_name: str) -> tuple[int, str | None]:
    """Parse a non-negative integer cleanly without raising ValueError/TypeError."""
    if val is None or val == "":
        return 0, None
    if isinstance(val, bool):
        return 0, f"invalid {field_name}: {val!r}"
    if isinstance(val, int):
        return (val, None) if val >= 0 else (0, f"invalid {field_name}: {val!r}")
    if isinstance(val, str):
        stripped = val.strip()
        if not stripped:
            return 0, None
        try:
            parsed = int(stripped)
            return (parsed, None) if parsed >= 0 else (0, f"invalid {field_name}: {val!r}")
        except ValueError:
            return 0, f"invalid {field_name}: {val!r}"
    return 0, f"invalid {field_name}: {val!r}"


def parse_nonneg_float(val: object, field_name: str) -> tuple[float, str | None]:
    """Parse a finite non-negative float cleanly without raising ValueError/TypeError."""
    if val is None or val == "":
        return 0.0, None
    if isinstance(val, bool):
        return 0.0, f"invalid {field_name}: {val!r}"
    try:
        parsed = float(val)  # type: ignore[arg-type]
    except (ValueError, TypeError):
        return 0.0, f"invalid {field_name}: {val!r}"
    if not math.isfinite(parsed) or parsed < 0.0:
        return 0.0, f"invalid {field_name}: {val!r}"
    return parsed, None


def parse_frontmatter(path: Path) -> dict[str, str]:
    """Parse simple key: value YAML frontmatter from a golden case markdown file."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    meta: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            val = val[1:-1].replace('\\"', '"').replace("\\'", "'")
        meta[key.strip()] = val
    return meta


def load_trajectories(trajectory_path: Path | None) -> dict[str, dict]:
    """Optional JSONL mapping case id -> {steps: int, cost: float}."""
    if not trajectory_path or not trajectory_path.is_file():
        return {}
    records: dict[str, dict] = {}
    for raw in trajectory_path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not raw.strip():
            continue
        try:
            row = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if not isinstance(row, dict):
            continue
        cid = str(row.get("id") or "")
        if cid:
            records[cid] = row
    return records


def run_case(
    path: Path,
    dry_run: bool,
    trajectories: dict[str, dict],
    timeout_s: float = DEFAULT_TIMEOUT_S,
) -> dict:
    meta = parse_frontmatter(path)
    case_id = meta.get("id") or path.stem
    check_cmd = meta.get("check_cmd", "").strip()
    max_steps, max_err = parse_nonneg_int(meta.get("max_trajectory_steps", "0"), "max_trajectory_steps")

    traj = trajectories.get(case_id) or trajectories.get(path.stem)
    steps, steps_err = parse_nonneg_int((traj or {}).get("steps", 0), "trajectory steps")
    cost, cost_err = parse_nonneg_float((traj or {}).get("cost", 0.0), "trajectory cost")
    parse_errors = [err for err in (max_err, steps_err, cost_err) if err]

    if dry_run or not check_cmd:
        return {
            "id": case_id,
            "file": str(path),
            "passed": False,
            "skipped": True,
            "steps": steps,
            "cost": cost,
            "duration_s": 0.0,
            "note": "dry-run" if dry_run else "no check_cmd",
        }

    if parse_errors:
        return {
            "id": case_id,
            "file": str(path),
            "passed": False,
            "skipped": False,
            "steps": steps,
            "cost": cost,
            "duration_s": 0.0,
            "note": "; ".join(parse_errors),
        }

    started = time.monotonic()
    try:
        cmd = shlex.split(check_cmd)
        if not cmd:
            return {
                "id": case_id,
                "file": str(path),
                "passed": False,
                "skipped": True,
                "steps": steps,
                "cost": cost,
                "duration_s": 0.0,
                "note": "no check_cmd",
            }
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired:
        elapsed = round(time.monotonic() - started, 3)
        return {
            "id": case_id,
            "file": str(path),
            "passed": False,
            "skipped": False,
            "steps": steps,
            "cost": cost,
            "duration_s": elapsed,
            "note": f"timeout after {timeout_s:g}s",
        }
    except (OSError, ValueError) as exc:
        elapsed = round(time.monotonic() - started, 3)
        return {
            "id": case_id,
            "file": str(path),
            "passed": False,
            "skipped": False,
            "steps": steps,
            "cost": cost,
            "duration_s": elapsed,
            "note": f"error: {exc}",
        }

    elapsed = round(time.monotonic() - started, 3)

    step_ok = True
    note = ""
    if max_steps > 0 and steps > max_steps:
        step_ok = False
        note = f"trajectory steps {steps} > max {max_steps}"

    passed = (res.returncode == 0) and step_ok
    if res.returncode != 0:
        tail = "\n".join((res.stdout + "\n" + res.stderr).splitlines()[-10:])
        err_note = f"exit {res.returncode}: {tail}".strip()
        note = f"{note}; {err_note}" if note else err_note

    return {
        "id": case_id,
        "file": str(path),
        "passed": passed,
        "skipped": False,
        "steps": steps,
        "cost": cost,
        "duration_s": elapsed,
        "note": note,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run neon-eval golden cases.")
    parser.add_argument("--cases", default="evals/golden", help="Directory of golden .md cases")
    parser.add_argument(
        "--variant",
        default="A",
        help="Output/report label for this run (e.g., A for baseline, B for candidate)",
    )
    parser.add_argument("--trajectories", default="", help="Optional JSONL trajectory metrics")
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_S,
        help="Per-case command timeout in seconds (default: 60)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Parse cases without executing commands")
    parser.add_argument("--json", action="store_true", help="Emit JSON output")
    args = parser.parse_args()

    if args.timeout <= 0 or not math.isfinite(args.timeout):
        print("Error: --timeout must be a finite number > 0.")
        return 2

    cases_dir = Path(args.cases)
    if not cases_dir.is_dir():
        print(f"No golden cases directory found at {cases_dir}")
        return 1

    files = sorted(cases_dir.glob("*.md"))
    if not files:
        print(f"No .md golden cases found in {cases_dir}")
        return 1

    trajectories = load_trajectories(Path(args.trajectories) if args.trajectories else None)
    results = [run_case(f, args.dry_run, trajectories, timeout_s=args.timeout) for f in files]

    passed_count = sum(1 for r in results if r["passed"])
    skipped_count = sum(1 for r in results if r["skipped"])
    total = len(results)
    avg_steps = round(sum(r["steps"] for r in results) / total, 2)
    avg_cost = round(sum(r["cost"] for r in results) / total, 4)

    summary = {
        "variant": args.variant,
        "passed": passed_count,
        "skipped": skipped_count,
        "total": total,
        "pass_rate": round((passed_count / total) * 100.0, 1),
        "avg_steps": avg_steps,
        "avg_cost": avg_cost,
        "results": results,
    }

    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        print(
            f"Golden Eval [{args.variant}]: {passed_count}/{total} ({summary['pass_rate']}%) | "
            f"skipped={skipped_count} | avg_steps={avg_steps} | avg_cost={avg_cost}"
        )
        for r in results:
            status = "SKIP" if r["skipped"] else ("PASS" if r["passed"] else "FAIL")
            detail = f" — {r['note']}" if r["note"] else ""
            print(f"  [{status}] {r['id']} ({r['duration_s']}s){detail}")

    if args.dry_run:
        return 0
    return 0 if (passed_count == total and skipped_count == 0) else 1


if __name__ == "__main__":
    raise SystemExit(main())
