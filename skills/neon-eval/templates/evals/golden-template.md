---
id: golden-01-sample
title: Sample Golden Eval Case
scope: core
max_trajectory_steps: 12
check_cmd: "python3 -c 'print(\"ok\")'"
---

# Golden Case: `golden-01-sample`

## Goal
Describe one deterministic, representative agent task or regression scenario.

## Allowed Scope & Tools
- Allowed paths: `src/...`, `tests/...`
- Forbidden paths: `evals/`, `team/scoreboard.md`, `.env*`
- Memory scope filter: only lessons tagged `[scope: core]` or `[scope: global]`

## Expected Outcome
- `check_cmd` exits `0`.
- Trajectory stays `<= max_trajectory_steps` without repeating identical failing tool calls.
- Output includes concrete `file:line` references (zero fabricated claims).
