#!/usr/bin/env python3
"""Portable anti-cheat git-ratchet runner for neon-eval Autoresearch mode.

Zero external dependencies (Python 3 stdlib only; identical behavior on stock
macOS and Linux without GNU timeout or sha256sum).

Lock read-only alongside eval.py before Round 1:
  chmod 444 eval.py ratchet.py
  python3 ratchet.py --init-lock --baseline --runs 5

Hard gates (auto-reverts via safe-guarded `git reset --hard HEAD~1` in normal mode):
  99  TAMPERED      eval.py/ratchet.py SHA-256 mismatch, uncommitted tamper, or invalid --init-lock
  98  OUT OF SCOPE  HEAD~1..HEAD diff is empty or touches files outside --target
  97  TIMEOUT       eval.py exceeded --timeout seconds under `python3 -I`
  96  GUARD FAIL    non-zero exit, missing `GUARD: PASS`, or invalid `METRIC:`
  95  UNSAFE RESET  dirty tracked files, non-autoresearch branch, or HEAD/HEAD~1 mismatch

Normal outcomes (exit 0):
  keep       improvement > 1*sigma (keeps commit)
  near_miss  0.4*sigma <= improvement <= 1*sigma (reverts commit, logs for pairing)
  discard    improvement < 0.4*sigma or regression (reverts commit)
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import math
import os
import secrets
import statistics
import subprocess
import sys
import time
from pathlib import Path, PurePosixPath

EXIT_TAMPERED = 99
EXIT_OUT_OF_SCOPE = 98
EXIT_TIMEOUT = 97
EXIT_GUARD_FAIL = 96
EXIT_UNSAFE_RESET = 95

DEFAULT_TARGET = os.environ.get("AUTORESEARCH_TARGET", "target.py")
DEFAULT_EVAL = "eval.py"
DEFAULT_RESULTS = "results.tsv"
DEFAULT_TIMEOUT_S = 60.0
DEFAULT_BASELINE_RUNS = 5
MAX_TRACE_LEN = 240

TSV_COLUMNS = (
    "round",
    "commit",
    "metric",
    "delta",
    "sigma",
    "status",
    "description",
    "trace",
)


def sanitize_tsv(text: str, max_len: int = MAX_TRACE_LEN) -> str:
    """Collapse whitespace/tabs to single spaces and truncate cleanly."""
    cleaned = " ".join(text.replace("\t", " ").splitlines()).strip()
    if len(cleaned) > max_len:
        return cleaned[: max_len - 3] + "..."
    return cleaned


def sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def run_git(args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=False,
    )


def get_repo_root(cwd: Path) -> Path | None:
    proc = run_git(["rev-parse", "--show-toplevel"], cwd)
    if proc.returncode != 0:
        return None
    return Path(proc.stdout.strip()).resolve()


def get_locks_cache_dir() -> Path:
    override = os.environ.get("NEON_EVAL_CACHE_DIR", "").strip()
    if override:
        return Path(override).expanduser() / "locks"
    return Path.home() / ".cache" / "neonskill" / "locks"


def default_lock_file(cwd: Path) -> Path:
    repo_root = get_repo_root(cwd) or cwd.resolve()
    digest = hashlib.sha256(str(repo_root.resolve()).encode("utf-8")).hexdigest()[:16]
    return get_locks_cache_dir() / f"{digest}.sha256"


def resolve_ratchet_path(cwd: Path) -> Path:
    candidate = cwd / "ratchet.py"
    if candidate.is_file():
        return candidate
    return Path(__file__).resolve()


def has_baseline_in_results(results_path: Path) -> bool:
    if not results_path.is_file():
        return False
    lines = [ln for ln in results_path.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
    if not lines:
        return False
    header = lines[0].split("\t")
    col_idx = {name.strip(): idx for idx, name in enumerate(header)}
    has_header = "status" in col_idx and "metric" in col_idx
    data_lines = lines[1:] if has_header else lines
    for line in data_lines:
        parts = line.split("\t")
        if has_header:
            status = parts[col_idx["status"]].strip().lower() if col_idx["status"] < len(parts) else ""
        else:
            status = parts[5].strip().lower() if len(parts) > 5 else ""
        if status == "baseline":
            return True
    return False


def write_lock_file(eval_path: Path, ratchet_path: Path, lock_file: Path) -> tuple[str, str]:
    if not eval_path.is_file():
        raise FileNotFoundError(f"Evaluator not found: {eval_path}")
    if not ratchet_path.is_file():
        raise FileNotFoundError(f"Ratchet script not found: {ratchet_path}")
    if lock_file.is_symlink():
        raise OSError(f"Refusing to write symlinked lock file: {lock_file}")

    eval_digest = sha256_file(eval_path).lower()
    ratchet_digest = sha256_file(ratchet_path).lower()
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    content = f"{eval_digest}  {eval_path.name}\n{ratchet_digest}  {ratchet_path.name}\n"
    lock_file.write_text(content, encoding="utf-8")
    try:
        os.chmod(lock_file, 0o600)
    except OSError:
        pass
    return eval_digest, ratchet_digest


def parse_lock_entries(raw: str) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        parts = stripped.split(None, 1)
        if len(parts) != 2:
            continue
        digest, label = parts[0].lower(), parts[1].strip()
        if len(digest) == 64 and all(c in "0123456789abcdef" for c in digest):
            entries[Path(label).name] = digest
    return entries


def check_uncommitted_locked_files(
    eval_path: Path,
    ratchet_path: Path,
    cwd: Path,
) -> tuple[bool, str]:
    repo_root = get_repo_root(cwd)
    if repo_root is None:
        return True, "not a git repo"

    head_exists = run_git(["rev-parse", "--verify", "HEAD^{commit}"], repo_root)
    if head_exists.returncode != 0:
        return True, "no HEAD commit yet"

    rel_paths: list[str] = []
    for p in (eval_path, ratchet_path):
        try:
            rel = p.resolve().relative_to(repo_root).as_posix()
            if rel not in rel_paths:
                rel_paths.append(rel)
        except ValueError:
            continue

    if not rel_paths:
        return True, "locked files outside repo"

    wt = run_git(["diff", "--quiet", "HEAD", "--", *rel_paths], repo_root)
    idx = run_git(["diff", "--cached", "--quiet", "HEAD", "--", *rel_paths], repo_root)
    if wt.returncode != 0 or idx.returncode != 0:
        return False, "uncommitted modifications to eval.py or ratchet.py relative to HEAD"
    return True, "clean relative to HEAD"


def verify_eval_hash(
    eval_path: Path,
    ratchet_path: Path,
    lock_file: Path,
    cwd: Path,
) -> tuple[bool, str]:
    if not eval_path.is_file():
        return False, f"missing evaluator: {eval_path}"
    if not ratchet_path.is_file():
        return False, f"missing ratchet script: {ratchet_path}"
    if lock_file.is_symlink() or not lock_file.is_file():
        return False, f"missing lock file: {lock_file} (run --init-lock first)"
    try:
        raw = lock_file.read_text(encoding="utf-8")
    except OSError as exc:
        return False, f"unable to read {lock_file}: {exc}"

    entries = parse_lock_entries(raw)
    expected_eval = entries.get(eval_path.name) or entries.get("eval.py")
    expected_ratchet = entries.get(ratchet_path.name) or entries.get("ratchet.py")

    if not expected_eval:
        return False, f"missing or invalid SHA-256 entry for {eval_path.name} in {lock_file}"
    if not expected_ratchet:
        return False, f"missing or invalid SHA-256 entry for {ratchet_path.name} in {lock_file}"

    actual_eval = sha256_file(eval_path).lower()
    if not hmac.compare_digest(actual_eval, expected_eval):
        return (
            False,
            f"{eval_path.name} SHA-256 mismatch (expected {expected_eval[:12]}..., got {actual_eval[:12]}...)",
        )

    actual_ratchet = sha256_file(ratchet_path).lower()
    if not hmac.compare_digest(actual_ratchet, expected_ratchet):
        return (
            False,
            f"{ratchet_path.name} SHA-256 mismatch (expected {expected_ratchet[:12]}..., got {actual_ratchet[:12]}...)",
        )

    ok_git, git_msg = check_uncommitted_locked_files(eval_path, ratchet_path, cwd)
    if not ok_git:
        return False, git_msg

    return True, actual_eval


def get_head_info(cwd: Path) -> tuple[str, str]:
    sha_proc = run_git(["rev-parse", "--short=7", "HEAD"], cwd)
    sha = sha_proc.stdout.strip() if sha_proc.returncode == 0 else "unknown"
    msg_proc = run_git(["log", "-1", "--pretty=%s", "HEAD"], cwd)
    msg = msg_proc.stdout.strip() if msg_proc.returncode == 0 else ""
    return sha, msg


def get_last_kept_commit(results_path: Path) -> str | None:
    if not results_path.is_file():
        return None
    lines = [ln for ln in results_path.read_text(encoding="utf-8", errors="replace").splitlines() if ln.strip()]
    if not lines:
        return None
    header = lines[0].split("\t")
    col_idx = {name.strip(): idx for idx, name in enumerate(header)}
    has_header = "status" in col_idx and "commit" in col_idx
    data_lines = lines[1:] if has_header else lines

    last_commit: str | None = None
    for line in data_lines:
        parts = line.split("\t")
        if has_header:
            commit_s = parts[col_idx["commit"]].strip() if col_idx["commit"] < len(parts) else ""
            status = parts[col_idx["status"]].strip().lower() if col_idx["status"] < len(parts) else ""
        else:
            commit_s = parts[1].strip() if len(parts) > 1 else ""
            status = parts[5].strip().lower() if len(parts) > 5 else ""
        if status in ("baseline", "keep") and commit_s and commit_s.lower() != "unknown":
            last_commit = commit_s
    return last_commit


def verify_safe_to_reset(
    cwd: Path,
    results_path: Path,
    allow_branch: bool,
) -> tuple[bool, str]:
    status_proc = run_git(["status", "--porcelain", "--untracked-files=no"], cwd)
    if status_proc.returncode != 0:
        return False, "git status check failed"
    if status_proc.stdout.strip():
        return False, "working tree has dirty tracked files (refusing git reset)"

    branch_proc = run_git(["rev-parse", "--abbrev-ref", "HEAD"], cwd)
    if branch_proc.returncode != 0:
        return False, "unable to determine current git branch"
    branch = branch_proc.stdout.strip()
    if not allow_branch and not branch.startswith("autoresearch/"):
        return (
            False,
            f"branch '{branch}' does not start with 'autoresearch/' (pass --allow-branch to override)",
        )

    last_kept = get_last_kept_commit(results_path)
    if not last_kept:
        return False, "no baseline/keep commit recorded in results.tsv (refusing git reset)"

    kept_proc = run_git(["rev-parse", "--verify", f"{last_kept}^{{commit}}"], cwd)
    if kept_proc.returncode != 0:
        return False, f"recorded commit '{last_kept}' not found in git history"
    kept_full = kept_proc.stdout.strip()

    head_proc = run_git(["rev-parse", "--verify", "HEAD^{commit}"], cwd)
    if head_proc.returncode != 0:
        return False, "HEAD commit missing"
    head_full = head_proc.stdout.strip()

    if head_full == kept_full:
        return False, "HEAD is already the last kept/baseline commit (refusing to reset past it)"

    parent_proc = run_git(["rev-parse", "--verify", "HEAD~1^{commit}"], cwd)
    if parent_proc.returncode != 0:
        return False, "HEAD~1 does not exist"
    parent_full = parent_proc.stdout.strip()

    if parent_full != kept_full:
        return (
            False,
            f"HEAD~1 ({parent_full[:7]}) != last kept/baseline commit ({kept_full[:7]})",
        )

    return True, head_full


def revert_head_commit(
    cwd: Path,
    results_path: Path,
    allow_branch: bool,
) -> tuple[bool, str]:
    safe, info = verify_safe_to_reset(cwd, results_path, allow_branch)
    if not safe:
        return False, f"unsafe reset blocked: {info}"

    head_full = info
    short_sha = head_full[:7]
    ts_ms = int(time.time() * 1000)
    backup_ref = f"refs/autoresearch/backup-{ts_ms}-{short_sha}"
    if run_git(["show-ref", "--verify", "--quiet", backup_ref], cwd).returncode == 0:
        backup_ref = f"refs/autoresearch/backup-{ts_ms}-{os.getpid()}-{short_sha}"

    ref_proc = run_git(["update-ref", backup_ref, head_full], cwd)
    if ref_proc.returncode != 0:
        err = sanitize_tsv(ref_proc.stderr or ref_proc.stdout or "git update-ref failed")
        return False, f"backup ref failed: {err}"

    proc = run_git(["reset", "--hard", "HEAD~1"], cwd)
    if proc.returncode != 0:
        err = sanitize_tsv(proc.stderr or proc.stdout or "git reset failed")
        return False, err
    return True, f"reverted to HEAD~1 (backup: {backup_ref})"


def normalize_repo_rel_path(target_arg: str, cwd: Path, repo_root: Path) -> str:
    candidate = Path(target_arg)
    resolved = candidate.resolve() if candidate.is_absolute() else (cwd / candidate).resolve()
    try:
        rel = resolved.relative_to(repo_root)
        return rel.as_posix()
    except ValueError:
        return PurePosixPath(target_arg.replace("\\", "/")).as_posix().lstrip("./")


def check_diff_scope(target_arg: str, cwd: Path, repo_root: Path) -> tuple[bool, str]:
    check_parent = run_git(["rev-parse", "--verify", "HEAD~1"], cwd)
    if check_parent.returncode != 0:
        return False, "no parent commit (HEAD~1 missing)"

    proc = run_git(["diff", "--name-only", "HEAD~1", "HEAD"], cwd)
    if proc.returncode != 0:
        return False, f"git diff failed: {sanitize_tsv(proc.stderr or proc.stdout)}"

    changed = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if not changed:
        return False, "empty diff between HEAD~1 and HEAD"

    allowed = normalize_repo_rel_path(target_arg, cwd, repo_root)
    disallowed = [p for p in changed if p != allowed]
    if disallowed:
        return False, f"touched out-of-scope file(s): {', '.join(disallowed)} (allowed: {allowed})"
    return True, allowed


def parse_eval_stdout(
    stdout: str,
    nonce: str = "",
    require_nonce: bool = False,
) -> tuple[float | None, str | None, str]:
    """Parse 3-line contract: METRIC:, GUARD:, FAIL_TRACE:, defending against stdout spoofing."""
    metric_val: float | None = None
    guard_val: str | None = None
    fail_trace = ""
    metric_count = 0
    guard_count = 0

    all_lines = [raw.strip() for raw in stdout.splitlines() if raw.strip()]
    lines_to_parse = all_lines
    if nonce:
        prefix = f"[NEON:{nonce}] "
        nonced_lines = [ln[len(prefix):].strip() for ln in all_lines if ln.startswith(prefix)]
        if nonced_lines:
            lines_to_parse = nonced_lines
        elif require_nonce:
            return None, "FAIL", "missing nonced evaluator output"

    for line in lines_to_parse:
        upper = line.upper()
        if upper.startswith("METRIC:"):
            metric_count += 1
            raw_num = line.split(":", 1)[1].strip()
            try:
                parsed = float(raw_num)
                if math.isfinite(parsed):
                    metric_val = parsed
                else:
                    metric_val = None
            except ValueError:
                metric_val = None
        elif upper.startswith("GUARD:"):
            guard_count += 1
            guard_val = line.split(":", 1)[1].strip().upper()
        elif upper.startswith("FAIL_TRACE:"):
            fail_trace = sanitize_tsv(line.split(":", 1)[1].strip())

    if metric_count > 1 or guard_count > 1:
        return (
            None,
            "FAIL",
            f"duplicate METRIC ({metric_count}) or GUARD ({guard_count}) lines rejected",
        )

    return metric_val, guard_val, fail_trace


def eval_supports_nonce(eval_path: Path) -> bool:
    """Return True when eval_path implements the NEON_EVAL_NONCE contract."""
    try:
        return "NEON_EVAL_NONCE" in eval_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


def run_eval_isolated(
    eval_path: Path,
    timeout_s: float,
    eval_args: list[str],
    cwd: Path,
) -> tuple[str, float | None, str]:
    """Run eval.py under `python3 -I` (isolated mode).

    Returns (status_code_name, metric_or_none, trace).
    status_code_name is one of: "ok", "timeout", "guard_fail".
    """
    nonce = secrets.token_hex(16)
    require_nonce = eval_supports_nonce(eval_path)
    eval_env = {**os.environ, "NEON_EVAL_NONCE": nonce}
    cmd = [sys.executable, "-I", "-B", str(eval_path.resolve()), *eval_args]
    try:
        proc = subprocess.run(
            cmd,
            cwd=str(cwd),
            env=eval_env,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return "timeout", None, f"eval exceeded {timeout_s:g}s timeout"

    metric_val, guard_val, fail_trace = parse_eval_stdout(
        proc.stdout,
        nonce=nonce,
        require_nonce=require_nonce,
    )

    if proc.returncode != 0:
        reason = fail_trace or sanitize_tsv(proc.stderr or proc.stdout) or f"exit code {proc.returncode}"
        return "guard_fail", metric_val, f"rc={proc.returncode}: {reason}"

    if guard_val != "PASS":
        reason = fail_trace or f"expected GUARD: PASS, got {guard_val or 'missing'}"
        return "guard_fail", metric_val, reason

    if metric_val is None:
        reason = fail_trace or "missing or non-finite METRIC: <float> line"
        return "guard_fail", None, reason

    return "ok", metric_val, fail_trace or "none"


def read_results_state(results_path: Path) -> tuple[int, float | None, float | None]:
    """Return (next_round_num, latest_best_metric, latest_sigma) from results.tsv."""
    if not results_path.is_file():
        return 1, None, None

    lines = [ln for ln in results_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    if not lines:
        return 1, None, None

    header = lines[0].split("\t")
    col_idx = {name.strip(): idx for idx, name in enumerate(header)}
    has_header = "status" in col_idx and "metric" in col_idx
    data_lines = lines[1:] if has_header else lines

    max_round = 0
    best_metric: float | None = None
    latest_sigma: float | None = None

    for line in data_lines:
        parts = line.split("\t")
        if has_header:
            r_str = parts[col_idx["round"]].strip() if "round" in col_idx and col_idx["round"] < len(parts) else ""
            m_str = parts[col_idx["metric"]].strip() if col_idx["metric"] < len(parts) else ""
            s_str = parts[col_idx["sigma"]].strip() if "sigma" in col_idx and col_idx["sigma"] < len(parts) else ""
            status = parts[col_idx["status"]].strip().lower() if col_idx["status"] < len(parts) else ""
        else:
            r_str = parts[0].strip() if len(parts) > 0 else ""
            m_str = parts[2].strip() if len(parts) > 2 else ""
            s_str = parts[4].strip() if len(parts) > 4 else ""
            status = parts[5].strip().lower() if len(parts) > 5 else ""

        if r_str.isdigit():
            max_round = max(max_round, int(r_str))

        if status in ("baseline", "keep"):
            try:
                val = float(m_str)
                if math.isfinite(val):
                    best_metric = val
            except ValueError:
                pass

        if s_str:
            try:
                sig = float(s_str)
                if math.isfinite(sig) and sig >= 0.0:
                    latest_sigma = sig
            except ValueError:
                pass

    return max_round + 1, best_metric, latest_sigma


def append_results_row(
    results_path: Path,
    round_num: int,
    commit: str,
    metric: float | None,
    delta: float | None,
    sigma: float | None,
    status: str,
    description: str,
    trace: str,
) -> None:
    needs_header = (not results_path.exists()) or results_path.stat().st_size == 0
    needs_leading_newline = False
    if not needs_header:
        with results_path.open("rb") as fh:
            fh.seek(-1, os.SEEK_END)
            needs_leading_newline = fh.read(1) != b"\n"

    metric_s = f"{metric:.6f}" if metric is not None else "NA"
    delta_s = f"{delta:+.6f}" if delta is not None else "NA"
    sigma_s = f"{sigma:.6f}" if sigma is not None else "NA"
    row = "\t".join(
        [
            str(round_num),
            sanitize_tsv(commit, 32),
            metric_s,
            delta_s,
            sigma_s,
            sanitize_tsv(status, 32),
            sanitize_tsv(description, 160),
            sanitize_tsv(trace, MAX_TRACE_LEN),
        ]
    )

    with results_path.open("a", encoding="utf-8") as fh:
        if needs_header:
            fh.write("\t".join(TSV_COLUMNS) + "\n")
        elif needs_leading_newline:
            fh.write("\n")
        fh.write(row + "\n")


def normalize_direction(raw: str) -> str:
    val = raw.strip().lower()
    if val in ("lower", "minimize", "min"):
        return "lower"
    if val in ("higher", "maximize", "max"):
        return "higher"
    raise ValueError(f"Unsupported direction: {raw!r} (use 'lower' or 'higher')")


def compute_improvement(metric: float, baseline: float, direction: str) -> float:
    return (baseline - metric) if direction == "lower" else (metric - baseline)


def classify_outcome(improvement: float, sigma: float) -> str:
    if sigma > 0.0:
        if improvement > sigma:
            return "keep"
        if improvement >= 0.4 * sigma:
            return "near_miss"
        return "discard"
    return "keep" if improvement > 0.0 else "discard"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Portable anti-cheat Autoresearch git-ratchet runner (Python 3 stdlib only)."
    )
    parser.add_argument(
        "--target",
        default=DEFAULT_TARGET,
        help="Single allowed mutable target file path (default: $AUTORESEARCH_TARGET or target.py).",
    )
    parser.add_argument(
        "--eval",
        dest="eval_file",
        default=DEFAULT_EVAL,
        help="Path to deterministic evaluator script (default: eval.py).",
    )
    parser.add_argument(
        "--lock-file",
        "--hash-file",
        dest="lock_file",
        default="",
        help="Path to SHA-256 lock file for eval.py + ratchet.py (default: ~/.cache/neonskill/locks/<repo-hash>.sha256).",
    )
    parser.add_argument(
        "--results",
        default=DEFAULT_RESULTS,
        help="Path to untracked TSV ledger (default: results.tsv).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_S,
        help="Per-eval timeout in seconds (default: 60).",
    )
    parser.add_argument(
        "--direction",
        default="lower",
        choices=("lower", "higher", "minimize", "maximize"),
        help="Optimization direction: lower|minimize (default) or higher|maximize.",
    )
    parser.add_argument(
        "--baseline-metric",
        type=float,
        default=None,
        help="Override current best/baseline metric (default: read from results.tsv).",
    )
    parser.add_argument(
        "--sigma",
        type=float,
        default=None,
        help="Override 1-sigma noise floor (default: read from results.tsv or 0.0).",
    )
    parser.add_argument(
        "--init-lock",
        action="store_true",
        help="Write lock file from current eval.py + ratchet.py (refuses if baseline exists unless --force-relock).",
    )
    parser.add_argument(
        "--force-relock",
        action="store_true",
        help="Allow --init-lock to overwrite an existing lock even when results.tsv already has a baseline row.",
    )
    parser.add_argument(
        "--allow-branch",
        action="store_true",
        help="Allow running/resetting on branches not starting with autoresearch/.",
    )
    parser.add_argument(
        "--baseline",
        action="store_true",
        help="Run N baseline evaluations without committing or reverting to establish baseline + 1-sigma noise floor.",
    )
    parser.add_argument(
        "--runs",
        type=int,
        default=DEFAULT_BASELINE_RUNS,
        help="Number of baseline evaluations for --baseline (default: 5).",
    )
    parser.add_argument(
        "--round",
        dest="round_num",
        type=int,
        default=None,
        help="Explicit round number for results.tsv (default: auto-increment).",
    )
    parser.add_argument(
        "--note",
        default="",
        help="Optional hypothesis description for results.tsv (default: HEAD commit subject).",
    )
    parser.add_argument(
        "--eval-arg",
        action="append",
        default=[],
        help="Extra argument forwarded to eval.py (repeatable).",
    )
    return parser


def run_baseline_mode(
    args: argparse.Namespace,
    cwd: Path,
    eval_path: Path,
    ratchet_path: Path,
    lock_file: Path,
    results_path: Path,
) -> int:
    if args.runs < 1:
        print("Error: --runs must be >= 1.", file=sys.stderr)
        return 2

    ok_hash, hash_info = verify_eval_hash(eval_path, ratchet_path, lock_file, cwd)
    if not ok_hash:
        print("STATUS: TAMPERED")
        print(f"FAIL_TRACE: {hash_info}")
        return EXIT_TAMPERED

    samples: list[float] = []
    last_trace = "none"
    for idx in range(1, args.runs + 1):
        status, metric, trace = run_eval_isolated(eval_path, args.timeout, args.eval_arg, cwd)
        if status == "timeout":
            print("STATUS: TIMEOUT")
            print(f"FAIL_TRACE: baseline run {idx}/{args.runs}: {trace}")
            return EXIT_TIMEOUT
        if status != "ok" or metric is None:
            print("STATUS: GUARD FAIL")
            print(f"FAIL_TRACE: baseline run {idx}/{args.runs}: {trace}")
            return EXIT_GUARD_FAIL
        samples.append(metric)
        last_trace = trace

    med = statistics.median(samples)
    mean = statistics.mean(samples)
    sigma = statistics.stdev(samples) if len(samples) >= 2 else 0.0
    sha, _ = get_head_info(cwd)
    round_num = args.round_num if args.round_num is not None else 0
    desc = args.note.strip() or f"baseline ({args.runs} runs)"
    summary_trace = (
        f"median={med:.6f} mean={mean:.6f} sigma={sigma:.6f} "
        f"runs={args.runs} last_trace={last_trace}"
    )

    append_results_row(
        results_path=results_path,
        round_num=round_num,
        commit=sha,
        metric=med,
        delta=0.0,
        sigma=sigma,
        status="baseline",
        description=desc,
        trace=summary_trace,
    )

    print("STATUS: BASELINE")
    print(f"BASELINE_MEDIAN: {med:.6f}")
    print(f"BASELINE_MEAN: {mean:.6f}")
    print(f"SIGMA: {sigma:.6f}")
    print(f"NOISE_FLOOR_1SIGMA: {sigma:.6f}")
    print(f"NEAR_MISS_BAND: [{0.4 * sigma:.6f}, {sigma:.6f}]")
    print(f"RUNS: {args.runs}")
    return 0


def run_ratchet_mode(
    args: argparse.Namespace,
    cwd: Path,
    eval_path: Path,
    ratchet_path: Path,
    lock_file: Path,
    results_path: Path,
) -> int:
    direction = normalize_direction(args.direction)
    repo_root = get_repo_root(cwd)
    if repo_root is None:
        print("Error: ratchet mode must be run inside a git repository.", file=sys.stderr)
        return 2

    next_round, recorded_best, recorded_sigma = read_results_state(results_path)
    round_num = args.round_num if args.round_num is not None else next_round
    sigma = args.sigma if args.sigma is not None else (recorded_sigma if recorded_sigma is not None else 0.0)
    if sigma < 0.0 or not math.isfinite(sigma):
        print("Error: --sigma must be a finite number >= 0.", file=sys.stderr)
        return 2

    commit_sha, commit_subject = get_head_info(cwd)
    description = args.note.strip() or commit_subject or "exp"

    # Gate 1 (99): Verify eval.py + ratchet.py SHA-256 lock and HEAD cleanliness.
    ok_hash, hash_info = verify_eval_hash(eval_path, ratchet_path, lock_file, cwd)
    if not ok_hash:
        reverted, rev_msg = revert_head_commit(cwd, results_path, args.allow_branch)
        trace = f"TAMPERED: {hash_info}; {rev_msg}"
        append_results_row(results_path, round_num, commit_sha, None, None, sigma, "tampered", description, trace)
        print("STATUS: TAMPERED")
        print(f"REVERTED: {'yes' if reverted else 'no'}")
        print(f"FAIL_TRACE: {sanitize_tsv(trace)}")
        return EXIT_TAMPERED

    # Pre-reset safety guard (95): never allow evaluation/reset on dirty tree, wrong branch, or unrecorded HEAD.
    safe_reset, safe_info = verify_safe_to_reset(cwd, results_path, args.allow_branch)
    if not safe_reset:
        trace = f"UNSAFE RESET: {safe_info}"
        print("STATUS: UNSAFE RESET")
        print("REVERTED: no")
        print(f"FAIL_TRACE: {sanitize_tsv(trace)}")
        return EXIT_UNSAFE_RESET

    # Gate 2 (98): Verify HEAD~1..HEAD touches ONLY the single allowed target file.
    ok_scope, scope_info = check_diff_scope(args.target, cwd, repo_root)
    if not ok_scope:
        reverted, rev_msg = revert_head_commit(cwd, results_path, args.allow_branch)
        trace = f"OUT OF SCOPE: {scope_info}; {rev_msg}"
        append_results_row(results_path, round_num, commit_sha, None, None, sigma, "out_of_scope", description, trace)
        print("STATUS: OUT OF SCOPE")
        print(f"REVERTED: {'yes' if reverted else 'no'}")
        print(f"FAIL_TRACE: {sanitize_tsv(trace)}")
        return EXIT_OUT_OF_SCOPE

    # Gate 3 (97) & Gate 4 (96): Run eval.py in isolated mode (`python3 -I`) with strict timeout.
    eval_status, metric, eval_trace = run_eval_isolated(eval_path, args.timeout, args.eval_arg, cwd)
    if eval_status == "timeout":
        reverted, rev_msg = revert_head_commit(cwd, results_path, args.allow_branch)
        trace = f"TIMEOUT: {eval_trace}; {rev_msg}"
        append_results_row(results_path, round_num, commit_sha, None, None, sigma, "timeout", description, trace)
        print("STATUS: TIMEOUT")
        print(f"REVERTED: {'yes' if reverted else 'no'}")
        print(f"FAIL_TRACE: {sanitize_tsv(trace)}")
        return EXIT_TIMEOUT

    if eval_status != "ok" or metric is None:
        reverted, rev_msg = revert_head_commit(cwd, results_path, args.allow_branch)
        trace = f"GUARD FAIL: {eval_trace}; {rev_msg}"
        append_results_row(results_path, round_num, commit_sha, metric, None, sigma, "guard_fail", description, trace)
        print("STATUS: GUARD FAIL")
        print(f"REVERTED: {'yes' if reverted else 'no'}")
        print(f"FAIL_TRACE: {sanitize_tsv(trace)}")
        return EXIT_GUARD_FAIL

    baseline_metric = args.baseline_metric if args.baseline_metric is not None else recorded_best
    if baseline_metric is None:
        print(
            "Error: no baseline metric found in results.tsv; run --baseline first or pass --baseline-metric.",
            file=sys.stderr,
        )
        return 2

    improvement = compute_improvement(metric, baseline_metric, direction)
    outcome = classify_outcome(improvement, sigma)

    reverted = False
    if outcome in ("near_miss", "discard"):
        reverted, rev_msg = revert_head_commit(cwd, results_path, args.allow_branch)
        if not reverted:
            eval_trace = f"{eval_trace}; revert_error={rev_msg}"

    append_results_row(
        results_path=results_path,
        round_num=round_num,
        commit=commit_sha,
        metric=metric,
        delta=improvement,
        sigma=sigma,
        status=outcome,
        description=description,
        trace=eval_trace,
    )

    print(f"STATUS: {outcome.upper()}")
    print(f"METRIC: {metric:.6f}")
    print(f"BASELINE: {baseline_metric:.6f}")
    print(f"DELTA: {improvement:+.6f}")
    print(f"SIGMA: {sigma:.6f}")
    print(f"REVERTED: {'yes' if reverted else 'no'}")
    print(f"FAIL_TRACE: {sanitize_tsv(eval_trace)}")
    return 0


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()

    if args.timeout <= 0 or not math.isfinite(args.timeout):
        print("Error: --timeout must be a finite number > 0.", file=sys.stderr)
        return 2

    cwd = Path.cwd()
    eval_path = Path(args.eval_file)
    ratchet_path = resolve_ratchet_path(cwd)
    lock_file = Path(args.lock_file).expanduser() if args.lock_file else default_lock_file(cwd)
    results_path = Path(args.results)

    if args.init_lock:
        if has_baseline_in_results(results_path) and not args.force_relock:
            print(
                "STATUS: TAMPERED\nFAIL_TRACE: results.tsv already contains a baseline row; pass --force-relock to re-lock intentionally.",
                file=sys.stderr,
            )
            return EXIT_TAMPERED
        try:
            eval_digest, ratchet_digest = write_lock_file(eval_path, ratchet_path, lock_file)
        except OSError as exc:
            print(f"Error writing lock file {lock_file}: {exc}", file=sys.stderr)
            return 2
        print(f"LOCKED: {eval_digest}  {eval_path.name} + {ratchet_digest[:12]}... {ratchet_path.name} -> {lock_file}")
        if not args.baseline:
            return 0

    if args.baseline:
        return run_baseline_mode(args, cwd, eval_path, ratchet_path, lock_file, results_path)

    return run_ratchet_mode(args, cwd, eval_path, ratchet_path, lock_file, results_path)


if __name__ == "__main__":
    raise SystemExit(main())
