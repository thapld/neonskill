# neonskill

Bộ **11 skill `neon-*`** + agent **`@verifier`** (`agents/verifier.md`) + plugin **`neon-eval`** (`plugins/neon-eval/`) chuẩn hóa quy trình phát triển phần mềm cho **Gemini 4 Neon** và **Gemini 4 Hydrogen** trên **Antigravity**, **T3 Code**, **Orca** (`orca-cli` + `orchestration`) và **Claude Code** (`~/.claude`), tích hợp đầy đủ với các lệnh native (`/grill-me`, `/goal`, `/boost`, `/swarm`, `/teamwork`, `/learn`, `/automation`).

---

## Điểm mới nổi bật ở v2.8.1, v2.8.0, v2.7.x & v2.6.x

`v2.8.1` áp dụng 2 tối ưu hóa điều phối đa tác nhân gọn nhẹ (chắt lọc từ Google Cloud / Gemini 4 Neon blueprint) mà không làm phình skill hay `AGENTS.md`:
- **Brief Rewrite ("Prompt Enhancer") giữa các vòng sửa lỗi (`neon-fix`, `neon-teamwork`, `neon-slice`)**: *"Rewrite the brief between rounds — rerunning the same prompt pays twice for the same mistake."* Trước Round 2 hoặc Round 3, coordinator/fixer viết lại brief hẹp hơn chỉ gồm: (1) finding Severity 1–2 còn lại kèm `file:line`, (2) đoạn repro / lỗi `<TEST_CMD>` cụ thể, (3) giả thuyết/cách làm vừa thất bại đã loại trừ, và (4) ranh giới `MUST NOT TOUCH` & `DONE WHEN` — gọn inline (chỉ nhờ `Hydrogen` tóm tắt khi log lỗi đa file quá dài), giữ nguyên 2-strike `/boost` và hard cap 3 vòng.
- **Anti-Tool-Bloat & Focused Toolsets (`neon-teamwork`, `neon-plan`, `neon-init`)**: giữ coordinator tập trung vào `plan + 3-part briefs (owns, MUST NOT TOUCH, DONE WHEN) + concise summaries` (không dán log thô hay file thừa), và giữ bộ tool/MCP tinh gọn theo từng vai trò/project (chỉ bật `e2e` MCP khi cần live browser check, thiết kế custom/MCP tool với schema gọn `< 5` tham số để tránh suy giảm độ chính xác chọn tool, độ trễ và chi phí token).

`v2.8.0` bổ sung chế độ tiền-spec tùy chọn **Discovery Map (`Fog of war`)** vào `neon-plan` ([skills/neon-plan/references/discovery-map.md](skills/neon-plan/references/discovery-map.md)) — giữ nguyên fast path 1 phiên cho 80–90% tác vụ, chỉ bật khi bài toán cần khám phá nhiều phiên trước khi chốt `SPEC.md`:
- **Low-res Index Map (`MAP.md`) + `Fog of war`**: đặt tại `docs/specs/<YYYY-MM-DD-slug>/MAP.md` (hoặc `.scratch/specs/<YYYY-MM-DD-slug>/MAP.md`) với 7 mục chuẩn (`Destination` giới hạn 1 epic/milestone, `Notes` khóa cứng **"Plan, don't do"**, `Decisions so far` chỉ lưu 1 dòng + pointer tới `DECISIONS.md`/evidence, `Frontier` gắn nhãn `[grilling]`/`[research]`/`[prototype]`/`[task]`, `Blocked`, `Not yet specified (Fog of war)` cấm chẻ trước thành task suy đoán, và `Out of scope`).
- **Multi-session "Clear the Fog" Loop + Orca Items tùy chọn**: dọn 1 mục `Frontier` mỗi phiên (cho phép `[research]` song song read-only/branch nháp không PR, `[prototype]` throwaway trước khi khóa quyết định, và `[task]` chỉ dành cho manual decision-unblocker), hỗ trợ tùy chọn `orca bot item` cho cổng hỏi HITL `[grilling]` (1–4 lựa chọn gọn), và gộp `MAP.md` + `DECISIONS.md` thành `SPEC.md` khi sương mù đã tan.
- **Phối hợp sạch `deep-research` → `MAP.md` → `SPEC.md` & đồng bộ hygiene**: `neon-handoff`, `neon-cleanup` và `neon-ship` nhận diện sạch `MAP.md` trong `docs/specs/<slug>/` và `.scratch/specs/<slug>/`.

`v2.7.1` bổ sung hỗ trợ hạng nhất cho **Claude Code (`~/.claude`)**:
- Thêm target **`claude`** (cờ `--claude` hoặc `--target claude` / `--target claude-code`) cài 11 skill `neon-*` vào `~/.claude/skills/` và `@verifier` vào `~/.claude/agents/verifier.md` (giữ `plugins/neon-eval` riêng cho Antigravity/Project `.agents/plugins`, không chạm tới `~/.claude/plugins/` hay các thư mục sẵn có như `~/.claude/skills/synced/`).
- `--target all` đồng bộ cùng lúc cả **3 đích toàn cục**: Antigravity (`~/.gemini/config`), Orca (`~/.agents`) và Claude Code (`~/.claude`); `--check` và `--update` tự nhận diện luôn `~/.claude`.

`v2.7.0` bổ sung skill thứ 11 **`neon-merge`** khép kín vòng đời hậu `neon-ship` một cách an toàn:
- **Pre-flight & Dirty Target-Worktree Guard**: kiểm tra `git worktree list`, `REVIEW.md` (dừng nếu còn finding Severity 1–2), trạng thái PR (`gh pr view`) và kiểm tra `git -C <main_worktree> status` trước khi merge/pull — **STOP & hỏi** nếu checkout chính đang có sửa đổi chồng lấn, dùng `git merge-tree --write-tree` kiểm tra không xung đột trước khi chạm vào `<main_worktree>`.
- **Merge linh hoạt (GitHub PR hoặc Local Git) + Sync Local**: hỗ trợ `gh pr merge` (không dùng `--delete-branch` khi worktree khác đang giữ nhánh) hoặc `git merge --ff-only`/`--no-edit`, đồng bộ lại checkout chính, tooling/skills cục bộ (ví dụ `node bin/cli.mjs --update --target all && --check` hoặc `--update --project .`), và lockfile/build khi có thay đổi.
- **Dọn Worktree & Branch an toàn**: chỉ chạy từ `<main_worktree>`, xác nhận `merge-base --is-ancestor` trước khi xóa (không bao giờ force-delete `-D`/`--force` code chưa merge), hỗ trợ cả **Orca** (`worker-release` + `orca worktree rm --worktree "id:..." --delete-branch`, không bao giờ gắn `--delete-branch` trên worktree `<base>`/`main`) lẫn **Git / T3 Code** (`worktree remove`, `branch -d`, `worktree prune`).

`v2.6.3` tinh chỉnh trải nghiệm chuyển bước và chi phí review UI/E2E:
- **Ready-to-paste `Next Prompts`** (`neon-slice`, `neon-teamwork`, `neon-fix`): tự sinh sẵn các prompt điền đầy đủ `<SPEC_PATH>` và `<TEST_CMD>` ở cuối lượt — gồm prompt chạy `e2e mcp` UI walk-through trên **`Hydrogen · medium`** (nếu UI đổi), slice kế tiếp / `/goal`, `neon-review` ở thread **`Neon · HIGH`** mới, `/boost` hoặc `neon-handoff` + `neon-plan` khi chạm ngưỡng, và `neon-fix` / `neon-ship`.
- **UI/E2E Cost-Optimization Rule** (`neon-review`, `@verifier`): chạy test CLI xác định trước (`0` MCP LLM turns); khi review cần interactive `e2e mcp` / browser walk-through, ủy quyền click-through và thu thập `test_lines` / **`UI / E2E Trace`** + screenshot cho subagent/worker rẻ (`Hydrogen · medium` / `flash`) thay vì đốt full context `Neon · HIGH` ($3/$15 + high thinking).

`v2.6.2` bổ sung 2 pattern kiểm thử UI thực chiến (từ `e2e-inc/e2e`) nhưng giữ `neonskill` trung lập, không khóa cứng vào một test runner nào:
- **Promote Ad-hoc → Deterministic UI Regression Test** (`neon-slice`): sau khi xác minh luồng UI qua browser/device MCP/CLI (`e2e mcp`, Playwright, `chrome-devtools`, `orca-cli`), bắt buộc chuyển thành E2E test xác định đã commit (**0 LLM call trong CI**, không dùng click-through một lần hay `agent.assert` chưa cache làm release gate; dùng fixture/env cho credential).
- **`UI / E2E Trace` Summary** (`neon-review`, `@verifier`): mỗi khi chạy hoặc fail UI/E2E check, xuất tóm tắt chuẩn (tham chiếu `trace.md` nếu có): failing step/line, console errors (tách lỗi thật khỏi nhiễu `/favicon.ico`), failed network requests (`4xx`/`5xx`), và đường dẫn screenshot lỗi.
- **Tích hợp tùy chọn `e2e mcp` cho Web/Android/iOS** (`neon-init`, `neon-eval`): gợi ý `e2e mcp` (`E2E_TELEMETRY_DISABLED=1`, lưu ý giới hạn `<canvas>`/WebGL) cùng `verify-<app>` per-project skills & `--strict-cache` replay trong harness kiểm thử UI opt-in.

`v2.6.1` đóng gói sẵn **`neon-eval` Antigravity Plugin** (`plugins/neon-eval/`) để `bin/cli.mjs` và `install.sh` tự động cài/cập nhật vào `~/.gemini/config/plugins/neon-eval` (và `<project>/.agents/plugins/neon-eval` với `--project`, trừ khi truyền `--no-plugins`):
- **Ngủ đông 100% (`{}`) trên mọi repo thường**: nếu repo không có thư mục `team/`, cả 3 hook (`SessionStart`, `PostToolUse`, `Stop`) trả `{}` ngay lập tức và **không tạo bất kỳ file nào**.
- **Tự bật theo mức opt-in của từng repo**:
  - Thêm `team/` (`team/lessons.md`) → tự kích hoạt `SessionStart` (`inject_lessons.py`) + `PostToolUse` (`log_failures.py`).
  - Thêm `team/harness.json` (`{"fastTestCmd": "...", "stopHook": true}`) → kích hoạt thêm `Stop` guard (`no_done_while_red.py`).
- **Tắt/bật toàn cục giữ qua mọi lần update**: dùng `agy plugin disable neon-eval` / `agy plugin enable neon-eval` (Antigravity lưu trong `config.json`), và bộ template `.agents/hooks.json` trong `skills/neon-eval/templates/hooks/` vẫn giữ nguyên cho các team muốn commit hook cục bộ vào repo.

`v2.6.0` chia rõ làm **2 lớp** để giữ workflow hàng ngày gọn nhẹ nhưng vẫn sẵn sàng cho các đội làm **AI agent products**:

1. **Layer 1 — Nâng cấp gọn nhẹ cho workflow hàng ngày**:
   - **Scout Phase 0 (`Hydrogen · low` / `flash`)** trong `neon-plan` & `neon-teamwork`: tìm kiếm diện rộng trước khi nạp vào `Neon · HIGH`, chỉ trả về `path:line` và đoạn trích ngắn.
   - **Antigravity App Quirks** trong `neon-plan` & `neon-teamwork`: chọn rõ **HIGH** cho Neon khi lập kế hoạch/review (vì mặc định app có thể là `medium`), thêm *"Verify the final result yourself before reporting done."* khi chạy Orchestrator đơn luồng trên Hydrogen, kiểm tra `/usage` trước wave lớn, gom tool result nhỏ (tránh `< ~2,050`-token tail re-billing), không cắt lịch sử sớm (giữ 95% implicit caching), và nhớ worker bị dừng vì quota sẽ không tự chạy tiếp khi quota hồi.
   - **Gemini 4 Neon API & Security Note** trong `neon-init`: khi app gọi Gemini API trực tiếp, đặt `max_output_tokens >= 65536`, dùng `background=True` + HTTP timeout `>= 15m` cho output `>64K`, chỉ gắn `thoughtSignature` ở `functionCall` song song đầu tiên, và cảnh giác các repo giả mạo *"free unlimited Neon API"* hay PDF *"Google Swarm Blueprint"*.
   - **`LESSON:` & `Untouched & Why`** trong `neon-review`, `@verifier` và `neon-ship`: gắn 1 dòng `LESSON: <mechanism>` khi `REJECT` để `/learn` hoặc `@scribe` lưu bài học sạch sẽ, đồng thời giải thích phần cố tình không đụng (`Untouched & Why` / `What I didn't touch & why`) trong `REVIEW.md` và Draft PR.
2. **Layer 2 — Skill opt-in `neon-eval` (Skill thứ 10)**:
   - Dành riêng cho **AI agent products**, workflow lặp lại nhiều bước, hoặc repo muốn có **lifecycle hooks** (`.agents/hooks.json`), **reflective memory** (`team/lessons.md`, `team/failures.jsonl`), **tool trajectory logging**, và **golden A/B evals** (`evals/golden/*.md` + `evals/run_golden.py`) + **weekly tuning loop** (`critic`, `scribe`, `grader`).
   - **Hoàn toàn opt-in**: không tự đổ `team/`, `evals/`, hay `hooks.json` vào các repo app thông thường trừ khi bạn gọi `/neon-eval` hoặc yêu cầu thiết lập.

---

## Tổng quan quy trình

```text
[neon-cleanup] ──▶ neon-init ──▶ neon-plan (Scout + Adaptive Grill / /grill-me + Mode Routing)
                                     │
                         ┌───────────┼───────────────────┐
                         ▼           ▼                   ▼
                    neon-slice   neon-teamwork      /teamwork
                   (+ /goal)     (swarm / T3 Code    (dự án nhiều
                         │        / Orca workers)     milestone)
                         └───────────┬───────────────────┘
                                     ▼
                                neon-review  ◀──┐
                                     │          │ (tối đa 3 vòng;
                          ┌──────────┴────┐     │  2-strike check SPEC + /boost)
                          ▼ (0 sev 1-2)   ▼     │
                      neon-ship       neon-fix ─┘
                          │
                          ▼ (PR / checks sẵn sàng)
                      neon-merge (merge PR/local · sync local · dọn worktree)
                          │
                          ▼ (tùy chọn cho AI agent / eval repos)
                      neon-eval (hooks · team/lessons.md · golden A/B loop)

  * Gần chạm 512K context / limit 5h: /compact hoặc neon-handoff
```

## Cài đặt nhanh không cần clone (`npx`)

> Yêu cầu Node.js `>= 18`. Không phụ thuộc thư viện ngoài.

### 1. Cài toàn cục cho Antigravity / T3 Code
```bash
npx github:thapld/neonskill
```
Hoặc dùng URL `git+https`:
```bash
npx git+https://github.com/thapld/neonskill.git --global
```
*(Cài toàn bộ 11 skill vào `~/.gemini/config/skills/neon-*`, `@verifier` vào `~/.gemini/config/agents/verifier.md`, và plugin `neon-eval` vào `~/.gemini/config/plugins/neon-eval/`.)*

### 2. Cài cho Orca (`~/.agents`), Claude Code (`~/.claude`), hoặc cả 3 đích toàn cục
```bash
npx github:thapld/neonskill --orca       # Orca / Universal (~/.agents/{skills,agents})
npx github:thapld/neonskill --claude     # Claude Code (~/.claude/{skills,agents}) — hoặc --target claude
```
Hoặc cài/đồng bộ cả **3 đích toàn cục** (Antigravity `~/.gemini/config`, Orca `~/.agents`, và Claude Code `~/.claude`) cùng lúc:
```bash
npx github:thapld/neonskill --target all
```
*(Cài an toàn, không chạm vào các skill/thư mục sẵn có của người dùng như `~/.claude/skills/synced/` hay `~/.claude/plugins/`: `--orca` ghi vào `~/.agents/{skills,agents}`, `--claude` ghi vào `~/.claude/{skills,agents}`, còn `--target all` đồng bộ cả `~/.gemini/config/...`, `~/.agents/...` và `~/.claude/...`.)*

> **Mẹo dùng với Claude Code (`CLAUDE.md`):** Claude Code đọc `CLAUDE.md` theo mặc định thay vì `AGENTS.md`. Với project đã chuẩn hóa `AGENTS.md` (qua `neon-init`), bạn có thể giữ một file `CLAUDE.md` chỉ 1 dòng chứa `@AGENTS.md` để Claude Code tự nạp chung rule mà không bị trùng lặp.

### 3. Cài riêng vào một project hiện tại (Antigravity, T3 Code & Orca đều tự nhận)
```bash
npx github:thapld/neonskill --project
```
Hoặc chỉ định đường dẫn repo (hỗ trợ cả `--project <dir>` lẫn `--project=<dir>`):
```bash
npx github:thapld/neonskill --project /duong/dan/toi/repo
```
*(Cài vào `<repo>/.agents/skills/neon-*`, `<repo>/.agents/agents/verifier.md` và `<repo>/.agents/plugins/neon-eval/` trừ khi truyền `--no-plugins`.)*

### 4. Các tùy chọn `npx` khác
```bash
npx github:thapld/neonskill --list                             # Liệt kê 11 skill, agent & plugin đi kèm
npx github:thapld/neonskill --only=neon-init,neon-plan         # Chỉ cài/gỡ vài skill cụ thể (không đụng verifier.md/plugins)
npx github:thapld/neonskill --no-agents                        # Bỏ qua agents/verifier.md khi cài/gỡ
npx github:thapld/neonskill --no-plugins                       # Bỏ qua plugins (neon-eval) khi cài/gỡ
npx github:thapld/neonskill --dry-run --target all             # Xem trước đường dẫn cài/gỡ, không ghi file
npx github:thapld/neonskill --uninstall --target all           # Gỡ các skill neon-*, verifier.md và plugin đã cài
npx github:thapld/neonskill --uninstall --project              # Gỡ các skill neon-*, verifier.md và plugin khỏi project hiện tại
```

### 5. Cách cài bằng `install.sh` (nếu bạn clone repo)
```bash
git clone https://github.com/thapld/neonskill.git
cd neonskill
./install.sh --global                  # hoặc --orca | --claude | --target all | --project /path/to/repo
./install.sh --symlink --global        # symlink cả neon-*, verifier.md và plugins/neon-eval để phát triển local
./install.sh --uninstall --target all  # hỗ trợ --no-agents, --no-plugins và --dry-run
```

## Cập nhật (`--update`) & Kiểm tra phiên bản (`--check`)

Mỗi lần cài hoặc cập nhật, `neonskill` tự ghi file metadata ẩn `.neonskill.json` (lưu `version`, danh sách `skills`, `agents`, `plugins`, `updatedAt`) vào từng thư mục đích để theo dõi phiên bản và tự nhận diện khi nâng cấp.

### Bằng `npx` (tự động nhận diện toàn bộ vị trí đã cài)
```bash
# Kiểm tra phiên bản đã cài so với bản đóng gói & upstream main (chỉ đọc, tự fallback nếu offline)
npx --yes github:thapld/neonskill#main --check

# Tự động dò và cập nhật mọi nơi đã cài (~/.gemini/config, ~/.agents, ~/.claude, ./.agents)
npx --yes github:thapld/neonskill#main --update
```
> **Lưu ý cache `npx`:** `npx` có thể giữ bản cũ trong cache cục bộ; hãy thêm `#main` và `--yes` (hoặc `npx --ignore-existing github:thapld/neonskill#main --update`) để luôn kéo bản mới nhất từ `main`. Bạn cũng có thể giới hạn đích cập nhật bằng `--target all`, `--orca`, `--claude` (`--target claude`), hoặc `--project [dir]` (hỗ trợ cả positional `update` / `check`).

### Bằng `./install.sh` (từ repo clone local)
```bash
./install.sh --check              # Kiểm tra phiên bản trong .neonskill.json so với package.json local
./install.sh --update             # Tự chạy git pull --ff-only (nếu repo sạch) rồi cập nhật các đích đã cài
./install.sh --update --no-pull   # Cập nhật từ bản local mà không chạy git pull (offline hoặc clone đang sửa dở)
```
> Nếu thư mục đích đang dùng `--symlink`, `./install.sh --update` sẽ tự giữ nguyên symlink (dùng `--copy` nếu muốn chuyển sang bản copy).

> **Nâng cấp `AGENTS.md` trong repo cũ:** Sau khi cập nhật skill, chạy lại `/neon-init` trong repo bất kỳ — `neon-init` sẽ tự audit `AGENTS.md` hiện có theo chuẩn mới nhất (kiểm tra **Test & Scratch Hygiene**, **Autonomy Gates**, **Prompt Injection Defense**, **Tool & Isolation Hygiene**, **Gemini 4 Neon API & Security note**, và lọc timestamp/TODO gây mất implicit caching) rồi đề xuất diff tối thiểu mà không ghi đè rule riêng của repo.

---

## Danh sách 11 Skill + `@verifier`

| Skill | Vai trò | Model & Thinking khuyến nghị |
| :--- | :--- | :--- |
| `neon-cleanup` | Audit read-only rác agent/tài liệu rải rác/test lạc chỗ, lập plan 3 nhóm chờ duyệt và chuẩn hóa vệ sinh trước `neon-init` | Gemini 4 Neon · `HIGH` |
| `neon-init` | Khởi tạo `AGENTS.md` (tĩnh, auto-load), `DECISIONS.md`, API/security hygiene & gợi ý `.gitignore` | Gemini 4 Neon · `HIGH` |
| `neon-plan` | Scout Phase 0, `10-line Codebase Map`, **Adaptive Grill**, tùy chọn **Discovery Map (`Fog of war`)** trước khi viết `SPEC.md` | Gemini 4 Neon · `HIGH` |
| `neon-slice` | Thực thi 1 slice trong worktree: Zero-Stub, cấm nới test, hỗ trợ Orca status/browser, gợi ý `/goal` & `/boost` | Gemini 4 Hydrogen · `MEDIUM`/`HIGH` |
| `neon-teamwork` | Chọn đúng engine: `/teamwork`, native `swarm`, **Orca `orchestration`**, hoặc T3 Code `delegate_task` + 3-part briefs & Focused Toolsets | Coordinator: Neon `HIGH` · Workers: Hydrogen |
| `neon-review` | Mở file test đầu tiên, kiểm tra diff đã commit + chưa commit, dán ≥ 20 dòng cuối `<TEST_CMD>`, xuất `Untouched & Why` + `LESSON:` | Gemini 4 Neon · `HIGH` (nâng `XHIGH` nếu fail/rủi ro cao) |
| `neon-fix` | Sửa lỗi severity 1–2 test-first, **Brief Rewrite** giữa các vòng, 2-strike plan-check + `/boost` và hard cap 3 vòng | Gemini 4 Hydrogen · `MEDIUM`/`HIGH` |
| `neon-ship` | Lọc file tạm, chốt docs, mở Draft PR (`Merge-Danger Call` + `What I didn't touch & why`), tự link PR & gợi ý `IMPROVE` (`LESSON:` / `/learn`) | Gemini 4 Hydrogen · `LOW`/`MEDIUM` |
| `neon-merge` | Kiểm tra pre-flight & bảo vệ worktree đích bẩn, merge PR hoặc nhánh local vào `<base>`, sync local checkout/tooling & dọn worktree/nhánh an toàn | Gemini 4 Hydrogen · `LOW`/`MEDIUM` (hoặc Neon · `LOW` nếu có conflict/check) |
| `neon-handoff` | Lưu trạng thái & blockers vào `HANDOFF.md`, hoặc hướng dẫn Orca full handoff | Main thread / Coordinator |
| `neon-eval` *(opt-in)* | Thiết lập `.agents/hooks.json`, reflective memory (`team/lessons.md`), tool trajectory log & golden A/B evals + weekly tuning | Gemini 4 Neon · `HIGH` |
| `@verifier` (`agents/verifier.md`) | Subagent read-only cho `/swarm`: mở file test đầu tiên, đối chiếu `file:line`, chạy `<TEST_CMD>`, xuất `Untouched & Why` + `LESSON:` trước khi `PASS`/`REJECT` | Context mới (`workspace: "inherit"`, khác model worker) |

---

## Hướng dẫn sử dụng trong Project & trên Orca

### Bước 1: Dọn dẹp (nếu cần) & Khởi tạo repo (`neon-cleanup` → `neon-init`)
*Nếu repo cũ đang bừa bộn rác agent, tài liệu `PLAN`/`NOTES` rải rác hoặc nhiều file steering chồng chéo (`GEMINI.md`, `CLAUDE.md`, `.cursorrules`...), chạy `/neon-cleanup` trước để audit read-only và dọn sạch có kiểm soát:*
```text
/neon-cleanup Audit rác và đề xuất kế hoạch dọn repo trước khi chuẩn hóa
```
*Sau đó khởi tạo cấu hình chuẩn cho repo:*
```text
/neon-init Thiết lập AGENTS.md và DECISIONS.md cho repo này
```
Tự dò stack và lệnh test/lint/typecheck, tạo `AGENTS.md` tĩnh (được Antigravity, T3 Code và các agent trong Orca tự nạp) + `DECISIONS.md`. Nếu app code gọi Gemini API trực tiếp, `neon-init` kèm sẵn ghi chú an toàn (`max_output_tokens >= 65536`, `background=True` + timeout `>= 15m` cho output `>64K`, `thoughtSignature` chỉ ở `functionCall` đầu tiên).

### Bước 2: Lên kế hoạch & Grill Me (`neon-plan` + `/grill-me`)
```text
/neon-plan Thêm tính năng giới hạn tốc độ API theo gói người dùng
```
1. Dùng **Scout** (`Hydrogen · low` hoặc `flash`) tìm kiếm diện rộng chỉ trả về `path:line` + đoạn trích ngắn, rồi `Neon · HIGH` đọc `AGENTS.md`, `DECISIONS.md`, code trọng tâm → xuất **Codebase Map (≤10 dòng)** + **Top 3 file rủi ro nhất (`path:line`)**.
2. **Adaptive Grill Gate**: hỏi ngược lại bạn (có `(Recommended)` đứng đầu) trước khi viết spec. Với bài toán lớn/nhiều ngã rẽ, bạn có thể chạy thẳng `/grill-me` trước hoặc cùng `/plan`; nếu ẩn số trải qua nhiều phiên, thiếu tài liệu/dữ liệu hoặc cần `prototype` UX trước khi chốt, bật chế độ **Discovery Map (`MAP.md`, `Fog of war`)** theo [skills/neon-plan/references/discovery-map.md](skills/neon-plan/references/discovery-map.md) (hỗ trợ tùy chọn `deep-research` và `orca bot item`) rồi mới gộp sang `SPEC.md`.
3. Lưu quyết định vào `DECISIONS.md`, chọn mode chạy (có **Antigravity App Quirks** & kiểm tra `/usage`), xuất spec tại **`docs/specs/<YYYY-MM-DD-slug>/SPEC.md`** (hoặc **`.scratch/specs/<YYYY-MM-DD-slug>/SPEC.md`** nếu repo không commit spec, tránh đè nhau ở root; mặc định vertical slice; dùng **Expand → Migrate → Contract** cho refactor rộng; kèm sẵn **Command Runbook**) và **dừng chờ bạn duyệt**.

### Bước 3: Phối hợp theo từng môi trường (Antigravity / T3 Code / Orca)

| Tình huống | Antigravity / T3 Code | Trên **Orca** |
| :--- | :--- | :--- |
| 1 việc phụ đơn lẻ | `invoke_subagent` | `orca agent launch` / subagent |
| 1 slice gọn chạy tuần tự | `Dùng neon-slice thực hiện Slice 1` | `neon-slice` (+ `orca ports`, `orca worktree set --comment`) |
| 1 slice dài cần bằng chứng pass | `/goal Dùng neon-slice thực hiện Slice 1...` | Dùng `neon-slice` hoặc `orca orchestration` supervised |
| Bug khó / fail lặp 2 lần | `/boost Fix <bug> tại <file:line>...` | `neon-fix` 2-strike circuit breaker / escalate |
| Song song nhiều file (shared board) | Native `swarm` / `/swarm <task>` | `neon-teamwork` (**Orca Orchestration Mode**) |
| Song song tách worktree độc lập | `neon-teamwork` (`delegate_task` worktrees) | `neon-teamwork` (`orca orchestration worker-start --worktree new-child`) |
| Bàn giao một chiều sang agent khác | — | `neon-handoff` → `orca worktree create --no-parent --agent ...` |
| Dự án dài nhiều milestone | `/teamwork <goal>` | `neon-teamwork` (`run-create` + `task-create` DAG) |

### Bước 4: Review, Sửa lỗi & Ship (`neon-review` → `neon-fix` → `neon-ship`)
* `neon-review` tự dò `<SPEC_PATH>`, mở **file test đầu tiên** (bắt lỗi nới lỏng/skip test), audit cả thay đổi đã commit lẫn chưa commit, chạy `<TEST_CMD>` (ưu tiên unit test logic thuần trước browser và tách nhiễu 404 `/favicon.ico` khỏi lỗi thật) và (nếu được bật trong `<SPEC_PATH>`) kiểm tra browser (`preview_*` / `/browser`, `e2e mcp`, Playwright, `chrome-devtools`, hoặc `orca-cli` `snapshot`/`screenshot`); xuất kết quả ra chat + **`REVIEW.md`** (untracked, kèm `<SPEC_PATH>`, bảng coverage, **`UI / E2E Trace`** khi chạy/fail UI E2E, **`Untouched & Why`**, output lệnh, các finding đánh số và dòng **`LESSON:`** khi `REJECT`).
* `neon-fix` tự đọc các finding severity 1–2 từ **`REVIEW.md`** (khi không dán thẳng trong chat), sửa theo kiểu test-first (2-strike kiểm tra lại `<SPEC_PATH>` + gợi ý `/boost`, tối đa 3 vòng) và nhắc chạy lại `neon-review` ở thread mới để ghi đè `REVIEW.md`.
* `neon-ship` loại bỏ file tạm (**`HANDOFF.md`**, **`REVIEW.md`**, **`.scratch/`**, và `SPEC.md` cũ ở root nếu không track), giữ lại `docs/specs/<slug>/SPEC.md` nếu repo chủ đích lưu spec, cập nhật `README.md` + 3-line `CHANGELOG.md`, mở Draft PR (kèm **Merge-Danger Call**, **`What I didn't touch & why`**, test output, tránh heredoc `<<` / `<<<` bằng `--body-file`), tự gắn PR vào thread T3 Code hoặc Orca worktree (`orca worktree set --pr` / `orca reference add`), sau đó gợi ý `IMPROVE` (ưu tiên deterministic check, thu hoạch `LESSON:` / `team/failures.jsonl` hoặc chạy `/learn`) và `ITERATE`.

### Bước 5: Merge, Sync Local & Dọn Worktree (`neon-merge`)
Sau khi `neon-ship` hoàn tất và PR/nhánh đã xanh toàn bộ check, dùng `neon-merge` để khép kín vòng đời (an toàn cho cả GitHub PR lẫn merge git cục bộ, bảo vệ checkout chính khỏi bị ghi đè):
```text
/neon-merge Merge PR/nhánh hiện tại vào main, đồng bộ checkout chính + tooling local và dọn sạch worktree tạm
```
Hoặc với merge git cục bộ không dùng PR:
```text
Dùng neon-merge để merge nhánh này vào main (fast-forward nếu được), chạy test kiểm chứng, đồng bộ local và gỡ worktree/nhánh đã merge
```
1. **Pre-flight & Dirty Target Guard**: kiểm tra `git worktree list`, `REVIEW.md` (dừng ngay nếu còn finding Severity 1–2), `gh pr view` (nếu có PR) và `git -C <main_worktree> status --untracked-files=all`. Nếu `<main_worktree>` đang có sửa đổi chưa commit **chồng lấn** file trong nhánh sắp merge, skill sẽ **dừng lại hỏi** (không bao giờ `git reset --hard`); nếu không chồng lấn, dùng `git merge-tree --write-tree` kiểm chứng merge sạch xung đột trước.
2. **Merge (GitHub PR hoặc Local Git)**: dọn file tạm (`REVIEW.md`, `HANDOFF.md`, `.scratch/`), chạy `gh pr merge` (bỏ `--delete-branch` khi worktree khác đang giữ nhánh) rồi `pull --ff-only` về `<main_worktree>`, hoặc merge cục bộ (`--ff-only` / `--no-edit` + chạy lại `<TEST_CMD>` nếu non-FF) và chỉ push `<base>` khi được duyệt.
3. **Sync Local Checkout & Tooling**: xác nhận `<main_worktree>` đang ở commit mới nhất, đồng bộ công cụ/skill cục bộ nếu repo có lệnh sync trong `AGENTS.md` (như `node bin/cli.mjs --update --target all && node bin/cli.mjs --check`, hoặc `--update --project .` khi có `.agents/skills/.neonskill.json`), và cài/build lại nếu lockfile/manifest thay đổi.
4. **Dọn Worktree & Nhánh an toàn**: chạy từ `<main_worktree>`, kiểm tra `merge-base --is-ancestor <branch> <base>` trước khi xóa (không bao giờ force-delete `-D`/`--force` commit chưa merge), dùng `orca orchestration worker-release` + `orca worktree rm --worktree "id:..." --delete-branch` trên Orca (chỉ gắn `--delete-branch` cho worktree nhánh feature, tuyệt đối không gắn trên `<base>`/`main`) hoặc `git worktree remove` + `git branch -d` + `git worktree prune` trên Git/T3 Code, rồi in bằng chứng (`SHA`, sync output, `git worktree list`).

### Bước 6: Tùy chọn Opt-in `neon-eval` (Cho AI Agent Products & Golden A/B Evals)

> **Lưu ý quan trọng:** `neon-eval` là **tùy chọn hoàn toàn (opt-in)**. Không cài `hooks.json`, `team/`, hay `evals/` vào repo app thông thường nếu không có nhu cầu. Tài liệu đầy đủ nằm tại [skills/neon-eval/references/harness-and-evals-guide.md](skills/neon-eval/references/harness-and-evals-guide.md).

1. **Kích hoạt setup tương tác**:
   ```text
   /neon-eval Kiểm tra repo này, đo thời gian chạy <TEST_CMD> và đề xuất cấu hình hooks / team / evals phù hợp
   ```
2. **Các thành phần hoạt động khi repo opt-in** (chỉ ghi vào repo sau khi bạn duyệt):
   - **Plugin `neon-eval` (tự cài sẵn tại `~/.gemini/config/plugins/neon-eval/hooks.json`)** — hoặc bản repo-local `.agents/hooks.json` từ `skills/neon-eval/templates/hooks/`:
     - `SessionStart` (`inject_lessons.py`): trả `{}` ở repo không có `team/lessons.md`; khi có, tiêm tối đa 25 dòng bài học đang hoạt động.
     - `PostToolUse` (`log_failures.py`): trả `{}` ở repo không có thư mục `team/`; khi có, ghi gọn tool call bị lỗi vào `team/failures.jsonl` (tự lọc secret).
     - `Stop` (`no_done_while_red.py`): trả `{}` ngay lập tức nếu thiếu `team/harness.json`, `stopHook` là `false`/thiếu, hoặc `fastTestCmd` rỗng (trừ khi đặt `NEON_TEST_CMD`). Chỉ chặn báo xong khi repo đặt `{"fastTestCmd": "<cmd <15s>", "stopHook": true}` trong `team/harness.json`, kèm clean-tree guard, `NO_TOOL_CALL` guard, timeout 45s và trần 3 lần thử. **Cảnh báo:** tuyệt đối **KHÔNG** bật `"stopHook": true` nếu test suite dùng Docker/DB chậm hoặc mất > 15s!
     - Tắt/bật plugin toàn cục bằng `agy plugin disable neon-eval` / `agy plugin enable neon-eval` (lựa chọn được giữ qua các lần cập nhật `neonskill`).
   - **Reflective Memory & Tool Trajectory (`team/`)**:
     - Tách **User/Repo Facts** (`AGENTS.md`, `DECISIONS.md`) khỏi **Scoped Job Procedures** (`team/lessons.md` gắn `[scope: ...]`).
     - Lọc memory theo quyền & scope ở tầng tool **trước** khi đưa vào context (*"similar does not mean allowed"*); lưu crash-safe checkpoints cho pipeline dài.
   - **Golden A/B Evals & Weekly Tuning (`evals/` + local `.agents/agents/{critic,scribe,grader}.md`)**:
     - Chạy bộ golden suite:
       ```bash
       python3 evals/run_golden.py --cases evals/golden --variant A
       ```
     - Tuân thủ **4 quy tắc Anti-Reward-Hacking**: `evals/` & `team/scoreboard.md` luôn read-only (`Never-Touch`), tối đa 1 thay đổi mỗi vòng A/B, bắt buộc có revert entry trong `team/changelog.md`, và chỉ giữ thay đổi sau khi human duyệt với điều kiện điểm tăng + `cost/task <= +10%`.
     - Khi chạy định kỳ bằng `/automation` Thứ Hai sáng (`CRON_TZ=... 0 9 * * 1`, `model: "pro"`), luôn chạy **Test Run 1 lần** ngay sau khi tạo để Antigravity lưu `agent_permissions`.

### Bước 7: Bảo toàn trạng thái (`neon-handoff`) & Thực hành tốt cho Gemini 4 Neon / `/swarm`
* Khi gần chạm **512K context** trên Antigravity app hoặc giới hạn 5 giờ/tuần: ưu tiên `/compact`; nếu cần reset sạch thì chạy `neon-handoff` ở thread chính để ghi `HANDOFF.md` (lưu cả `<SPEC_PATH>` đang chạy và `REVIEW.md` nếu có), sau đó `/clear` và nạp lại từ `AGENTS.md` + `DECISIONS.md` + `HANDOFF.md`.
* **Thinking-level cost discipline & App quirks:** Chi phí theo thinking level tăng theo đường cong `low` 1x · `medium` 2.5x · `high` 5x · `xhigh` 8.6x (~72% đắt hơn `high`). Trên Antigravity app, Neon mặc định có thể ở `medium` — hãy chủ động chọn **`HIGH`** cho planner/coordinator/reviewer, chỉ bật **`XHIGH`** khi thật sự kẹt; dùng **Scout (`Hydrogen · low`)** cho Phase 0; kiểm tra `/usage` trước wave lớn; nhớ worker bị dừng vì quota không tự resume khi quota hồi (cần ping hoặc đổi model).
* **`/swarm` model pinning, caching & output cost:** Frontmatter `.agents/agents/*.md` chỉ nhận tier `inherit | flash | pro` — pin model cụ thể qua coordinator prompt hoặc tab Members; giữ báo cáo worker ngắn gọn có cấu trúc; gom kết quả tool nhỏ (tránh `< ~2,050`-token tail re-billing) và tránh cắt lịch sử sớm để giữ ~95% implicit caching.
* **Whitelist file hygiene:** Chạy probe/repro/debug inline hoặc trong `$TMPDIR` ngoài repo; giữ test chính thức trong thư mục chuẩn và rà `git status --untracked-files=all` theo allowlist `Files Touched` trước khi review/ship.
* **Deep Debugging (`Measure before you theorize`):** Với bug hiệu năng hoặc lỗi môi trường khó nhằn, đo và lập bảng thời gian từng chặng (OS, disk, mount, DNS, CPU) trước khi đoán nguyên nhân (*"if you did not measure it, say 'not measured'"*).
* **Daily driver:** Khi chạy `neon-slice` thường ngày trên Antigravity, chọn **`Orchestrator (Neon)`** (nếu executor chạy trên `Hydrogen` không có `@verifier`, thêm câu *"Verify the final result yourself before reporting done."*); dùng **`/btw <câu hỏi>`** để hỏi nhanh không làm loãng context; đặt **`AI Credit Overages → Never`** khi theo dõi `/usage`.

---

## Cấu trúc thư mục

```text
neonskill/
├── package.json
├── bin/cli.mjs
├── install.sh
├── README.md
├── .gitignore
├── agents/
│   └── verifier.md
├── plugins/
│   └── neon-eval/
│       ├── plugin.json
│       ├── hooks.json
│       └── hooks/
│           ├── inject_lessons.py
│           ├── log_failures.py
│           └── no_done_while_red.py
└── skills/
    ├── neon-cleanup/
    │   ├── SKILL.md
    │   └── scripts/audit-clutter.sh
    ├── neon-init/SKILL.md
    ├── neon-plan/
    │   ├── SKILL.md
    │   └── references/
    │       └── discovery-map.md
    ├── neon-slice/SKILL.md
    ├── neon-teamwork/SKILL.md
    ├── neon-review/SKILL.md
    ├── neon-fix/SKILL.md
    ├── neon-ship/SKILL.md
    ├── neon-merge/SKILL.md
    ├── neon-handoff/SKILL.md
    └── neon-eval/
        ├── SKILL.md
        ├── references/
        │   └── harness-and-evals-guide.md
        └── templates/
            ├── agents/
            │   ├── critic.md
            │   ├── grader.md
            │   └── scribe.md
            ├── evals/
            │   ├── golden-template.md
            │   └── run_golden.py
            ├── hooks/
            │   ├── hooks.json
            │   ├── inject_lessons.py
            │   ├── log_failures.py
            │   └── no_done_while_red.py
            └── team/
                ├── changelog.md
                ├── harness.json
                ├── lessons.md
                └── scoreboard.md
```
