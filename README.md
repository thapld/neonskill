# neonskill

Bộ **12 skill `neon-*`** + agent **`@verifier`** (`agents/verifier.md`) + plugin **`neon-eval`** (`plugins/neon-eval/`) chuẩn hóa quy trình phát triển phần mềm cho **Gemini 4 Neon** và **Gemini Helium** trên **Antigravity**, **T3 Code**, **Orca** (`orca-cli` + `orchestration`), **Claude Code** (`~/.claude`) và **Codex CLI / App** (`~/.codex`), tích hợp sẵn với các lệnh native (`/grill-me`, `/goal`, `/boost`, `/swarm`, `/teamwork`, `/learn`, `/automation`).

> **Tài liệu đầy đủ (Tiếng Việt + Prompt tiếng Anh copy-paste):**
> - **Playbook từ A → Z:** [docs/GUIDE.md](./docs/GUIDE.md) · hoặc chạy `npx github:thapld/neonskill --guide` / `node bin/cli.mjs --guide`
> - **Cheatsheet 1 trang & Troubleshooting:** [docs/CHEATSHEET.md](./docs/CHEATSHEET.md) · hoặc chạy `npx github:thapld/neonskill --cheatsheet` / `node bin/cli.mjs --cheatsheet`

---

## Cài đặt, Cập nhật & Kiểm tra nhanh

> Yêu cầu Node.js `>= 18` (không phụ thuộc thư viện ngoài).

| Mục tiêu | Lệnh `npx` (không cần clone) | Cài ở đâu |
| :--- | :--- | :--- |
| **Antigravity / T3 Code** | `npx github:thapld/neonskill` | `~/.gemini/config/{skills,agents}` *(tự cài kèm accelerator `agy-fast` `v0.4.1` compact + `ripgrep`; tùy chọn `--with-eval-plugin` cho `plugins/neon-eval`)* |
| **Orca / Universal** | `npx github:thapld/neonskill --orca` | `~/.agents/{skills,agents}` |
| **Claude Code** | `npx github:thapld/neonskill --claude` | `~/.claude/{skills,agents}` *(giữ nguyên `~/.claude/skills/synced/` & `~/.claude/plugins/`)* |
| **Codex CLI / App** | `npx github:thapld/neonskill --codex` | `~/.codex/skills/` *(hoặc `$CODEX_HOME/skills`; bỏ qua `agents/` & `plugins/`; giữ nguyên `.system/`, `config.toml`, `hooks.json`, `auth.json`, `plugins/`, SQLite)* |
| **Cả 4 đích toàn cục** | `npx github:thapld/neonskill --target all` | Đồng bộ cả `~/.gemini/config`, `~/.agents`, `~/.claude`, `~/.codex` |
| **Riêng 1 repo** | `npx github:thapld/neonskill --project [dir]` | `<dir>/.agents/{skills,agents}` *(thêm `--with-eval-plugin` nếu opt-in `neon-eval`)* |
| **Kiểm tra phiên bản** | `npx --yes github:thapld/neonskill#main --check` | So sánh `.neonskill.json` với bản đóng gói & `main` *(exit `1` nếu cũ/legacy)* |
| **Cập nhật mọi nơi đã cài** | `npx --yes github:thapld/neonskill#main --update` | Tự dò mọi target đã cài (`--yes` + `#main` tránh cache `npx`; giữ nguyên `neon-eval` nếu đã cài) |
| **Updater hợp nhất (`neon-update`)** | `neonskill update [--check] [--dry-run] [--json]` *(hoặc `neon-update`)* | Kiểm tra/cập nhật đồng bộ mọi target (mặc định `--target all`) + `agy-fast` (`compact`) & `ripgrep` |
| **Tin cậy `Stop` hook repo** | `npx github:thapld/neonskill --trust-harness [dir]` | Lưu SHA-256 của `<dir>/team/harness.json` vào `~/.config/neonskill/trusted.json` |
| **Đọc Guide / Cheatsheet** | `npx github:thapld/neonskill --guide` / `--cheatsheet` | In [docs/GUIDE.md](./docs/GUIDE.md) hoặc [docs/CHEATSHEET.md](./docs/CHEATSHEET.md) ra stdout |

<details>
<summary>Tùy chọn nâng cao & cài từ repo clone (<code>install.sh</code>)</summary>

```bash
# Lọc thành phần / opt-in plugin / xem trước / gỡ cài đặt qua npx
npx github:thapld/neonskill --list
npx github:thapld/neonskill --only=neon-plan,neon-slice
npx github:thapld/neonskill --with-eval-plugin          # opt-in cài plugins/neon-eval
npx github:thapld/neonskill --without-eval-plugin       # opt-out / gỡ plugins/neon-eval
npx github:thapld/neonskill --trust-harness .           # xác nhận SHA-256 cho team/harness.json
npx github:thapld/neonskill --force                     # backup & thay thế verifier.md do user tạo sẵn
npx github:thapld/neonskill --no-agents --no-plugins
npx github:thapld/neonskill --no-agy-fast --no-ripgrep  # hoặc --no-accelerators / NEONSKILL_NO_ACCELERATORS=1
npx github:thapld/neonskill --dry-run --target all
npx github:thapld/neonskill --uninstall --target all    # yêu cầu target rõ ràng hoặc --all-detected

# Hoặc clone repo, chạy test & dùng install.sh
git clone https://github.com/thapld/neonskill.git && cd neonskill
npm test                        # chạy automated test suite (CLI, hook/ratchet/eval, skill lint)
./install.sh --target all       # hoặc --global | --orca | --claude | --codex | --project [repo-path]
./install.sh --symlink --global # symlink để phát triển local (giữ symlink khi --update)
./install.sh --check            # kiểm tra đối chiếu .neonskill.json với package.json local (exit 1 nếu cũ)
./install.sh --update           # git pull --ff-only (trừ --no-pull) + cập nhật + dọn orphan
```

> **Mẹo cho Claude Code:** Thêm file `CLAUDE.md` đúng 1 dòng chứa `@AGENTS.md` ở gốc project để Claude Code dùng chung quy ước với Antigravity / T3 Code / Orca.  
> **Mẹo cho Codex CLI / App:** Codex đọc trực tiếp `AGENTS.md` ở gốc repo và nạp skill toàn cục từ `~/.codex/skills/` (gọi bằng `$neon-plan`, `$neon-slice`, ... hoặc ngôn ngữ tự nhiên; thư mục `.system/` được giữ nguyên tuyệt đối).

</details>

---

## Vòng đời quy trình chuẩn

```text
[neon-cleanup] ──▶ neon-init ──▶ [deep-research / Discovery Map (MAP.md)]
                                        │
                                        ▼
                                    neon-plan (Scout + Grill → SPEC.md + [Fresh-Eyes Audit])
                                        │
                          ┌─────────────┴─────────────┐
                          ▼                           ▼
                     neon-slice                 neon-teamwork
                    (+ /goal)         (/swarm · Orca · T3 · /teamwork)
                          └─────────────┬─────────────┘
                                        ▼
                                   neon-review ◀───┐
                                        │          │ (Brief Rewrite · 2-strike /boost
                            ┌───────────┴────┐     │  · tối đa 3 vòng)
                            ▼ (0 sev 1-2)    ▼     │
                        neon-ship        neon-fix ─┘
                            │
                            ▼ (PR / checks sẵn sàng)
                        neon-merge (merge PR/local · sync local · dọn worktree)

  • Gần chạm 512K context / quota: /compact hoặc neon-handoff (HANDOFF.md)
  • Tùy chọn cho AI agent products: neon-eval (plugins/neon-eval · team/ · evals/)
```

---

## 10-Second Quick Router (Gặp tình huống gì → gọi skill nào)

> Áp dụng 5 tier theo `available ∩ allowed` + **3 mức `Undo Cost:`** (`one-click` / `cleanup` / `no-undo`) + **5 hard quota `gemini-4-carbon` / Design Council (`v3.2.6`)**: ưu tiên **`claude:fable · high` (`< 90%` weekly) TRƯỚC** `gemini-4-carbon · high` (fallback duy nhất cho `no-undo` / bảo mật cốt lõi **SAU KHI** `Neon`/`Helium` review & `neonskill gate diff` xanh; tối đa **`<= 1` run/PR**, **`<= 60` tool calls**, **`<= 15` file hoặc `git diff`**, cấm lặp `R1 -> R2 -> R3` / cấm dùng cả Plan lẫn Review / cấm `ci`, `e2e`, `lint`, `ui`, `build`, `tooling`; Plan Council không auto-attach Carbon; re-verify trên `gemini-4-neon · high`). Xem [bảng model của 3 provider](./skills/neon-teamwork/references/model-routing.md).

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

| Gặp tình huống gì? | Gọi ngay | Model & Thinking khuyến nghị |
| :--- | :--- | :--- |
| Repo cũ bừa bộn rác agent, `PLAN`/`NOTES` rải rác, nhiều steering file chồng chéo, hoặc audit định kỳ bộ nhớ/bài học/skill (**Meditate**) | `/neon-cleanup` | Tier 2 · Helium medium |
| Repo mới hoặc cần chuẩn hóa/nâng cấp `AGENTS.md` + `DECISIONS.md` | `/neon-init` | Tier 2 · Helium medium |
| Cần thiết kế tính năng, sửa kiến trúc, hoặc ép Discovery Map (`Fog of war`) trước khi code | `/neon-plan` *(+ `/grill-me`)* | Tier 1 Scout → Tier 4 Planner |
| Thực thi 1 slice tuần tự trong worktree (`+ /goal` nếu slice dài) | `neon-slice` *(hoặc `/goal`)* | Tier 3 · Helium medium/high |
| Chạy song song nhiều slice disjoint files / nhiều milestone | `neon-teamwork` *(hoặc `/swarm`, `/teamwork`)* | Tier 4 coordinator · Tier 3 workers |
| Audit combined diff (committed + untracked), mở file test trước khi merge | `neon-review` *(thread mới)* | Tier 4 · review độc lập |
| Sửa lỗi Severity 1–2 trong `REVIEW.md` theo test-first (`+ /boost` nếu kẹt 2 lần) | `neon-fix` *(hoặc `/boost`)* | Tier 3 · Tier 5 nếu kẹt sau 2 lần |
| Lọc file tạm, chốt docs (`README` + 3-line `CHANGELOG`), mở Draft PR | `neon-ship` | Tier 2 · Helium low/medium |
| Merge PR/nhánh vào `main`, bảo vệ checkout bẩn, sync local & dọn worktree | `neon-merge` | Tier 2 · Helium low/medium |
| Gần chạm 512K context / quota 5h, trước `/clear`, hoặc full handoff trên Orca | `/compact` → `neon-handoff` | Tier 2 · main thread / coordinator |
| Xây AI agent product hoặc chạy vòng tối ưu scalar `Autoresearch` (`team/`, `evals/`, `program.md`) | `/neon-eval` *(opt-in)* | Tier 4 · Neon high |
| Kiểm tra drift & cập nhật đồng bộ `neonskill` + `agy-fast` (`compact`) + `ripgrep` | `/neon-update` *(hoặc `neon-update`)* | Tier 2 · Helium low/medium |
| Review read-only độc lập cho `/swarm` workers | `@verifier` (`agents/verifier.md`) | Context mới · khác model worker (`available ∩ allowed`) |

---

## Tóm tắt phiên bản gần đây

- **`v3.2.6`**: **5 hard quota cho `gemini-4-carbon` & Design Council**: (1) **Tối đa `<= 1` lượt `gemini-4-carbon · high` / deliverable hoặc PR** (chỉ cho `no-undo`/bảo mật cốt lõi `auth`, `billing`, `wallet`, `DB migration`, `crypto`, `multi-tenant`, destructive deletes, **SAU KHI** `Neon`/`Helium` review & `neonskill gate diff` xanh); (2) **Cấm tuyệt đối** lặp Carbon `R1 -> R2 -> R3`, cấm dùng Carbon cho cả `Plan` lẫn `Review`, cấm gọi Carbon cho `ci`, `e2e`, `lint`, `ui`, `build`, `tooling`; (3) **Plan Design Council không auto-attach Carbon** (single-provider fallback luôn giữ fresh `gemini-4-neon · high` kể cả khi `securitySensitive: true`); (4) **Khóa phạm vi hẹp & `<= 60` tool calls** (cấm *"audit the entire repo"*, chỉ `git diff origin/main...HEAD` hoặc `<= 15` file nhạy cảm; fix dùng `gemini-helium`, delta re-verify dùng `gemini-4-neon · high`); (5) **Ưu tiên `claude:fable · high` (`< 90%` weekly) TRƯỚC** `antigravity:gemini-4-carbon · high`. Xuất `CARBON_HARD_QUOTAS` trong `lib/routing.mjs`, enforce `carbonSecurityRuns <= 1` và `buildCouncilSecurityPrompt` trong `lib/runner.mjs`, hiển thị ở `neonskill routing check [--json]`, đồng bộ toàn bộ skill/`@verifier`/docs.
- **`v3.2.5`**: **Tự động cài kèm & cập nhật hợp nhất `agy-fast` (compact) + `ripgrep` (`rg`) + skill thứ 12 `neon-update`**: thêm `lib/accelerators.mjs` thuần Node ESM (`inspectAccelerators`, `installAccelerators`, `updateAccelerators` — idempotent, soft-fail, dry-run an toàn) với release pin `v0.4.1` (`--rules-profile compact --swarm-rules off --auto-update off`, validate `AGY_FAST_REPO` / `AGY_FAST_REF`) và `ripgrep` (`brew` kèm `NONINTERACTIVE=1 HOMEBREW_NO_AUTO_UPDATE=1` trên macOS, `apt-get`/`pacman`/`dnf` khi root trên Linux, `winget` trên Windows); thêm lệnh hợp nhất **`neonskill update [--check] [--dry-run] [--json]`** + bin alias **`neon-update`** (`bin/neon-update.mjs`), skill **`skills/neon-update/SKILL.md`**, dòng `accelerators:` dưới Antigravity trong `--check` (giữ nguyên `0/1 plugins`), cờ opt-out **`--no-agy-fast`**, **`--no-ripgrep`**, **`--no-accelerators`** & `NEONSKILL_NO_ACCELERATORS=1` trên CLI/`install.sh`, cùng bộ test offline `tests/accelerators.test.mjs`.
- **`v3.2.4`**: **Meditate Mode cho `neon-cleanup` & pre-scanner 0-token `neonskill gate meditate`**: bổ sung mục **Meditate Mode** gọn trong `skills/neon-cleanup/SKILL.md` kèm hướng dẫn đầy đủ ở `skills/neon-cleanup/references/meditate.md` (*Subtract Before You Add*, Early-Exit Gate `< 3` findings / `0` contradictions / `0` hard breaches, 4 audit lenses: *Prune / Merge / Contradiction / Ratchet Graduation*, giữ nguyên approval gate 3 nhóm); thêm `lib/meditate.mjs` thuần Node ESM chỉ đọc (symlink-safe, fence-aware, kiểm tra ngân sách `AGENTS.md` `60/80` dòng hoặc `8 KB`, `DECISIONS.md` `15 KB / 60` dòng hoặc `20 KB`, `docs/LESSONS.md` `25` bullet / `4 KB`, `HANDOFF.md` `10 KB / 14 ngày`, đường dẫn chết `stale_path`, bài học lặp `ratchet_candidate`, model cũ `stale_model` bỏ qua dòng cấm/deprecation và lịch sử `DECISIONS.md`, và trùng steering `NEON.md` + `AGENTS.md`) cùng lệnh CLI **`neonskill gate meditate [--repo <dir>] [--strict] [--json]`** (`--strict` thoát `2` khi vượt ngưỡng cứng).
- **`v3.2.3`**: **Phân loại Undo-Cost 3 mức & Carbon T5 Security Scalpel**: (1) **Siết `gemini-4-carbon` làm dao mổ T5 Security / Adversarial Audit** (`high` max, không `xhigh`, đắt hơn Neon 33%) — chỉ gọi cho đường dẫn `no-undo`/bảo mật (`auth`, `billing`, `wallet`, `migrations`, `concurrency`, `crypto`, `multi-tenant`, destructive deletes); trong `resolveDesignCouncil` single-provider fallback, việc non-security chuyển về **`gemini-4-neon (high)`** / **`claude:opus (high)`** trong **fresh cold-start context** thay vì nâng cấp lên Carbon/Fable (vẫn giữ Carbon/Fable khi `securitySensitive === true`); (2) **Header `Undo Cost: one-click | cleanup | no-undo`** trong `SPEC.md` & `lib/spec-parser.mjs` (`neonskill gate spec --json` trả `undoCost`): `one-click` miễn cảnh báo thiếu `Design Council:` (1 Helium worker + tests, không swarm/Carbon), `cleanup` giữ cảnh báo chuẩn (Design Council không Carbon), `no-undo` cảnh báo không chặn yêu cầu Design Council + T5 Security (`gemini-4-carbon high` / `claude:fable`) + owner sign-off khi thiếu/`skipped`, giá trị sai phát warning liệt kê 3 mức hợp lệ (bỏ trống tương thích ngược 100%); đồng bộ `model-routing.md`, `neon-plan`, `spec-audit.md`, `neon-review`, `@verifier`, `neon-teamwork`, và `neon-ship` (Merge-Danger Call 3 mức).
- **`v3.2.2`**: **Tự động lưu trữ `DECISIONS.md` tất định 0-token**: bổ sung lệnh **`neonskill gate archive-decisions [--repo <dir>] [--max-bytes <n>] [--keep-entries <n>] [--dry-run] [--json]`** (mặc định giữ `<= 15 KB` / `<= 40` entry mới nhất, hỗ trợ cả bullet nhiều dòng/code fence lẫn heading `##`/`###`, tự nhận diện oldest-first vs newest-first, lossless 100% sang `docs/decisions-archive/YYYY-MM.md` hoặc `undated.md`, dedupe idempotent, ghi atomic archive trước `DECISIONS.md`, chặn symlink/path traversal) và cờ **`neonskill gate spec --auto-archive`** (kèm gợi ý `Run: neonskill gate archive-decisions` khi vượt ngưỡng `20 KB`).
- **`v3.2.1`**: **Tự động dọn temporary worktree an toàn sau khi merge**: (1) `neon-merge` tách rõ hành động cần xác nhận (`gh pr merge`, `git push`, `git branch -D` / `--force` lên nhánh chưa merge hoặc worktree bẩn/do user tạo) với routine zero-data-loss post-merge cleanup (mặc định **tự động** khi đạt đủ 4 điều kiện: worktree tạm, đã verify `merge-base --is-ancestor` / PR `MERGED`, working tree sạch, worker đã `worker-release`); bổ sung giao thức **`PENDING_WORKTREE_CLEANUP: id:<repoId>::<worktreePath>`** cho self-session worker để coordinator chạy `worker-release` + `worktree rm --delete-branch` ngay trước `orca bot item done`; (2) `neon-teamwork` dọn ngay từng slice/wave worktree sau khi merge xanh (Section 4) và thêm closing gate chặn đóng Orca Item khi còn worktree tạm đã merge (Section 6); (3) `neon-init` bổ sung ngoại lệ rõ trong `Autonomy Gates` phân biệt routine post-merge cleanup với destructive delete.
- **`v3.2.0`**: (1) **Định tuyến lại `gemini-4-carbon`** thành chuyên gia **Tier 5 Security / Adversarial Audit** (`high` max, không hỗ trợ `xhigh`) đi cùng `claude:fable` (`high`–`xhigh`); loại bỏ Carbon khỏi Tiers 1–3 (chặn bằng invariant giống Neon) và khỏi fallback thường quy Tier 4; (2) **Cập nhật fallback Tier 3**: `gemini-helium (medium/high)` → `claude:sonnet (high)` → `codex` (ưu tiên `sol` live mới nhất, fallback latest live `gpt-6-luna`, `high`); (3) **Tier 4 Design Council (Skill + Code)**: `resolveDesignCouncil()`, pha `council` tối đa 2 vòng trong `neonskill run start --council [--security-audit]` (`Neon high` draft → `Claude Opus high` critique `C1..Cn` → rebuttal → `CONVERGED`/`DISAGREE`; quá 2 vòng dừng ở `needs_owner` / `council_disagreement` để lên Gate 1 `Needs you`; Soft Fallback 1 provider), parser `parseCouncilCritique` fail-closed, header `Design Council:` không chặn trong `neonskill gate spec`, và mục `Design Council (T4)` trong `neonskill routing check [--json]`.
- **`v3.1.2`**: Bổ sung **Ratchet Graduation Rule** (*1st hit → 1 dòng prose; 2nd hit → ~1s automated test/lint/baseline-ratchet check + xóa dòng prose*) trên `neon-review`, `@verifier`, `neon-fix`, `neon-ship` và `neon-init`; thêm warning không chặn phát hiện `<cue>` lặp lại trong `docs/LESSONS.md` ở `lib/spec-parser.mjs` (`neonskill gate spec`).
- **`v3.1.1`**: Ưu tiên `Claude Fable` (`claude-fable-5-2`, `--agent claude --model fable --effort high`) cho `Fresh-Eyes Spec Audit` với spec Gemini lớn/rủi ro cao; thêm mục tiêu `AGENTS.md ≤ 60 lines` kèm cảnh báo không chặn ở `gate spec` khi `> 80 lines / 8 KB`; thêm null-guard F15 trong `neonskill routing check`.
- **`v3.1.0`**: Bổ sung **Dynamic Latest-in-Family Model Routing & Stale-Model Guard** (`lib/routing.mjs`, `lib/runner.mjs`, `bin/cli.mjs`): (1) `parseVersionTuple` (bóc hậu tố ngày `-YYYYMMDD` để bản cũ như `4-5-20251001` không vượt `5-5`), `detectModelFamily`, `discoverLiveModels`, `resolveLatestInFamily`, `auditModelStaleness`, và `buildLiveRoutingReport`; (2) lệnh CLI **`neonskill routing check [--json]`** kiểm tra live model qua `orca agent models --agent <id> --json` (fallback tĩnh an toàn khi offline); (3) runner tự probe live catalog khi `start`/`resume` để luôn chọn bản mới nhất trong họ (chặn `claude-opus-4-6`/`5-5`, `gpt-5.6-*`, `gemini-4-hydrogen`); (4) chuyển toàn bộ bảng routing, `SKILL.md` và `@verifier` sang alias-first (`opus`/`sonnet`/`fable`/`haiku`, Codex live mới nhất, `gemini-helium`/`gemini-4-neon`).
- **`v3.0.1`**: Bổ sung định dạng bài học **3 phần có bằng chứng** (`<cue> → <lesson> (evidence: <file:line or check>)`) ở `neon-review`/`@verifier`/`neon-ship` kèm warning không chặn trong `lib/spec-parser.mjs`, quy tắc **One-In, One-Out** ở `neon-init`, và **Subagent I/O Ratio** ở `neon-plan`/`neon-teamwork`.
- **`v3.0.0`**: Bổ sung **lớp kiểm chứng tất định (`lib/` + CLI)** không runtime dependency (Node.js `>= 18`): (1) **`neonskill gate spec|diff|ship|install-hooks`** (kiểm tra ngưỡng `SPEC.md` `25/40 KB`, `DECISIONS.md` `15/20 KB`, `docs/LESSONS.md` `4 KB / 25 dòng`, `Grill Status:`, `Files Touched` allowlist + nhãn `Delete`, secret scan chỉ in `type + file:line`, chạy lint/test **foreground** và ghi receipt `.neonskill/last-gate-diff.json`, `gate ship` mặc định chỉ verify + in Draft PR body — chỉ push/tạo PR khi truyền `--execute`, `install-hooks` cài `pre-push` an toàn kèm backup `.pre-neonskill.bak` khi `--force`); (2) **`neonskill run start|resume|status`** (hybrid dual-driver `--driver direct|orca`, state machine có thể resume `.neonskill/runs/<run-id>.json`, ID lỗi bền vững `F1..Fn` + triage `Fix now / Follow-up / Not a problem`, giới hạn `maxRounds` mặc định `3` và circuit breaker 2-strike); (3) **Soft Cross-Model Review** (ưu tiên khác provider/model; fallback sạch về provider hiện tại trong context mới, không hard-block khi thiếu provider thứ hai).
- **`v2.17.1`**: Bổ sung **Default Skeptical Posture** (mặc định **`REJECT / NEEDS WORK`** cho tới khi diff, test files và `<TEST_CMD>` độc lập chứng minh `PASS`; coi self-report *"0 issues / perfect / all green"* là cờ đỏ) và **UI Finish-Gate (`PASS` / `HOLD`, anti-AI-slop)** 6 tiêu chí (chỉ khi UI/frontend thay đổi) vào `neon-review` và `@verifier`.
- **`v2.17.0`**: **3 cầu nối cốt lõi không thêm plugin/hook nền**: (1) **Bridge A (`neon-plan` → `neon-eval` Autoresearch)**: Step 4 tự nhận diện bài toán tối ưu scalar có metric xác định `< 60s` (SQL latency, bundle KB, memory, LCP/FPS, prompt/eval accuracy) để điều hướng sang Autoresearch (`eval.py` + `ratchet.py`, giữ nguyên hooks OFF) kèm dòng runbook ở Step 5; (2) **Bridge B (Zero-plugin `LESSON:` loop qua `docs/LESSONS.md`, `≤ 25 dòng / ≤ 4 KB`)**: `neon-review`/`@verifier` phát `LESSON:` cho `REJECT` cấu trúc/lặp lại → `neon-ship` thu hoạch trước commit (bỏ qua nếu đã có test/lint/typecheck chặn, chỉ append 1 dòng `≤ 160` ký tự và FIFO xoay vòng nếu đầy) → `neon-plan` đọc 1 lần đưa vào `Risks Ranked`/`MUST NOT TOUCH`/`Test Plan`; `neon-cleanup`/`neon-init` giữ `docs/LESSONS.md` hợp lệ; (3) **Mandatory Adaptive Grill Gate**: bỏ kẽ hở bỏ qua tự do ở `neon-plan` Step 3 — bắt buộc ≥ 1 vòng Quick Grill cho mọi feature/refactor (chỉ skip khi user opt-out hoặc chore/bugfix cơ học), thêm giao thức dừng trả **`GRILL_QUESTIONS`** cho worker chạy nền (coordinator chuyển lên `Needs you`, không tự trả lời thay user), ghi bắt buộc dòng **`Grill Status:`** trong `<SPEC_PATH>` và kiểm tra ở `spec-audit.md`.
- **`v2.16.1`**: Thêm quy tắc ngắn gọn **Sibling-Bug Sweep** vào `neon-fix`, `neon-review`, `agents/verifier.md`, `docs/GUIDE.md` và `docs/CHEATSHEET.md`: sau khi sửa/review một root cause Severity 1–2, chạy `rg`/`grep` có mục tiêu trên các module anh em để tìm cùng defect pattern (sửa test-first trong `Files Touched`, báo `file:line` follow-up hoặc sync `Files Touched` + `DECISIONS.md` nếu ngoài scope; trong review/`@verifier` gắn Severity 2 nếu vỡ contract trong scope, Severity 3 nếu ngoài `Files Touched`).
- **`v2.16.0`**: Thay **`Gemini 4 Hydrogen` (`gemini-4-hydrogen`)** bằng **`Gemini Helium` (`gemini-helium`)** làm model Gemini chính cho **Tier 1–3** (Scout/UI click-through, light ops `ship`/`merge`/`init`/`cleanup`/`handoff`, execution & fixes `slice`/`fix`/`/swarm`/`neon-teamwork`). Exact CLI ID là **`gemini-helium`** (KHÔNG phải `gemini-4-helium`), hỗ trợ efforts `low | medium | high | xhigh` (`agy models`: `gemini-helium-low`, `gemini-helium-medium`, `gemini-helium-high`, `gemini-helium-xhigh`); `gemini-4-hydrogen` được giữ làm optional legacy fallback phía sau `gemini-4-carbon`. Giữ nguyên Tier 4–5, cấm Neon ở Tier 1–3, và giữ nguyên 2-tier context budgets (`v2.15.1`).
- **`v2.15.1`**: **2-Tier Context & Token-Budget Policy**: chuẩn hóa ngưỡng 2 tầng cho `DECISIONS.md` (**khuyến nghị `≤ 15 KB / ≤ 60` dòng**, **hard cap `20 KB`** — vượt `20 KB` bắt buộc xoay vòng entry cũ sang `docs/decisions-archive/YYYY-MM.md`; `neon-review` gắn cờ Severity 3 nếu `> 20 KB`) và `SPEC.md` (**khuyến nghị `≤ 25 KB`**, **hard cap `40 KB`** — bổ sung cổng kiểm tra `wc -c <SPEC_PATH>` trước Step 6 trong `neon-plan` và kiểm tra trong `spec-audit.md`, bắt buộc tách code/payload/SQL/matrix lớn ra file cùng cấp trong `<spec_dir>/` nếu `> 40 KB`, đồng bộ ngưỡng đọc theo slice `> 25 KB` ở `neon-slice`, `neon-review`, `@verifier`, `neon-teamwork`).
- **`v2.15.0`**: **Anti-Token-Bloat & Context Hygiene**: (1) **`DECISIONS.md` Compact Format & Rolling Window**: mỗi dòng `≤ 200` ký tự, giữ `DECISIONS.md` `≤ 15 KB / ≤ 60` dòng và lưu trữ entry cũ sang `docs/decisions-archive/YYYY-MM.md` (`neon-init`, `neon-cleanup`, `neon-plan`); (2) **Smart Read (`DECISIONS.md` & `AGENTS.md`/`NEON.md`)**: chỉ đọc `AGENTS.md` (chỉ đọc `NEON.md` nếu thiếu `AGENTS.md` hoặc được trỏ tới, không nạp trùng lặp) và khi `DECISIONS.md` `> 15 KB` / `> 60` dòng chỉ đọc **60 dòng cuối** + `rg`/`grep` theo từ khóa (`neon-plan`, `spec-audit.md`, `neon-slice`, `neon-fix`, `neon-review`, `neon-teamwork`, `@verifier`); (3) **`SPEC.md` Size Budget (`≤ 15–20 KB` / ~350 dòng) & Scoped Slice Reading**: tách schema/payload lớn ra file cùng cấp trong `<spec_dir>/`, chỉ đọc Goal/Files Touched/Risks/Test Plan + slice đang làm/bị chạm (`neon-slice`, `neon-review`, `@verifier`, `neon-teamwork`); (4) **Lean Plugins**: gỡ/không cài `neon-eval` plugin khi không dùng (`--no-plugins` / `--without-eval-plugin`).
- **`v2.14.1`**: Chuẩn hóa routing 5 tier cho Antigravity, Codex và Claude.
  Thêm thứ tự fallback khi hết quota và bắt buộc chỉ định model, effort khi dispatch Orca.
  Bắt buộc review bằng provider hoặc model khác builder.

- **`v2.14.0`**: **Full Security, Safety, Cross-Skill & Test Suite Hardening**: (1) **`neon-eval` plugin strictly opt-in + trust-on-first-use**: chỉ cài với `--with-eval-plugin` (giữ nguyên khi `--update` nếu đã bật), mặc định tắt `neon-eval-stop-guard` trong `hooks.json`, `inject_lessons.py`/`log_failures.py` yêu cầu `"neonEval": true` trong `team/harness.json`, `inject_lessons.py` bọc `<untrusted_project_lessons>` qua `additionalContext`, `log_failures.py` kiểm tra kiểu `dict` + mở rộng redaction (AWS/Slack/PEM/`password=`) + giới hạn `~2 MB`, và `no_done_while_red.py` yêu cầu xác thực SHA-256 qua `--trust-harness` (`~/.config/neonskill/trusted.json`) + lưu state `exhausted` ở `~/.cache/neonskill/stop-guard/` + dọn process group khi timeout; (2) **Autoresearch & Golden Evals**: `ratchet.py` chặn `git reset --hard` không an toàn (`95 UNSAFE RESET`), tạo ref `refs/autoresearch/backup-*`, hash cả `eval.py` + `ratchet.py` ngoài repo + kiểm tra sạch `HEAD`, tách strategy sang untracked `strategy.md`, `eval.py` chạy `target.py` trong subprocess riêng + `EXPECTED_CHECKS`, `run_golden.py` tra trajectory theo `case_id` và tính case bị skip vào mẫu số; (3) **CLI / `install.sh` & Cross-Skill safety**: bảo vệ `verifier.md` thuộc về user (`--force` để backup & thay thế; `--uninstall` chỉ xóa file do `neonskill` quản lý), dọn orphan khi `--update`, yêu cầu target rõ ràng hoặc `--all-detected` khi `--uninstall`, `--check` thoát `1` khi outdated/legacy, đầy đủ cờ parity + `compare_semver` trong `install.sh`, khóa `^neon-[a-z0-9-]+$`, `disallowedTools: Edit, Write, NotebookEdit` trên `agents/verifier.md`, sửa mâu thuẫn read-only ở `SPEC_AUDIT.md`, `Create` pre-flight check trên `<base>`, giữ `.claude/`/`.cursor/`/`.windsurf/` ở `neon-cleanup`, check `isDraft` ở `neon-merge`, thêm `LICENSE` (MIT) và bộ `npm test` + GitHub Actions CI.
- **`v2.13.0`**: Chuẩn hóa **2-layer blind audit** mà vẫn giữ gọn **11 skill + 1 agent**: (1) bắt buộc gắn nhãn **`Create` / `Modify` / `Delete`** trong `Files Touched` theo định dạng `` - `path/to/file` — Create|Modify|Delete `` (path đứng đầu làm token backtick đầu tiên; chỉ dùng glob cho output sinh tự động; `Create` là output dự kiến, không phải lỗi tham chiếu thiếu) xuyên suốt `neon-plan`, `neon-slice` (pre-flight check), `neon-fix` (allowlist sync), `neon-review` và `@verifier` (file tracked bị xóa thiếu nhãn `Delete` = Severity 2); (2) bổ sung Step `5.5` tùy chọn **Fresh-Eyes Spec Audit** (`SPEC_AUDIT.md` + `skills/neon-plan/references/spec-audit.md`, mặc định BẬT cho `neon-teamwork`/`/swarm` hoặc domain rủi ro cao, tối đa 1 re-audit với 1 subagent read-only độc lập chỉ nhận worker baseline + 4 kiểm tra *Paraphrase First / Zero-Decision Rule / Codebase Grounding / Build & Test Coverage*, fallback rõ ràng nếu host thiếu subagent); và (3) hướng dẫn dùng song song tùy chọn **Google EGM** trên Claude Code / Codex trong `docs/GUIDE.md`.
- **`v2.12.1`**: Siết kiểm tra **`Files Touched` allowlist trên mọi path đổi** (committed, staged, unstaged **và** untracked — thay vì chỉ untracked) và chạy **ĐẦU TIÊN** trong `neon-review` & `@verifier` (ưu tiên `node scripts/check-allowlist.mjs --spec <SPEC_PATH>` khi repo có), đồng thời bổ sung bước **Allowlist sync** cuối mỗi round `neon-fix` để cập nhật `Files Touched` + 1 dòng `DECISIONS.md` (hoặc revert; dừng hỏi nếu đụng Never-Touch / Autonomy Gate).
- **`v2.12.0`**: Nâng cấp hardening cho chế độ opt-in **Autoresearch** trong `neon-eval` & `@verifier`: bổ sung **`ratchet.py`** thuần Python 3 stdlib (chạy đồng nhất macOS + Linux không cần GNU `timeout`/`sha256sum`, cưỡng chế 4 cổng anti-cheat `99 TAMPERED` / `98 OUT OF SCOPE` / `97 TIMEOUT` / `96 GUARD FAIL` với `python3 -I` + tự `git reset --hard HEAD~1`), chuẩn 3 dòng máy đọc cho **`eval.py`** (`METRIC:` / `GUARD:` / `FAIL_TRACE: ≤240 chars`, log chi tiết vào `run.log`), trạng thái **`near_miss`** (`0.4σ–1.0σ`) trong `results.tsv`, **5-seed noise floor (`Δ > 1σ`)** + **30s deliberate-fail smoke test**, **Outer Bilevel Meta-Loop** sau 5 lần miss liên tiếp (Tabu list + ghép cặp `near_miss` hoặc `/fork`, chỉ cập nhật mục `## ACTIVE STRATEGY` cuối `program.md` tránh 4 Cache Killers `K1`–`K4`), và giao thức **Blind `@verifier` Audit** (bỏ toàn bộ lời giải thích của builder, mặc định `REJECT` nếu thiếu bất kỳ bằng chứng raw nào).
- **`v2.11.2`**: Bổ sung 2 tinh chỉnh gọn vào `neon-plan`, `neon-teamwork` & `neon-fix`: **Early-Start Dependency Test** (*"What would break if B started before A finished?"* — chạy song song ngay khi interface chốt/files disjoint), **Freeze What Passed** (khóa read-only/`MUST NOT TOUCH` các slice/file đã `PASS` và chỉ chạy lại slice đang fail), cùng mẫu **Brief Rewrite 5 dòng** (`FAILED / EXPECTED / SAW / FENCE / DEAD ENDS`) và khóa 2-strike nếu **cùng `SAW` lặp lại 2 lần**.
- **`v2.11.1`**: Bổ sung **Test Quality & Seam Rules** (chắt lọc từ Matt Pocock's TDD Slice Loop) vào `neon-slice` và `neon-review`: thực thi **Incremental Red → Green** từng test một, assert qua **public seams & hành vi người dùng** (tránh DOM shape giòn hoặc mock nội bộ), và cấm **tautological assertions** (tự tính `expected` bằng chính logic implementation); `neon-review` gắn cờ Severity 1–2 mọi test gây ảo giác an toàn.
- **`v2.11.0`**: Bổ sung chế độ tối ưu opt-in **Autoresearch Git Ratchet Loop** + bộ template `templates/autoresearch/{program.md,eval.py,results.tsv}` vào `neon-eval` (chắt lọc từ `karpathy/autoresearch` + kỷ luật **5-minute cache TTL** của Gemini) cho các bài toán tối ưu đo bằng scalar (`10s–45s`, timeout `< 60s`): nhánh thí nghiệm cô lập `autoresearch/<tag>`, khóa anti-cheat `chmod 444 eval.py` + `.eval.sha256` + `../heldout/`, git ratchet kèm `results.tsv` untracked, quy tắc Karpathy simplicity, và xoay vòng phiên mỗi `15–20` vòng qua `HANDOFF.md` không `/compact` giữa chừng (đồng bộ `neon-handoff`, `neon-ship`, `neon-cleanup`).
- **`v2.10.0`**: Bổ sung target hạng nhất **Codex CLI / App (`~/.codex/skills`)** qua `--codex`, `--target codex`, `--target all` (4 đích toàn cục) và auto-detection cho `--check` / `--update` / `--uninstall`, hỗ trợ `$CODEX_HOME`, bỏ qua `agents/` & `plugins/` không tương thích (`"agents": []`, `"plugins": []` trong `.neonskill.json`), và khóa bảo vệ tuyệt đối `~/.codex/skills/.system/`, `config.toml`, `hooks.json`, `auth.json`, `plugins/` và SQLite state.
- **`v2.9.1`**: Bổ sung **Allowlisted Model Capability Check & Graceful Fallback (`available ∩ allowed`)** — kiểm tra capability thực tế (`orchestrator_capabilities`, `ORCA agent installed --json`, runtime options) giao với `Allowed Models` trong `AGENTS.md` để không crash vì `Unknown model ID: gemini-4-neon`, tự fallback theo thứ tự an toàn (`Gemini 4 Neon · HIGH` → `Claude Opus` / `Codex` → `Carbon · HIGH` → `Hydrogen · HIGH`), khóa cứng không hạ cấp xuống `flash_lite` hoặc provider ngoài danh sách (Hard Stop nếu giao rỗng), và thêm cơ chế release-and-retry trong Orca (`worker-release` + dọn worktree dư).
- **`v2.9.0`**: Bổ sung bộ tài liệu tiếng Việt chuẩn hóa — [docs/GUIDE.md](./docs/GUIDE.md) (Playbook A→Z theo 3 môi trường Antigravity, Orca, Claude Code) & [docs/CHEATSHEET.md](./docs/CHEATSHEET.md) (Prompt mẫu + bảng Troubleshooting), tinh gọn `README.md` thành doorway 5 phút, và mở `neonskill --guide` / `--cheatsheet` (`guide` / `cheatsheet`) ngay trên CLI mà không tăng số lượng skill.
- **`v2.8.x`**: `v2.8.1` thêm **Brief Rewrite** giữa các vòng sửa lỗi (`neon-fix`, `neon-teamwork`, `neon-slice`) và **Anti-Tool-Bloat / Focused Toolsets** (`neon-teamwork`, `neon-plan`, `neon-init`); `v2.8.0` thêm chế độ tiền-spec tùy chọn **Discovery Map (`Fog of war`)** (`MAP.md`, Sharpness Test, tích hợp `deep-research` & `orca bot item`) trong `neon-plan`.
- **`v2.7.x`**: `v2.7.1` thêm target hạng nhất **Claude Code (`~/.claude`)** qua `--claude` / `--target all`; `v2.7.0` thêm skill thứ 11 **`neon-merge`** với dirty target-worktree guard, sync local & dọn worktree Orca/Git/T3 Code an toàn.

---

## Cấu trúc thư mục

```text
neonskill/
├── LICENSE
├── package.json
├── bin/
│   ├── cli.mjs
│   └── neon-update.mjs
├── lib/
│   ├── accelerators.mjs
│   ├── config.mjs
│   ├── spec-parser.mjs
│   ├── review-parser.mjs
│   ├── gate.mjs
│   ├── meditate.mjs
│   ├── routing.mjs
│   ├── drivers.mjs
│   └── runner.mjs
├── install.sh
├── README.md
├── .github/workflows/ci.yml
├── docs/
│   ├── GUIDE.md
│   └── CHEATSHEET.md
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
├── tests/
│   ├── accelerators.test.mjs
│   ├── cli.test.mjs
│   ├── gate.test.mjs
│   ├── meditate.test.mjs
│   ├── runner.test.mjs
│   ├── skill-lint.mjs
│   └── test_eval_scripts.py
└── skills/
    ├── neon-cleanup/
    │   ├── SKILL.md
    │   ├── references/meditate.md
    │   └── scripts/audit-clutter.sh
    ├── neon-init/SKILL.md
    ├── neon-plan/
    │   ├── SKILL.md
    │   └── references/
    │       ├── discovery-map.md
    │       └── spec-audit.md
    ├── neon-slice/SKILL.md
    ├── neon-teamwork/SKILL.md
    ├── neon-review/SKILL.md
    ├── neon-fix/SKILL.md
    ├── neon-ship/SKILL.md
    ├── neon-merge/SKILL.md
    ├── neon-handoff/SKILL.md
    ├── neon-update/SKILL.md
    └── neon-eval/
        ├── SKILL.md
        ├── references/harness-and-evals-guide.md
        └── templates/
            ├── agents/
            ├── autoresearch/
            │   ├── program.md
            │   ├── strategy.md
            │   ├── eval.py
            │   ├── ratchet.py
            │   └── results.tsv
            ├── evals/
            ├── hooks/
            └── team/
```

---

## Credits & Inspirations

- [Google Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) (Apache-2.0) — fresh-context spec audit & anti-drift inspection concepts (`SPEC_AUDIT.md`).
- [Karpathy `autoresearch`](https://github.com/karpathy/autoresearch) — autonomous scalar optimization git-ratchet loop & simplicity discipline (`neon-eval` Autoresearch mode).
- [Matt Pocock](https://github.com/mattpocock) — incremental vertical TDD slice discipline, public-seam assertions, and discovery-map planning patterns.
