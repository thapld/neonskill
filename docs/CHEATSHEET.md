# `neonskill` v3.2.6 — Cheatsheet 1 Trang & Troubleshooting

> **In ra terminal bất kỳ lúc nào:** `node bin/cli.mjs --cheatsheet` (hoặc `npx github:thapld/neonskill --cheatsheet`) · **Playbook đầy đủ:** [docs/GUIDE.md](./GUIDE.md) (`--guide`)

---

## 1. Prompt Copy-Paste Theo Từng Pha

> Áp dụng 5 tier theo `available ∩ allowed` + **3 mức `Undo Cost:`** (`one-click` miễn Design Council/Carbon; `cleanup` Design Council không Carbon; `no-undo` full Design Council + T5 Security cuối + owner sign-off) + **5 hard quota `v3.2.6`**: ưu tiên **`claude:fable · high` (`< 90%` weekly) TRƯỚC** `gemini-4-carbon · high` (fallback duy nhất cho `no-undo`/bảo mật cốt lõi **SAU KHI** `Neon`/`Helium` review & `gate diff` xanh; **`<= 1` run/PR**, **`<= 60` tool calls**, **`<= 15` file hoặc `git diff`**, cấm lặp `R1 -> R2 -> R3`/Plan+Review/`ci`/`e2e`/`lint`/`ui`/`build`/`tooling`; Plan Council không auto-attach Carbon; re-verify trên `gemini-4-neon · high`). Xem [bảng model của 3 provider](../skills/neon-teamwork/references/model-routing.md).

**Snippet `AGENTS.md` `Allowed Models` (copy-paste, giữ tĩnh 100% — vd `Gemini Helium + Claude Opus / Codex`):**
```markdown
## Allowed Models
- Tier 1 (Scout, UI): Helium low → Claude haiku low → Codex (latest live sol, else latest live e.g. gpt-6-luna) low.
- Tier 2 (light ops): Helium low/medium → Claude sonnet low → Codex (latest live sol, else latest live e.g. gpt-6-luna) medium.
- Tier 3 (execution, fixes): Helium medium/high → Claude sonnet high → Codex (latest live sol, else latest live e.g. gpt-6-luna) high.
- Tier 4 (plan, Design Council, coordinate, review, eval): Neon high → Claude opus high → Codex (latest live sol/astra, else latest live e.g. gpt-6-luna) high.
- Tier 5 Security / Adversarial Audit: Claude fable high (<90% weekly, preferred FIRST) → fallback gemini-4-carbon high (<=1 run/PR, <=60 tool calls, <=15 files or git diff; NEVER xhigh, NEVER Plan+Review, NEVER ci/e2e/lint/ui/build/tooling; re-verify fixes on gemini-4-neon high).
- Tier 5 Hard Escalation: Claude opus xhigh → Neon xhigh → Codex latest live xhigh.
- Latest-in-Family rule: always use the latest live version per family (`neonskill routing check` or `orca agent models --agent <id>`); never invoke superseded older versions (e.g. claude-opus-4-6, claude-opus-5-5, gpt-5.6-*, gemini-4-hydrogen).
- Keep BOTH Neon and Carbon out of Tiers 1–3. Reviewers must use a different provider or model than the builder. Exclude unlisted or unavailable models and providers. Stop if no eligible option remains.
- For every Orca worker-start, pass --agent, --model, and --effort explicitly. Use standalone Claude (`opus`/`sonnet`/`fable`/`haiku`) or Codex when Antigravity quota is exhausted.
```

### 1) Dọn repo & Khởi tạo (`neon-cleanup` → `neon-init`)
```text
/neon-cleanup Audit repo clutter and propose a 3-bucket cleanup plan before standardizing
```
```text
/neon-cleanup Meditate mode: run `neonskill gate meditate --repo .` first, apply the 4 lenses (Prune, Merge, Contradiction, Ratchet), and stop at the 3-bucket approval gate
```
```text
/neon-init Initialize (or audit and upgrade) AGENTS.md and DECISIONS.md for this repository
```

### 2) Nghiên cứu sâu & Discovery Map cho Epic mờ (`deep-research` + `neon-plan`)
```text
/neon-plan Start a Discovery Map (Fog of war) at docs/specs/YYYY-MM-DD-<slug>/MAP.md for <epic goal>. Keep "Plan, don't do" locked, gather external context if needed, and surface the sharpest Frontier items first.
```
```text
Read AGENTS.md, DECISIONS.md, and <MAP_PATH>. Clear the single top Frontier item now, record any locked choice in DECISIONS.md + 1-line pointer in MAP.md, and re-run the Sharpness Test.
```
```text
All Frontier/Blocked/Fog items in <MAP_PATH> are clear. Collapse <MAP_PATH> and DECISIONS.md into <SPEC_PATH> using neon-plan Steps 4-6 and stop for approval.
```

### 3) Lên kế hoạch 1 phiên (`neon-plan` + `/grill-me`)
```text
/neon-plan <feature or refactor goal> (run Scout first, Adaptive Grill before SPEC.md, and stop for approval)
```
*(Nếu bài toán lớn nhiều ngã rẽ trên Antigravity, chạy `/grill-me <topic>` trước hoặc cùng `/neon-plan`. `v2.11.2`: áp dụng **Early-Start Dependency Test** — chỉ bắt Slice B chờ Slice A nếu thiếu A sẽ gãy, không nối tiếp theo thói quen. `v2.13.0`: `Files Touched` bắt buộc gắn nhãn `` - `path/to/file` — Create|Modify|Delete `` và chạy tùy chọn Step `5.5` **Fresh-Eyes Spec Audit** (`SPEC_AUDIT.md`, mặc định BẬT cho `neon-teamwork`/`/swarm` hoặc domain rủi ro cao). `v2.17.0`: **Adaptive Grill bắt buộc** cho mọi feature/refactor — ghi dòng `Grill Status:` trong `<SPEC_PATH>`, worker chạy nền dừng trả `GRILL_QUESTIONS`; tối ưu scalar `< 60s` tự điều hướng sang `neon-eval` Autoresearch; đọc `docs/LESSONS.md` `≤ 4 KB / 25 dòng`.)*

### 4) Thực thi 1 Slice & `/goal` (`neon-slice`)
```text
Use neon-slice to execute Slice <N> from <SPEC_PATH> (verify with <TEST_CMD>, zero stubs, paste last 20+ lines of output).
```
```text
/goal Execute Slice <N> from <SPEC_PATH> with neon-slice: <TEST_CMD> passes and a new test covers the change.
```
*(v2.11.1: Incremental Red → Green từng test; assert qua public seams/hành vi UI; cấm tautological assertions. v2.13.0–v2.14.0: Pre-flight kiểm tra nhãn `Create|Modify|Delete` đối chiếu nhánh `<base>` — `Create` đã tồn tại trên `<base>` hoặc `Modify`/`Delete` thiếu → dừng báo lỗi.)*

### 5) Chạy Song song & Nhiều Milestone (`neon-teamwork` / `/swarm` / `/teamwork`)
```text
Use neon-teamwork to execute <SPEC_PATH> across disjoint slices (coordinator keeps 3-part briefs + summaries only, verify with <TEST_CMD>).
```
```text
/swarm Execute disjoint slices in <SPEC_PATH> (workers on Gemini Helium, @verifier on an eligible Tier 4 model different from the builder); verify with <TEST_CMD>.
```
```text
/teamwork <multi-milestone goal> — follow <SPEC_PATH> and AGENTS.md
```
*(v2.11.2: **Freeze What Passed** — khóa read-only/`MUST NOT TOUCH` các slice đã `PASS`, chỉ chạy lại slice đang fail.)*

### 6) Kiểm thử UI E2E tiết kiệm quota (`Helium · LOW`)
```text
Verify the <feature> UI flow at <URL> via e2e mcp, convert verified steps from test_lines into a deterministic regression test (0 LLM calls in CI), collect UI / E2E Trace, and run <TEST_CMD>.
```

### 7) Review độc lập ở thread mới (`Neon · HIGH` hoặc `Claude Opus` / Codex `sol`/`astra`/latest · `HIGH`)
```text
Use neon-review to audit the combined diff against <SPEC_PATH> and DECISIONS.md (open test files first, verify with <TEST_CMD>).
```
*(v2.11.1: audit test gây ảo giác an toàn — tautological assertions, mock nội bộ/private state, brittle DOM-shape UI → Severity 1–2. v2.13.0: file tracked bị xóa không có nhãn `Delete` trong `Files Touched` = Severity 2; nhãn `Create` là output dự kiến. v2.16.1: **Sibling-Bug Sweep** — spot-check `rg`/`grep` module anh em tìm cùng defect pattern, báo `file:line`. v2.17.0 / v3.0.1 / v3.1.2: `docs/LESSONS.md` luôn allowlisted (`≤ 4 KB / 25 dòng`, quá hạn gắn Sev 3); **Ratchet Graduation Rule** — **1st hit** phát `LESSON: <cue> -> <lesson> (evidence: ...)`, **2nd hit** (lặp rule trong `docs/LESSONS.md`/`AGENTS.md`) phát `RATCHET: <cue> -> <~1s check>; delete prose line` để `neon-fix`/`neon-ship` thay prose bằng check tự động; `neonskill gate spec` cảnh báo không chặn khi cue trùng hoặc thiếu `→`/evidence. v2.17.1: **Default Skeptical Posture** (`REJECT / NEEDS WORK` đến khi diff + test + `<TEST_CMD>` chứng minh `PASS`; *"0 issues / perfect"* là cờ đỏ) + **UI Finish-Gate (`PASS` / `HOLD`, anti-AI-slop 6 tiêu chí)** khi UI thay đổi.)*

### 8) Sửa lỗi, Brief Rewrite & `/boost` (`neon-fix`)
```text
Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against <SPEC_PATH> (test-first, never loosen tests, sibling-bug sweep via rg/grep, sync Files Touched with Create|Modify|Delete tags, verify with <TEST_CMD>).
```
**Mẫu Brief Rewrite 5 dòng (trước Round 2 hoặc Round 3):**
```text
FAILED: <test name or REVIEW.md finding #id at file:line>
EXPECTED: <target behavior from SPEC / test>
SAW: <exact observed error or wrong behavior>
FENCE: owns <paths>; MUST NOT TOUCH <off-limits + frozen PASS slices>; DONE WHEN <TEST_CMD passes>
DEAD ENDS: <ruled-out prior hypothesis / failed attempt>
```
**Khi kẹt (cùng `SAW` lặp lại 2 lần / oscillation / race condition):**
```text
/boost Fix finding #<id> at <file:line>; repro: <repro>; verify with <TEST_CMD>
```

### 9) Nén context & Bàn giao (`neon-handoff`)
```text
/compact Preserve goal, <SPEC_PATH>/<MAP_PATH>, owned paths, shared interfaces, test results, and next unfinished action
```
```text
Use neon-handoff to save current progress, file:line half-done items, blockers, and the next 3 commands into HANDOFF.md before /clear.
```

### 10) Đóng gói & Mở Draft PR (`neon-ship` / `neonskill gate`)
```text
neonskill gate spec --spec <SPEC_PATH> [--auto-archive]
neonskill gate archive-decisions [--max-bytes 15360] [--keep-entries 40] [--dry-run] [--json]
neonskill gate meditate [--repo .] [--strict] [--json]
neonskill gate diff --spec <SPEC_PATH>
neonskill gate ship --spec <SPEC_PATH>              # mặc định chỉ verify + in Draft PR body (--execute để push & tạo PR)
neonskill gate install-hooks [--force]              # tùy chọn cài .git/hooks/pre-push
neonskill run start --goal "<goal>" --driver direct # hoặc --driver orca
Use neon-ship to clean temporary files, update docs (README + 3-line CHANGELOG), verify <TEST_CMD>, and open a Draft PR.
```

### 11) Merge, Sync Local & Dọn Worktree Tự động (`neon-merge`, `v3.2.1`)
```text
Use neon-merge to merge this PR/branch into <base>, sync local checkout & tooling, and automatically clean up clean merged temporary worktrees and branches.
```
*(Direct path tự động dọn khi đủ 4 check an toàn và dán `git worktree list`; self-session worker phát `PENDING_WORKTREE_CLEANUP: id:<repoId>::<worktreePath>` để coordinator dọn ngay trước `orca bot item done`.)*

### 12) Opt-in AI Agent Harness & Autoresearch (`neon-eval`)
```text
/neon-eval Inspect this repo, time <TEST_CMD>, and propose suitable opt-in hooks / team / evals setup (ask before writing files).
```
```text
/neon-eval Start an opt-in Autoresearch Git Ratchet Loop on branch autoresearch/<tag> for <metric goal>: copy templates/autoresearch/{program.md,strategy.md,eval.py,ratchet.py,results.tsv}, ignore results.tsv/strategy.md/run.log/.eval.sha256, lock eval.py + ratchet.py (chmod 444) and run --init-lock --baseline --runs 5 for 1-sigma noise floor, run the 30s deliberate-fail smoke test (confirm exit 96 + auto-revert), then run up to 20 rounds (HIGH, <60s timeout, trace-driven via FAIL_TRACE + near_miss, 5-miss Bilevel Meta-Loop updating only untracked strategy.md, no /compact mid-loop; rotate via 15-line HANDOFF.md at R15-20 and run Blind @verifier + ../heldout check).
```

---

## 2. Bảng Xử Lý Sự Cố Thường Gặp (Troubleshooting)

| Triệu chứng / Sự cố | Nguyên nhân gốc | Cách xử lý ngay |
| :--- | :--- | :--- |
| **Vòng `fix` lặp đi lặp lại cùng một lỗi hoặc dao động giữa 2 cách sửa** | Gửi lại prompt cũ y hệt hoặc giả định thiết kế trong `<SPEC_PATH>` bị sai | 1) Áp dụng **Brief Rewrite 5 dòng** (`FAILED / EXPECTED / SAW / FENCE / DEAD ENDS`) trước Round 2/3.<br>2) Đụng **2-strike** (cùng `SAW` lặp lại 2 lần = ngừng học): dừng vá, kiểm tra lại `<SPEC_PATH>`, chạy `/boost Fix finding #<id> at <file:line>...`.<br>3) Quá **3 vòng**: dừng, chạy `neon-handoff` và quay lại `neon-plan`. |
| **Gần chạm 512K context hoặc hết quota 5 giờ / tuần** | Thread kéo dài, `DECISIONS.md`/`SPEC.md` phình to, nạp trùng `AGENTS.md` + `NEON.md`, hoặc bật thừa MCP/plugin | Giữ **Context & Token Budget Hygiene (`v2.15.1` / `v3.2.2`)**: `DECISIONS.md` khuyến nghị `≤ 15 KB / ≤ 60` dòng, **hard cap `20 KB`** (chạy `neonskill gate archive-decisions` hoặc `gate spec --auto-archive` để xoay vòng tất định 0-token sang `docs/decisions-archive/YYYY-MM.md`; `> 15 KB` chỉ đọc 60 dòng cuối + `rg`), `SPEC.md` khuyến nghị `≤ 25 KB` / **hard cap `40 KB`** (kiểm tra `wc -c` ở `neon-plan` + đọc theo slice khi `> 25 KB`), không nạp trùng `AGENTS.md` + `NEON.md`, và gỡ `neon-eval` plugin nếu không dùng (`--no-plugins`). Chạy `/compact` *(trừ vòng `neon-eval` Autoresearch `< 5m` cache TTL: xoay vòng bằng `HANDOFF.md` 15 dòng mỗi 15–20 vòng)* hoặc `neon-handoff` → `/clear`. Worker paused vì quota **không tự chạy tiếp** khi hồi (cần ping/đổi model). |
| **`neon-review` / `neon-ship` báo lỗi còn file rác hoặc file ngoài allowlist** | Tạo `*probe*`, `*debug*`, `*repro*` trong repo hoặc quên dọn `REVIEW.md` / `HANDOFF.md` / `.scratch/` | Chạy script dò tạm inline (`node -e` / `python3 -c`) hoặc trong `$TMPDIR`; đối chiếu **mọi** path đổi (commit + staged + unstaged + untracked; hoặc `node scripts/check-allowlist.mjs --spec <SPEC_PATH>` nếu repo có) với `Files Touched`, xóa file stray, và với file mà fix thật sự cần (kể cả file tracked bị xóa) thì thêm/cập nhật vào `Files Touched` đúng định dạng `` - `path/to/file` — Create|Modify|Delete `` + lý do trong `DECISIONS.md` ngay trong round `neon-fix` đó, trước khi `git add <explicit paths>`. |
| **`neon-merge` chặn merge hoặc lỗi xóa worktree / nhánh** | `<main_worktree>` đang có sửa đổi bẩn chồng lấn, hoặc truyền `--delete-branch` trên worktree `main`, hoặc chưa merge hết commit | Không bao giờ `git reset --hard` hay `git branch -D`. Kiểm tra `git -C <main_worktree> status`, dùng `git merge-tree --write-tree`, verify `merge-base --is-ancestor`, rồi dọn từ `<main_worktree>` (`orca worktree rm --worktree "id:..." --delete-branch` chỉ trên nhánh feature, **không** trên `main` và không tự xóa chính worker đang chạy). |
| **Claude Code không đọc `AGENTS.md` hoặc sợ đụng `~/.claude/skills/synced`** | Claude Code mặc định đọc `CLAUDE.md` | Tạo file `CLAUDE.md` đúng 1 dòng `@AGENTS.md`. Cài bằng `neonskill --claude` / `--target all` hoàn toàn không đụng `~/.claude/skills/synced/` hay `~/.claude/plugins/`. |
| **Codex CLI / App chưa thấy `neon-*` hoặc lo chạm `~/.codex/skills/.system/`** | Chưa đồng bộ target `codex` hoặc phiên Codex cũ chưa reload | Chạy `npx --yes github:thapld/neonskill#main --codex` (hoặc `--target all`) và mở session Codex mới. Codex tự đọc `AGENTS.md` ở gốc repo và gọi skill bằng `$neon-plan`, `$neon-slice`, ...; `.system/`, `config.toml`, `hooks.json`, `auth.json`, `plugins/` và SQLite luôn được giữ nguyên. |
| **Neon trên Antigravity tốn kém bất thường hoặc suy luận nông hơn kỳ vọng** | Antigravity app có thể mặc định Neon ở `medium`, hoặc `e2e mcp` chạy trực tiếp trong phiên `Neon · HIGH` | Chủ động chọn **`Neon · HIGH`** cho plan/review (tránh `XHIGH` 8.6x khi không cần); giao click-through `e2e mcp` cho **`Helium · LOW`**; tắt MCP dư thừa; kiểm tra `/usage`. |
| **Agent bị kẹt ở `Stop` hook hoặc không kích hoạt `neon-eval`** | Repo chưa bật `"neonEval": true` + `"stopHook": true` trong `team/harness.json`, chưa trust SHA-256 (`--trust-harness`), hoặc `Stop` hook chạy cho suite `> 15s` | Cài plugin với `--with-eval-plugin`; đặt `"neonEval": true` + `"stopHook": false` cho suite nặng, hoặc chạy `neonskill --trust-harness .` cho unit test `< 15s`; tắt toàn cục bằng `--without-eval-plugin` hoặc `agy plugin disable neon-eval`. |
| **`Unknown model ID: gemini-4-neon` (hoặc `providerRejected` khi spawn worker Orca / T3 Code)** | Tài khoản không có `gemini-4-neon` hoặc skill/prompt hardcode model ngoài `available ∩ allowed` | Kiểm tra `orchestrator_capabilities` (T3) hoặc **`neonskill routing check`** / `ORCA agent installed --json` (Orca) và khai báo `Allowed Models` trong `AGENTS.md`. Trên Orca, chạy `orca orchestration worker-release --dispatch <id>` + dọn worktree dư rồi retry **1 lần** sang lựa chọn tiếp theo trong `available ∩ allowed` (`--agent claude --model opus`, `--agent codex` live mới nhất, hoặc `--agent antigravity --model gemini-helium --effort high`); dừng hỏi nếu giao rỗng. |
| **`npx github:thapld/neonskill --update` vẫn chạy bản cũ** | `npx` giữ cache bản tải trước đó | Chạy `npx --yes github:thapld/neonskill#main --update` (hoặc `npx --ignore-existing github:thapld/neonskill#main --update`) rồi xác nhận bằng `--check`. |
| **Muốn bỏ qua cài `agy-fast` hoặc `ripgrep` khi cài Antigravity global (`v3.2.5`)** | Môi trường offline, CI, hoặc đã có công cụ tìm kiếm riêng | Antigravity global tự cài kèm `agy-fast` (`v0.4.1`, compact) + `ripgrep` (`rg`) theo cơ chế soft-fail & idempotent (không chạy với `--project`). Bỏ qua từng phần hoặc toàn bộ bằng `--no-agy-fast`, `--no-ripgrep`, `--no-accelerators`, hoặc `NEONSKILL_NO_ACCELERATORS=1`. |
| **Muốn kiểm tra drift hoặc cập nhật đồng bộ `neonskill` + `agy-fast` + `ripgrep` (`v3.2.5`)** | Có bản mới của `neonskill` hoặc công cụ đi kèm | Chạy `neonskill update --check --json` (chỉ đọc) rồi `neonskill update --dry-run` / `neonskill update` (hoặc alias `neon-update`, skill `/neon-update`); `agy-fast` luôn giữ nguyên `compact`, `swarm-rules: off`, `auto-update: off` và `neon-eval` giữ `0/1 plugins`. |
