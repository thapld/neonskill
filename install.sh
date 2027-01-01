#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILLS_SRC="$SCRIPT_DIR/skills"
AGENTS_SRC="$SCRIPT_DIR/agents"
PLUGINS_SRC="$SCRIPT_DIR/plugins"
META_FILENAME=".neonskill.json"

get_repo_version() {
  if [[ -f "$SCRIPT_DIR/package.json" ]]; then
    sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$SCRIPT_DIR/package.json" | head -n 1
  else
    echo "0.0.0"
  fi
}

usage() {
  cat <<'EOF'
Usage:
  ./install.sh --global                    Install into ~/.gemini/config/{skills,agents} (Antigravity / T3 Code)
  ./install.sh --antigravity               Alias for --global
  ./install.sh --orca                      Install into ~/.agents/{skills,agents} (Orca shared universal folder)
  ./install.sh --claude                    Install into ~/.claude/{skills,agents} (Claude Code)
  ./install.sh --codex                     Install into ${CODEX_HOME:-~/.codex}/skills (Codex CLI / App)
  ./install.sh --target <t>                Target for global install: antigravity | orca | universal | claude | codex | all
  ./install.sh --all                       Alias for --target all
  ./install.sh --project [repo-path]       Install into <repo-path>/.agents/{skills,agents} (default: .)
  ./install.sh --with-eval-plugin          Opt in to installing/updating plugins/neon-eval (Antigravity / --project)
  ./install.sh --without-eval-plugin       Opt out / remove plugins/neon-eval during install or update
  ./install.sh --trust-harness [repo-path] Record SHA-256 trust for <repo-path>/team/harness.json
  ./install.sh --only <s1,s2,...>          Target only selected neon-* skills (skips agents/plugins)
  ./install.sh --force                     Back up & replace user-owned agent files (or force downgrade on update)
  ./install.sh --update                    Pull latest main (unless --no-pull) & update auto-detected or explicit target(s)
  ./install.sh --check                     Check installed targets & .neonskill.json versions vs local repo (exit 1 if outdated/legacy)
  ./install.sh --no-pull                   Skip git pull --ff-only during --update (offline or local/dirty clone)
  ./install.sh --no-agents                 Install/update/uninstall without touching agents/verifier.md
  ./install.sh --no-plugins                Install/update/uninstall without touching plugins (e.g. neon-eval)
  ./install.sh --no-agy-fast               Skip installing/updating agy-fast accelerator (Antigravity global)
  ./install.sh --no-ripgrep                Skip installing ripgrep (rg) accelerator (Antigravity global)
  ./install.sh --no-accelerators           Skip both agy-fast and ripgrep accelerators (or NEONSKILL_NO_ACCELERATORS=1)
  ./install.sh --uninstall --target <t>    Remove managed neon-* skills, managed agents & plugins (or --all-detected)
  ./install.sh --all-detected              With --uninstall / --update, operate on all auto-detected targets
  ./install.sh --dry-run                   Preview actions without writing or deleting files
  ./install.sh --symlink                   Symlink instead of copy (for local development)
  ./install.sh --copy                      Force copy even when updating a symlinked target

Docs:
  docs/GUIDE.md                            Full Vietnamese User Guide & Playbook (or: node bin/cli.mjs --guide)
  docs/CHEATSHEET.md                       1-page Quick Reference & Troubleshooting (or: node bin/cli.mjs --cheatsheet)
EOF
}

ACTION="install"
MODE=""
TARGET="antigravity"
TARGET_REPO=""
TRUST_REPO="."
HAS_EXPLICIT_TARGET=0
SAW_GLOBAL_TARGET=0
SAW_PROJECT_TARGET=0
ALL_DETECTED=0
USE_SYMLINK=0
FORCE_COPY=0
FORCE=0
WITH_EVAL_PLUGIN=0
WITHOUT_EVAL_PLUGIN=0
NO_AGENTS=0
NO_PLUGINS=0
NO_AGY_FAST=0
NO_RIPGREP=0
NO_ACCELERATORS=0
NO_PULL=0
DRY_RUN=0
ONLY_RAW=""

normalize_target() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    antigravity|t3|t3-code) echo "antigravity" ;;
    orca|universal) echo "orca" ;;
    claude|claude-code) echo "claude" ;;
    codex|codex-cli) echo "codex" ;;
    all) echo "all" ;;
    *)
      echo "Unknown target: $1 (use antigravity, orca, universal, claude, codex, or all)" >&2
      exit 1
      ;;
  esac
}

get_codex_home() {
  if [[ -n "${CODEX_HOME:-}" ]]; then
    printf '%s\n' "$CODEX_HOME"
  else
    printf '%s\n' "$HOME/.codex"
  fi
}

has_neon_meta() {
  local dir="$1"
  [[ -f "$dir/$META_FILENAME" ]]
}

is_safe_managed_skill_name() {
  local name="$1"
  [[ "$name" =~ ^neon-[a-z0-9-]+$ ]]
}

is_safe_managed_agent_name() {
  local name="$1"
  [[ "$name" =~ ^[a-z0-9-]+\.md$ ]]
}

is_safe_managed_plugin_name() {
  local name="$1"
  [[ "$name" =~ ^neon-[a-z0-9-]+$ ]]
}

array_contains() {
  local needle="$1"
  shift
  local item
  for item in "$@"; do
    if [[ "$item" == "$needle" ]]; then
      return 0
    fi
  done
  return 1
}

compare_semver() {
  local a="${1#v}"
  local b="${2#v}"
  [[ -n "$a" && -n "$b" ]] || return 2
  local IFS='.'
  local -a pa pb
  read -r -a pa <<< "$a"
  read -r -a pb <<< "$b"
  local len="${#pa[@]}"
  if [[ "${#pb[@]}" -gt "$len" ]]; then
    len="${#pb[@]}"
  fi
  local i=0 va vb
  while [[ "$i" -lt "$len" ]]; do
    va="${pa[$i]:-0}"
    vb="${pb[$i]:-0}"
    if [[ ! "$va" =~ ^[0-9]+$ || ! "$vb" =~ ^[0-9]+$ ]]; then
      return 2
    fi
    if [[ "$((10#$va))" -gt "$((10#$vb))" ]]; then
      echo "1"
      return 0
    elif [[ "$((10#$va))" -lt "$((10#$vb))" ]]; then
      echo "-1"
      return 0
    fi
    i=$((i + 1))
  done
  echo "0"
  return 0
}

copy_clean_dir() {
  local src="$1"
  local dst="$2"
  cp -Rp "$src" "$dst"
  find "$dst" \( -name '__pycache__' -o -name '.DS_Store' -o -name '*.pyc' \) -prune -exec rm -rf {} + 2>/dev/null || true
}

read_meta_array() {
  local meta_file="$1"
  local field="$2"
  [[ -f "$meta_file" ]] || return 1
  local raw=""
  if command -v node >/dev/null 2>&1; then
    raw="$(node -e '
      const fs = require("fs");
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const field = process.argv[2];
      if (!data || !Array.isArray(data[field])) process.exit(2);
      for (const s of data[field]) {
        if (typeof s === "string") console.log(s);
      }
    ' "$meta_file" "$field" 2>/dev/null)" || return 1
  elif command -v python3 >/dev/null 2>&1; then
    raw="$(python3 -c '
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    data = json.load(f)
field = sys.argv[2]
if not isinstance(data, dict) or not isinstance(data.get(field), list):
    sys.exit(2)
for s in data[field]:
    if isinstance(s, str):
        print(s)
' "$meta_file" "$field" 2>/dev/null)" || return 1
  else
    raw="$(awk -v target="\"${field}\"" '
      $0 ~ target "[[:space:]]*:" { in_arr=1 }
      in_arr {
        line=$0
        while (match(line, /"[^"]+"/)) {
          token=substr(line, RSTART+1, RLENGTH-2)
          if (token != substr(target, 2, length(target)-2)) print token
          line=substr(line, RSTART+RLENGTH)
        }
        if ($0 ~ /\]/) { in_arr=0; exit }
      }
    ' "$meta_file")"
  fi
  if [[ -n "$raw" ]]; then
    local line
    while IFS= read -r line; do
      [[ -n "$line" ]] && printf '%s\n' "$line"
    done <<< "$raw"
  fi
  return 0
}

has_neon_skills() {
  local dir="$1"
  [[ -d "$dir" && -d "$SKILLS_SRC" ]] || return 1
  local skill_dir name
  for skill_dir in "$SKILLS_SRC"/neon-*; do
    [[ -d "$skill_dir" ]] || continue
    name="$(basename "$skill_dir")"
    if [[ -e "$dir/$name" || -L "$dir/$name" ]]; then
      return 0
    fi
  done
  return 1
}

has_neon_plugins() {
  local dir="$1"
  [[ -n "$dir" && -d "$dir" && -d "$PLUGINS_SRC" ]] || return 1
  local plugin_dir name
  for plugin_dir in "$PLUGINS_SRC"/*; do
    [[ -d "$plugin_dir" && -f "$plugin_dir/plugin.json" ]] || continue
    name="$(basename "$plugin_dir")"
    if [[ -e "$dir/$name" || -L "$dir/$name" ]]; then
      return 0
    fi
  done
  return 1
}

target_uses_symlinks() {
  local dir="$1"
  [[ -d "$dir" && -d "$SKILLS_SRC" ]] || return 1
  local skill_dir name
  for skill_dir in "$SKILLS_SRC"/neon-*; do
    [[ -d "$skill_dir" ]] || continue
    name="$(basename "$skill_dir")"
    if [[ -L "$dir/$name" ]]; then
      return 0
    fi
  done
  return 1
}

count_neon_skills() {
  local dir="$1"
  local count=0
  if [[ -d "$dir" && -d "$SKILLS_SRC" ]]; then
    local skill_dir name
    for skill_dir in "$SKILLS_SRC"/neon-*; do
      [[ -d "$skill_dir" ]] || continue
      name="$(basename "$skill_dir")"
      if [[ -e "$dir/$name" || -L "$dir/$name" ]]; then
        count=$((count + 1))
      fi
    done
  fi
  echo "$count"
}

count_bundled_plugins() {
  local count=0
  if [[ -d "$PLUGINS_SRC" ]]; then
    local plugin_dir
    for plugin_dir in "$PLUGINS_SRC"/*; do
      if [[ -d "$plugin_dir" && -f "$plugin_dir/plugin.json" ]]; then
        count=$((count + 1))
      fi
    done
  fi
  echo "$count"
}

count_installed_plugins() {
  local dir="$1"
  local count=0
  if [[ -n "$dir" && -d "$dir" && -d "$PLUGINS_SRC" ]]; then
    local plugin_dir name
    for plugin_dir in "$PLUGINS_SRC"/*; do
      [[ -d "$plugin_dir" && -f "$plugin_dir/plugin.json" ]] || continue
      name="$(basename "$plugin_dir")"
      if [[ -e "$dir/$name" || -L "$dir/$name" ]]; then
        count=$((count + 1))
      fi
    done
  fi
  echo "$count"
}

list_installed_plugins() {
  local dir="$1"
  local list=""
  if [[ -n "$dir" && -d "$dir" && -d "$PLUGINS_SRC" ]]; then
    local plugin_dir name
    for plugin_dir in "$PLUGINS_SRC"/*; do
      [[ -d "$plugin_dir" && -f "$plugin_dir/plugin.json" ]] || continue
      name="$(basename "$plugin_dir")"
      if [[ -e "$dir/$name" || -L "$dir/$name" ]]; then
        if [[ -n "$list" ]]; then
          list="${list}, ${name}"
        else
          list="${name}"
        fi
      fi
    done
  fi
  echo "$list"
}

read_meta_field() {
  local meta_file="$1"
  local field="$2"
  [[ -f "$meta_file" ]] || return 1
  sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$meta_file" | head -n 1
}

format_json_array() {
  local out="" item
  for item in "$@"; do
    [[ -z "$item" ]] && continue
    if [[ -n "$out" ]]; then
      out="${out},
    \"${item}\""
    else
      out="    \"${item}\""
    fi
  done
  printf '%s' "$out"
}

write_meta_explicit() {
  local skill_dest="$1"
  local version="$2"
  local skills_csv="$3"
  local agents_csv="$4"
  local plugins_csv="$5"
  local meta_file="$skill_dest/$META_FILENAME"
  local updated_at
  updated_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

  local -a s_arr=() a_arr=() p_arr=()
  local IFS=','
  if [[ -n "$skills_csv" ]]; then read -r -a s_arr <<< "$skills_csv"; fi
  if [[ -n "$agents_csv" ]]; then read -r -a a_arr <<< "$agents_csv"; fi
  if [[ -n "$plugins_csv" ]]; then read -r -a p_arr <<< "$plugins_csv"; fi

  local skills_json agents_json plugins_json
  skills_json="$(format_json_array "${s_arr[@]+"${s_arr[@]}"}")"
  agents_json="$(format_json_array "${a_arr[@]+"${a_arr[@]}"}")"
  plugins_json="$(format_json_array "${p_arr[@]+"${p_arr[@]}"}")"

  {
    printf '{\n'
    printf '  "version": "%s",\n' "$version"
    if [[ -n "$skills_json" ]]; then
      printf '  "skills": [\n%s\n  ],\n' "$skills_json"
    else
      printf '  "skills": [],\n'
    fi
    if [[ -n "$agents_json" ]]; then
      printf '  "agents": [\n%s\n  ],\n' "$agents_json"
    else
      printf '  "agents": [],\n'
    fi
    if [[ -n "$plugins_json" ]]; then
      printf '  "plugins": [\n%s\n  ],\n' "$plugins_json"
    else
      printf '  "plugins": [],\n'
    fi
    printf '  "updatedAt": "%s"\n' "$updated_at"
    printf '}\n'
  } > "$meta_file"
}

join_unique_csv() {
  local seen_list="" out="" item
  for item in "$@"; do
    [[ -z "$item" ]] && continue
    case ",$seen_list," in
      *,"$item",*) continue ;;
    esac
    seen_list="${seen_list:+$seen_list,}$item"
    out="${out:+$out,}$item"
  done
  printf '%s' "$out"
}

add_unique_target() {
  local s_dir="$1"
  local a_dir="$2"
  local p_dir="$3"
  local m_mode="$4"
  local existing
  for existing in "${SKILL_DESTS[@]+"${SKILL_DESTS[@]}"}"; do
    if [[ "$existing" == "$s_dir" ]]; then
      return 0
    fi
  done
  SKILL_DESTS+=("$s_dir")
  AGENT_DESTS+=("$a_dir")
  PLUGIN_DESTS+=("$p_dir")
  TARGET_MODES+=("$m_mode")
}

validate_agy_fast_repo() {
  local val="$1"
  [[ -n "$val" ]] || return 1
  [[ "$val" != -* ]] || return 1
  case "$val" in
    https://*|file:///*) ;;
    *) return 1 ;;
  esac
  case "$val" in
    *' '*|*$'\n'*|*$'\r'*|*$'\t'*|*';'*|*'|'*|*'&'*|*'$'*|*'`'*|*"'"*|*'"'*|*'<'*|*'>'*|*'\'*) return 1 ;;
  esac
  if printf '%s' "$val" | LC_ALL=C grep -q '[[:cntrl:]]'; then
    return 1
  fi
  return 0
}

validate_agy_fast_ref() {
  local val="$1"
  [[ -n "$val" ]] || return 1
  [[ "$val" != -* ]] || return 1
  case "$val" in
    *'..'*|*'@{'*) return 1 ;;
  esac
  if printf '%s' "$val" | LC_ALL=C grep -q '[[:cntrl:]]'; then
    return 1
  fi
  if ! printf '%s' "$val" | LC_ALL=C grep -Eq '^[A-Za-z0-9._/-]+$'; then
    return 1
  fi
  return 0
}

read_agy_fast_manifest() {
  local manifest="$1"
  [[ ! -L "$manifest" && -f "$manifest" ]] || return 1
  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      try {
        const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        if (!d || typeof d !== "object" || d.name !== "agy-fast") process.exit(1);
        console.log(typeof d.version === "string" ? d.version.trim() : "");
      } catch {
        process.exit(1);
      }
    ' "$manifest" 2>/dev/null
    return $?
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as f:
        d = json.load(f)
    if not isinstance(d, dict) or d.get("name") != "agy-fast":
        sys.exit(1)
    v = d.get("version")
    print(v.strip() if isinstance(v, str) else "")
except Exception:
    sys.exit(1)
' "$manifest" 2>/dev/null
    return $?
  fi
  return 1
}

read_agy_fast_profile() {
  local plugin_dir="$1"
  [[ ! -L "$plugin_dir" && -d "$plugin_dir" ]] || return 0
  local rules_file="$plugin_dir/rules/AGENTS.md"
  if [[ ! -L "$plugin_dir/rules" && -d "$plugin_dir/rules" && ! -L "$rules_file" && -f "$rules_file" ]]; then
    local profile=""
    profile="$(sed -n 's/.*<!--.*agy-fast:rules-profile=\([a-zA-Z0-9_-]\{1,\}\).*-->.*/\1/p' "$rules_file" | head -n 1 || true)"
    if [[ -n "$profile" ]]; then
      printf '%s' "$profile" | tr '[:upper:]' '[:lower:]'
      return 0
    fi
    if grep -qi '^#[[:space:]]*agy-fast[[:space:]]\{1,\}Compact[[:space:]]\{1,\}Rules' "$rules_file"; then
      printf 'compact'
      return 0
    fi
  fi
  local cfg_file="$plugin_dir/config.json"
  if [[ ! -L "$cfg_file" && -f "$cfg_file" ]] && command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      try {
        const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const p = c && (c.rulesProfile || c.rules_profile || c.profile);
        if (typeof p === "string" && p.trim()) console.log(p.trim().toLowerCase());
      } catch {}
    ' "$cfg_file" 2>/dev/null || true
  fi
  return 0
}

install_ripgrep_best_effort() {
  if command -v rg >/dev/null 2>&1; then
    local rg_ver
    rg_ver="$(rg --version 2>/dev/null | head -n 1 || true)"
    echo "  ripgrep already installed${rg_ver:+ ($rg_ver)}"
    return 0
  fi

  local os_name
  os_name="$(uname -s 2>/dev/null || echo unknown)"
  case "$os_name" in
    Darwin)
      if command -v brew >/dev/null 2>&1; then
        if NONINTERACTIVE=1 HOMEBREW_NO_AUTO_UPDATE=1 brew install ripgrep </dev/null >/dev/null 2>&1; then
          echo "  installed ripgrep via brew"
        else
          echo "  warning: could not install ripgrep via brew. Manual install: brew install ripgrep" >&2
        fi
      else
        echo "  warning: Homebrew (brew) not found for ripgrep. Manual install: brew install ripgrep" >&2
      fi
      ;;
    Linux)
      local uid_val
      uid_val="$(id -u 2>/dev/null || echo 1)"
      if command -v brew >/dev/null 2>&1; then
        if NONINTERACTIVE=1 HOMEBREW_NO_AUTO_UPDATE=1 brew install ripgrep </dev/null >/dev/null 2>&1; then
          echo "  installed ripgrep via brew"
        else
          echo "  warning: could not install ripgrep via brew. Manual install: brew install ripgrep" >&2
        fi
      elif command -v apt-get >/dev/null 2>&1; then
        if [[ "$uid_val" -eq 0 ]]; then
          if DEBIAN_FRONTEND=noninteractive apt-get update </dev/null >/dev/null 2>&1 && DEBIAN_FRONTEND=noninteractive apt-get install -y ripgrep </dev/null >/dev/null 2>&1; then
            echo "  installed ripgrep via apt-get"
          else
            echo "  warning: could not install ripgrep via apt-get. Manual install: sudo apt-get install -y ripgrep" >&2
          fi
        else
          echo "  warning: ripgrep missing (apt-get requires root). Manual install: sudo apt-get install -y ripgrep" >&2
        fi
      elif command -v pacman >/dev/null 2>&1; then
        if [[ "$uid_val" -eq 0 ]]; then
          if pacman -Sy --noconfirm ripgrep </dev/null >/dev/null 2>&1; then
            echo "  installed ripgrep via pacman"
          else
            echo "  warning: could not install ripgrep via pacman. Manual install: sudo pacman -S ripgrep" >&2
          fi
        else
          echo "  warning: ripgrep missing (pacman requires root). Manual install: sudo pacman -S ripgrep" >&2
        fi
      elif command -v dnf >/dev/null 2>&1; then
        if [[ "$uid_val" -eq 0 ]]; then
          if dnf install -y ripgrep </dev/null >/dev/null 2>&1; then
            echo "  installed ripgrep via dnf"
          else
            echo "  warning: could not install ripgrep via dnf. Manual install: sudo dnf install -y ripgrep" >&2
          fi
        else
          echo "  warning: ripgrep missing (dnf requires root). Manual install: sudo dnf install -y ripgrep" >&2
        fi
      else
        echo "  warning: ripgrep missing and no supported package manager found. Manual install: https://github.com/BurntSushi/ripgrep#installation" >&2
      fi
      ;;
    *)
      echo "  warning: ripgrep missing on $os_name. Manual install: https://github.com/BurntSushi/ripgrep#installation" >&2
      ;;
  esac
  return 0
}

install_agy_fast_best_effort() {
  local ag_dir="$HOME/.gemini/config"
  local plugins_dir="$ag_dir/plugins"
  local target_dir="$plugins_dir/agy-fast"
  local default_repo="https://github.com/INK-Q/agy-fast.git"
  local default_ref="v0.4.1"
  local repo="${AGY_FAST_REPO-$default_repo}"
  local ref="${AGY_FAST_REF-$default_ref}"
  local has_explicit_ref=0
  if [[ -n "${AGY_FAST_REF+x}" && -n "${AGY_FAST_REF}" ]]; then
    has_explicit_ref=1
  fi
  local default_hint="git clone --depth 1 --branch $default_ref -- $default_repo /tmp/agy-fast && node /tmp/agy-fast/scripts/install.mjs install --rules-profile compact --swarm-rules off --auto-update off"

  if ! validate_agy_fast_repo "$repo"; then
    echo "  warning: invalid AGY_FAST_REPO; skipping agy-fast install. Manual install: $default_hint" >&2
    return 0
  fi
  if ! validate_agy_fast_ref "$ref"; then
    echo "  warning: invalid AGY_FAST_REF; skipping agy-fast install. Manual install: $default_hint" >&2
    return 0
  fi

  if [[ -L "$ag_dir" || -L "$plugins_dir" || -L "$target_dir" ]]; then
    echo "  warning: refusing symlinked Antigravity plugin path ($target_dir); skipping agy-fast install." >&2
    return 0
  fi

  local existing_ver=""
  if existing_ver="$(read_agy_fast_manifest "$target_dir/plugin.json")"; then
    local target_ver="${ref#v}"
    local installed_ver="${existing_ver#v}"
    if [[ "$ACTION" != "update" ]]; then
      echo "  agy-fast already installed${existing_ver:+ (v$existing_ver)}"
      return 0
    fi
    if [[ -n "$installed_ver" && -n "$target_ver" ]]; then
      if [[ "$has_explicit_ref" -eq 0 ]]; then
        local cmp_res=""
        cmp_res="$(compare_semver "$installed_ver" "$target_ver" || echo "err")"
        if [[ "$cmp_res" == "0" || "$cmp_res" == "1" ]]; then
          echo "  agy-fast already installed${existing_ver:+ (v$existing_ver)}"
          return 0
        fi
      elif [[ "$installed_ver" == "$target_ver" ]]; then
        echo "  agy-fast already installed${existing_ver:+ (v$existing_ver)}"
        return 0
      fi
    fi
  fi

  if ! command -v git >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
    echo "  warning: git and node are required to install agy-fast. Manual install: git clone --depth 1 --branch $ref -- $repo /tmp/agy-fast && node /tmp/agy-fast/scripts/install.mjs install --rules-profile compact --swarm-rules off --auto-update off" >&2
    return 0
  fi

  if (
    tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/neonskill-agy-fast-XXXXXX")" || exit 1
    cleanup_tmp() {
      if [[ -n "${tmp_dir:-}" && -d "$tmp_dir" ]]; then
        rm -rf -- "$tmp_dir"
      fi
    }
    trap cleanup_tmp EXIT
    trap 'cleanup_tmp; exit 130' INT TERM HUP
    GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never git clone --depth 1 --branch "$ref" -- "$repo" "$tmp_dir" </dev/null >/dev/null 2>&1 || exit 2
    [[ ! -L "$tmp_dir/plugin.json" && -f "$tmp_dir/plugin.json" ]] || exit 3
    read_agy_fast_manifest "$tmp_dir/plugin.json" >/dev/null || exit 3
    [[ ! -L "$tmp_dir/scripts" && -d "$tmp_dir/scripts" && ! -L "$tmp_dir/scripts/install.mjs" && -f "$tmp_dir/scripts/install.mjs" ]] || exit 4
    node "$tmp_dir/scripts/install.mjs" install --rules-profile compact --swarm-rules off --auto-update off </dev/null >/dev/null 2>&1 || exit 5
  ); then
    echo "  installed agy-fast ($ref, compact)"
  else
    echo "  warning: could not install agy-fast ($ref). Manual install: git clone --depth 1 --branch $ref -- $repo /tmp/agy-fast && node /tmp/agy-fast/scripts/install.mjs install --rules-profile compact --swarm-rules off --auto-update off" >&2
  fi
  return 0
}

install_accelerators() {
  if [[ "${NEONSKILL_NO_ACCELERATORS:-0}" == "1" || "$NO_ACCELERATORS" -eq 1 ]]; then
    if [[ "${NEONSKILL_NO_ACCELERATORS:-0}" == "1" ]]; then
      echo "  accelerators: skipped (NEONSKILL_NO_ACCELERATORS=1)"
    fi
    return 0
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    if [[ "$NO_RIPGREP" -eq 1 ]]; then
      echo "[dry-run] Skipping ripgrep (--no-ripgrep)."
    else
      echo "[dry-run] Would install ripgrep if missing."
    fi
    if [[ "$NO_AGY_FAST" -eq 1 ]]; then
      echo "[dry-run] Skipping agy-fast (--no-agy-fast)."
    else
      local default_repo="https://github.com/INK-Q/agy-fast.git"
      local default_ref="v0.4.1"
      local repo="${AGY_FAST_REPO-$default_repo}"
      local ref="${AGY_FAST_REF-$default_ref}"
      local has_explicit_ref=0
      if [[ -n "${AGY_FAST_REF+x}" && -n "${AGY_FAST_REF}" ]]; then
        has_explicit_ref=1
      fi
      local default_hint="git clone --depth 1 --branch $default_ref -- $default_repo /tmp/agy-fast && node /tmp/agy-fast/scripts/install.mjs install --rules-profile compact --swarm-rules off --auto-update off"
      if ! validate_agy_fast_repo "$repo"; then
        echo "[dry-run] warning: invalid AGY_FAST_REPO; skipping agy-fast install. Manual install: $default_hint" >&2
      elif ! validate_agy_fast_ref "$ref"; then
        echo "[dry-run] warning: invalid AGY_FAST_REF; skipping agy-fast install. Manual install: $default_hint" >&2
      else
        local target_dir="$HOME/.gemini/config/plugins/agy-fast"
        local existing_ver=""
        if existing_ver="$(read_agy_fast_manifest "$target_dir/plugin.json")"; then
          local target_ver="${ref#v}"
          local installed_ver="${existing_ver#v}"
          local skip_existing=0
          if [[ "$ACTION" != "update" ]]; then
            skip_existing=1
          elif [[ -n "$installed_ver" && -n "$target_ver" ]]; then
            if [[ "$has_explicit_ref" -eq 0 ]]; then
              local cmp_res=""
              cmp_res="$(compare_semver "$installed_ver" "$target_ver" || echo "err")"
              if [[ "$cmp_res" == "0" || "$cmp_res" == "1" ]]; then
                skip_existing=1
              fi
            elif [[ "$installed_ver" == "$target_ver" ]]; then
              skip_existing=1
            fi
          fi
          if [[ "$skip_existing" -eq 1 ]]; then
            echo "[dry-run] agy-fast${existing_ver:+ v$existing_ver} already installed."
          else
            echo "[dry-run] Would install agy-fast ($ref, compact profile) -> $target_dir"
          fi
        else
          echo "[dry-run] Would install agy-fast ($ref, compact profile) -> $target_dir"
        fi
      fi
    fi
    return 0
  fi

  if [[ "$NO_RIPGREP" -eq 1 ]]; then
    echo "  ripgrep: skipped (--no-ripgrep)"
  else
    install_ripgrep_best_effort
  fi

  if [[ "$NO_AGY_FAST" -eq 1 ]]; then
    echo "  agy-fast: skipped (--no-agy-fast)"
  else
    install_agy_fast_best_effort
  fi
  return 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    install)
      ACTION="install"
      shift
      ;;
    --update|update)
      ACTION="update"
      shift
      ;;
    --check|check)
      ACTION="check"
      shift
      ;;
    --uninstall|uninstall)
      ACTION="uninstall"
      shift
      ;;
    --trust-harness|trust-harness)
      ACTION="trust-harness"
      if [[ $# -ge 2 && "${2:-}" != -* && "$2" != "install" && "$2" != "update" && "$2" != "check" && "$2" != "uninstall" && "$2" != "trust-harness" ]]; then
        TRUST_REPO="$2"
        shift 2
      else
        TRUST_REPO="."
        shift 1
      fi
      ;;
    --trust-harness=*)
      ACTION="trust-harness"
      TRUST_REPO="${1#--trust-harness=}"
      TRUST_REPO="${TRUST_REPO:-.}"
      shift
      ;;
    --global|-g)
      MODE="global"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --antigravity)
      MODE="global"
      TARGET="antigravity"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --orca)
      MODE="global"
      TARGET="orca"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --claude)
      MODE="global"
      TARGET="claude"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --codex)
      MODE="global"
      TARGET="codex"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --all)
      MODE="global"
      TARGET="all"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --all-detected)
      ALL_DETECTED=1
      shift
      ;;
    --target|-t)
      [[ $# -ge 2 ]] || { echo "Error: --target requires one of: antigravity, orca, universal, claude, codex, all" >&2; exit 1; }
      MODE="global"
      TARGET="$(normalize_target "$2")"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift 2
      ;;
    --target=*)
      MODE="global"
      TARGET="$(normalize_target "${1#--target=}")"
      HAS_EXPLICIT_TARGET=1
      SAW_GLOBAL_TARGET=1
      shift
      ;;
    --project|-p)
      MODE="project"
      HAS_EXPLICIT_TARGET=1
      SAW_PROJECT_TARGET=1
      if [[ $# -ge 2 && "${2:-}" != -* && "$2" != "install" && "$2" != "update" && "$2" != "check" && "$2" != "uninstall" && "$2" != "trust-harness" ]]; then
        TARGET_REPO="$2"
        shift 2
      else
        TARGET_REPO="."
        shift 1
      fi
      ;;
    --project=*)
      MODE="project"
      HAS_EXPLICIT_TARGET=1
      SAW_PROJECT_TARGET=1
      TARGET_REPO="${1#--project=}"
      TARGET_REPO="${TARGET_REPO:-.}"
      shift
      ;;
    --only)
      [[ $# -ge 2 && "${2:-}" != -* ]] || { echo "Error: --only requires a comma-separated list of skill names." >&2; exit 1; }
      ONLY_RAW="$2"
      shift 2
      ;;
    --only=*)
      ONLY_RAW="${1#--only=}"
      [[ -n "$ONLY_RAW" ]] || { echo "Error: --only requires at least one skill name." >&2; exit 1; }
      shift
      ;;
    --with-eval-plugin)
      WITH_EVAL_PLUGIN=1
      WITHOUT_EVAL_PLUGIN=0
      shift
      ;;
    --without-eval-plugin)
      WITHOUT_EVAL_PLUGIN=1
      WITH_EVAL_PLUGIN=0
      shift
      ;;
    --force|-f)
      FORCE=1
      shift
      ;;
    --no-agents)
      NO_AGENTS=1
      shift
      ;;
    --no-plugins)
      NO_PLUGINS=1
      shift
      ;;
    --no-agy-fast)
      NO_AGY_FAST=1
      shift
      ;;
    --no-ripgrep)
      NO_RIPGREP=1
      shift
      ;;
    --no-accelerators)
      NO_ACCELERATORS=1
      shift
      ;;
    --no-pull)
      NO_PULL=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --symlink)
      USE_SYMLINK=1
      FORCE_COPY=0
      shift
      ;;
    --copy)
      FORCE_COPY=1
      USE_SYMLINK=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ "$ACTION" == "trust-harness" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] Would trust $TRUST_REPO/team/harness.json"
    exit 0
  fi
  if command -v python3 >/dev/null 2>&1 && [[ -f "$PLUGINS_SRC/neon-eval/hooks/no_done_while_red.py" ]]; then
    exec python3 "$PLUGINS_SRC/neon-eval/hooks/no_done_while_red.py" --trust "$TRUST_REPO"
  elif command -v node >/dev/null 2>&1 && [[ -f "$SCRIPT_DIR/bin/cli.mjs" ]]; then
    exec node "$SCRIPT_DIR/bin/cli.mjs" --trust-harness "$TRUST_REPO"
  else
    echo "Error: python3 or node is required for --trust-harness." >&2
    exit 1
  fi
fi

if [[ "$SAW_PROJECT_TARGET" -eq 1 && "$SAW_GLOBAL_TARGET" -eq 1 ]]; then
  echo "Error: --project cannot be combined with global target flags (--global, --antigravity, --orca, --claude, --codex, --all, --target)." >&2
  exit 1
fi

if [[ "$ALL_DETECTED" -eq 1 && "$HAS_EXPLICIT_TARGET" -eq 1 ]]; then
  echo "Error: --all-detected cannot be combined with explicit target flags (--project, --target, etc.)." >&2
  exit 1
fi

if [[ "$WITH_EVAL_PLUGIN" -eq 1 && "$NO_PLUGINS" -eq 1 ]]; then
  echo "Error: --with-eval-plugin cannot be combined with --no-plugins." >&2
  exit 1
fi

ALL_AVAILABLE_SKILLS=()
if [[ -d "$SKILLS_SRC" ]]; then
  for skill_dir in "$SKILLS_SRC"/neon-*; do
    [[ -d "$skill_dir" ]] || continue
    ALL_AVAILABLE_SKILLS+=("$(basename "$skill_dir")")
  done
fi

ALL_AVAILABLE_AGENTS=()
if [[ -d "$AGENTS_SRC" ]]; then
  for agent_file in "$AGENTS_SRC"/*.md; do
    [[ -e "$agent_file" ]] || continue
    ALL_AVAILABLE_AGENTS+=("$(basename "$agent_file")")
  done
fi

ALL_AVAILABLE_PLUGINS=()
if [[ -d "$PLUGINS_SRC" ]]; then
  for plugin_dir in "$PLUGINS_SRC"/*; do
    [[ -d "$plugin_dir" && -f "$plugin_dir/plugin.json" ]] || continue
    ALL_AVAILABLE_PLUGINS+=("$(basename "$plugin_dir")")
  done
fi

SELECTED_SKILLS=()
HAS_ONLY=0
if [[ -n "$ONLY_RAW" ]]; then
  HAS_ONLY=1
  IFS=',' read -r -a raw_only_arr <<< "$ONLY_RAW"
  for s in "${raw_only_arr[@]+"${raw_only_arr[@]}"}"; do
    s="$(printf '%s' "$s" | tr -d '[:space:]')"
    [[ -z "$s" ]] && continue
    if ! array_contains "$s" "${ALL_AVAILABLE_SKILLS[@]+"${ALL_AVAILABLE_SKILLS[@]}"}"; then
      echo "Error: Unknown skill '$s'." >&2
      exit 1
    fi
    if ! array_contains "$s" "${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}"; then
      SELECTED_SKILLS+=("$s")
    fi
  done
  if [[ "${#SELECTED_SKILLS[@]}" -eq 0 ]]; then
    echo "Error: --only requires at least one valid skill name." >&2
    exit 1
  fi
else
  SELECTED_SKILLS=("${ALL_AVAILABLE_SKILLS[@]+"${ALL_AVAILABLE_SKILLS[@]}"}")
fi

PREFIX=""
if [[ "$DRY_RUN" -eq 1 ]]; then
  PREFIX="[dry-run] "
fi

if [[ "$ACTION" == "update" ]]; then
  if [[ "$NO_PULL" -eq 1 ]]; then
    echo "${PREFIX}Skipping git pull (--no-pull)."
  elif [[ "$DRY_RUN" -eq 1 ]]; then
    echo "${PREFIX}Skipping git pull (--dry-run)."
  elif [[ -e "$SCRIPT_DIR/.git" ]]; then
    if [[ -n "$(git -C "$SCRIPT_DIR" status --porcelain 2>/dev/null || true)" ]]; then
      echo "Warning: local clone ($SCRIPT_DIR) has uncommitted changes; skipping git pull --ff-only." >&2
    else
      echo "Pulling latest updates in $SCRIPT_DIR..."
      if ! git -C "$SCRIPT_DIR" pull --ff-only; then
        echo "Warning: git pull --ff-only failed; continuing with local repository files (use --no-pull to skip)." >&2
      fi
    fi
  fi
fi

REPO_VERSION="$(get_repo_version)"
CODEX_HOME_DIR="$(get_codex_home)"

SKILL_DESTS=()
AGENT_DESTS=()
PLUGIN_DESTS=()
TARGET_MODES=()

resolve_explicit_targets() {
  if [[ "$MODE" == "global" ]]; then
    case "$TARGET" in
      antigravity)
        add_unique_target "$HOME/.gemini/config/skills" "$HOME/.gemini/config/agents" "$HOME/.gemini/config/plugins" "global"
        ;;
      orca)
        add_unique_target "$HOME/.agents/skills" "$HOME/.agents/agents" "" "global"
        ;;
      claude)
        add_unique_target "$HOME/.claude/skills" "$HOME/.claude/agents" "" "global"
        ;;
      codex)
        add_unique_target "$CODEX_HOME_DIR/skills" "" "" "global"
        ;;
      all)
        add_unique_target "$HOME/.gemini/config/skills" "$HOME/.gemini/config/agents" "$HOME/.gemini/config/plugins" "global"
        add_unique_target "$HOME/.agents/skills" "$HOME/.agents/agents" "" "global"
        add_unique_target "$HOME/.claude/skills" "$HOME/.claude/agents" "" "global"
        add_unique_target "$CODEX_HOME_DIR/skills" "" "" "global"
        ;;
    esac
  elif [[ "$MODE" == "project" ]]; then
    if [[ ! -d "$TARGET_REPO" ]]; then
      echo "Error: Target project directory does not exist: $TARGET_REPO" >&2
      exit 1
    fi
    ABS_REPO="$(cd "$TARGET_REPO" && pwd)"
    add_unique_target "$ABS_REPO/.agents/skills" "$ABS_REPO/.agents/agents" "$ABS_REPO/.agents/plugins" "project"
  fi
}

detect_installed_targets() {
  if has_neon_skills "$HOME/.gemini/config/skills" || has_neon_plugins "$HOME/.gemini/config/plugins" || has_neon_meta "$HOME/.gemini/config/skills"; then
    add_unique_target "$HOME/.gemini/config/skills" "$HOME/.gemini/config/agents" "$HOME/.gemini/config/plugins" "global"
  fi
  if has_neon_skills "$HOME/.agents/skills" || has_neon_meta "$HOME/.agents/skills"; then
    add_unique_target "$HOME/.agents/skills" "$HOME/.agents/agents" "" "global"
  fi
  if has_neon_skills "$HOME/.claude/skills" || has_neon_meta "$HOME/.claude/skills"; then
    add_unique_target "$HOME/.claude/skills" "$HOME/.claude/agents" "" "global"
  fi
  if has_neon_skills "$CODEX_HOME_DIR/skills" || has_neon_meta "$CODEX_HOME_DIR/skills"; then
    add_unique_target "$CODEX_HOME_DIR/skills" "" "" "global"
  fi
  if has_neon_skills "$(pwd)/.agents/skills" || has_neon_plugins "$(pwd)/.agents/plugins" || has_neon_meta "$(pwd)/.agents/skills"; then
    add_unique_target "$(pwd)/.agents/skills" "$(pwd)/.agents/agents" "$(pwd)/.agents/plugins" "project"
  fi
}

if [[ "$ACTION" == "check" ]]; then
  if [[ "$HAS_EXPLICIT_TARGET" -eq 1 ]]; then
    resolve_explicit_targets
  else
    add_unique_target "$HOME/.gemini/config/skills" "$HOME/.gemini/config/agents" "$HOME/.gemini/config/plugins" "global"
    add_unique_target "$HOME/.agents/skills" "$HOME/.agents/agents" "" "global"
    add_unique_target "$HOME/.claude/skills" "$HOME/.claude/agents" "" "global"
    add_unique_target "$CODEX_HOME_DIR/skills" "" "" "global"
    add_unique_target "$(pwd)/.agents/skills" "$(pwd)/.agents/agents" "$(pwd)/.agents/plugins" "project"
  fi

  bundled_count="${#ALL_AVAILABLE_SKILLS[@]}"
  bundled_plugins_count="${#ALL_AVAILABLE_PLUGINS[@]}"
  echo "neonskill local repo version: v$REPO_VERSION ($bundled_count bundled skills, $bundled_plugins_count bundled plugins)"
  echo ""

  any_installed=0
  needs_update=0
  for idx in "${!SKILL_DESTS[@]}"; do
    SKILL_DEST="${SKILL_DESTS[$idx]}"
    AGENT_DEST="${AGENT_DESTS[$idx]}"
    PLUGIN_DEST="${PLUGIN_DESTS[$idx]}"
    count="$(count_neon_skills "$SKILL_DEST")"
    plugin_count="$(count_installed_plugins "$PLUGIN_DEST")"
    echo "Target: $SKILL_DEST"
    if [[ "$count" -eq 0 && "$plugin_count" -eq 0 ]] && ! has_neon_meta "$SKILL_DEST"; then
      echo "  status:    not installed"
      continue
    fi
    any_installed=1
    meta_file="$SKILL_DEST/$META_FILENAME"
    installed_ver="$(read_meta_field "$meta_file" "version" || true)"
    updated_at="$(read_meta_field "$meta_file" "updatedAt" || true)"
    link_mode="copy"
    if target_uses_symlinks "$SKILL_DEST"; then
      link_mode="symlink"
    fi

    if [[ -z "$installed_ver" ]]; then
      echo "  version:   unknown (legacy — no $META_FILENAME) [outdated -> v$REPO_VERSION]"
      needs_update=1
    else
      cmp_res="$(compare_semver "$installed_ver" "$REPO_VERSION" || echo "err")"
      if [[ "$cmp_res" == "-1" ]]; then
        echo "  version:   v$installed_ver (outdated -> v$REPO_VERSION available)"
        needs_update=1
      elif [[ "$cmp_res" == "1" ]]; then
        echo "  version:   v$installed_ver (ahead of local repo v$REPO_VERSION)"
      elif [[ "$cmp_res" == "0" ]]; then
        echo "  version:   v$installed_ver (matches local repo v$REPO_VERSION)"
      else
        echo "  version:   v$installed_ver (local repo is v$REPO_VERSION)"
        if [[ "$installed_ver" != "$REPO_VERSION" ]]; then
          needs_update=1
        fi
      fi
    fi
    echo "  installed: $count/$bundled_count skills ($link_mode)"
    if [[ -n "$AGENT_DEST" ]]; then
      if [[ -e "$AGENT_DEST/verifier.md" || -L "$AGENT_DEST/verifier.md" ]]; then
        echo "  agent:     verifier.md present"
      else
        echo "  agent:     verifier.md not installed"
      fi
    fi
    if [[ -n "$PLUGIN_DEST" ]]; then
      plugin_names="$(list_installed_plugins "$PLUGIN_DEST")"
      if [[ -n "$plugin_names" ]]; then
        echo "  plugins:   $plugin_names ($plugin_count/$bundled_plugins_count in $PLUGIN_DEST)"
      else
        echo "  plugins:   none (0/$bundled_plugins_count in $PLUGIN_DEST)"
      fi
    fi
    if [[ "$SKILL_DEST" == "$HOME/.gemini/config/skills" ]]; then
      agy_summary="agy-fast missing"
      if [[ ! -L "$HOME/.gemini/config" && ! -L "$PLUGIN_DEST" && ! -L "$PLUGIN_DEST/agy-fast" ]]; then
        if agy_chk_ver="$(read_agy_fast_manifest "$PLUGIN_DEST/agy-fast/plugin.json")"; then
          agy_chk_prof="$(read_agy_fast_profile "$PLUGIN_DEST/agy-fast")"
          agy_summary="agy-fast ${agy_chk_ver:+v$agy_chk_ver}${agy_chk_prof:+ ($agy_chk_prof)}"
          [[ -n "$agy_chk_ver" ]] || agy_summary="agy-fast installed${agy_chk_prof:+ ($agy_chk_prof)}"
        fi
      fi
      rg_summary="ripgrep missing"
      if command -v rg >/dev/null 2>&1; then
        rg_chk_ver="$(rg --version 2>/dev/null | head -n 1 | sed -n 's/.*ripgrep[[:space:]]\{1,\}v\{0,1\}\([0-9][0-9.]*\(-[A-Za-z0-9.]*\)\{0,1\}\).*/\1/p' || true)"
        if [[ -n "$rg_chk_ver" ]]; then
          rg_summary="ripgrep v$rg_chk_ver"
        else
          rg_summary="ripgrep installed"
        fi
      fi
      echo "  accelerators: $agy_summary, $rg_summary"
    fi
    if [[ -n "$updated_at" ]]; then
      echo "  updatedAt: $updated_at"
    fi
  done

  echo ""
  if [[ "$any_installed" -eq 0 ]]; then
    echo "No neonskill installations found. Install with --global, --orca, --claude, --codex, --target all, or --project."
    exit 0
  elif [[ "$needs_update" -eq 1 ]]; then
    echo "Update available. Run: ./install.sh --update"
    exit 1
  else
    echo "All installed targets match v$REPO_VERSION."
    exit 0
  fi
fi

if [[ "$ACTION" == "uninstall" && "$HAS_EXPLICIT_TARGET" -eq 0 && "$ALL_DETECTED" -eq 0 ]]; then
  detect_installed_targets
  echo "Error: --uninstall requires an explicit target (--target <t>, --antigravity, --orca, --claude, --codex, --all, --project [dir], or --all-detected)." >&2
  if [[ "${#SKILL_DESTS[@]}" -gt 0 ]]; then
    echo "Detected installations:" >&2
    for s_dir in "${SKILL_DESTS[@]}"; do
      echo "  - $s_dir" >&2
    done
  fi
  exit 1
fi

if [[ ( "$ACTION" == "update" && "$HAS_EXPLICIT_TARGET" -eq 0 ) || ( "$ACTION" == "uninstall" && "$ALL_DETECTED" -eq 1 ) ]]; then
  detect_installed_targets
  if [[ "${#SKILL_DESTS[@]}" -eq 0 ]]; then
    echo "No existing neonskill installations found in ~/.gemini/config/skills, ~/.agents/skills, ~/.claude/skills, $CODEX_HOME_DIR/skills, or $(pwd)/.agents/skills."
    if [[ "$ACTION" == "update" ]]; then
      echo "Install first with --global, --orca, --claude, --codex, --target all, or --project."
    fi
    exit 0
  fi
else
  if [[ -z "$MODE" ]]; then
    usage
    exit 1
  fi
  resolve_explicit_targets
fi

for idx in "${!SKILL_DESTS[@]}"; do
  SKILL_DEST="${SKILL_DESTS[$idx]}"
  AGENT_DEST="${AGENT_DESTS[$idx]}"
  PLUGIN_DEST="${PLUGIN_DESTS[$idx]}"
  TARGET_MODE="${TARGET_MODES[$idx]}"
  meta_file="$SKILL_DEST/$META_FILENAME"

  PREV_SKILLS=()
  PREV_AGENTS=()
  PREV_PLUGINS=()
  PREV_VERSION=""
  HAS_PREV_META=0
  if [[ -f "$meta_file" ]]; then
    HAS_PREV_META=1
    PREV_VERSION="$(read_meta_field "$meta_file" "version" || true)"
    if meta_out="$(read_meta_array "$meta_file" "skills")"; then
      while IFS= read -r line; do
        [[ -n "$line" ]] && PREV_SKILLS+=("$line")
      done <<< "$meta_out"
    fi
    if meta_out="$(read_meta_array "$meta_file" "agents")"; then
      while IFS= read -r line; do
        [[ -n "$line" ]] && PREV_AGENTS+=("$line")
      done <<< "$meta_out"
    fi
    if meta_out="$(read_meta_array "$meta_file" "plugins")"; then
      while IFS= read -r line; do
        [[ -n "$line" ]] && PREV_PLUGINS+=("$line")
      done <<< "$meta_out"
    fi
  fi

  if [[ "$ACTION" == "uninstall" ]]; then
    echo "${PREFIX}Removing skills ($TARGET_MODE) from $SKILL_DEST"
    UNINSTALL_SKILLS=()
    if [[ "$HAS_ONLY" -eq 1 ]]; then
      UNINSTALL_SKILLS=("${SELECTED_SKILLS[@]}")
    elif [[ "$HAS_PREV_META" -eq 1 ]]; then
      for name in "${PREV_SKILLS[@]+"${PREV_SKILLS[@]}"}"; do
        if is_safe_managed_skill_name "$name"; then
          UNINSTALL_SKILLS+=("$name")
        else
          echo "  Warning: ignoring unsafe/non-managed skill entry in $META_FILENAME: $name" >&2
        fi
      done
    else
      UNINSTALL_SKILLS=("${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}")
    fi

    for name in "${UNINSTALL_SKILLS[@]+"${UNINSTALL_SKILLS[@]}"}"; do
      if ! is_safe_managed_skill_name "$name"; then
        echo "  skip (unsafe skill name) $name" >&2
        continue
      fi
      dst="$SKILL_DEST/$name"
      if [[ ! -e "$dst" && ! -L "$dst" ]]; then
        echo "  skip (not installed) $name"
      elif [[ "$DRY_RUN" -eq 1 ]]; then
        echo "  would remove $name -> $dst"
      else
        rm -rf "$dst"
        echo "  removed $name -> $dst"
      fi
    done

    if [[ "$NO_AGENTS" -eq 0 && "$HAS_ONLY" -eq 0 && -n "$AGENT_DEST" ]]; then
      UNINSTALL_AGENTS=()
      for name in "${PREV_AGENTS[@]+"${PREV_AGENTS[@]}"}"; do
        if is_safe_managed_agent_name "$name"; then
          UNINSTALL_AGENTS+=("$name")
        fi
      done
      echo "${PREFIX}Removing ${#UNINSTALL_AGENTS[@]} managed agent(s) ($TARGET_MODE) from $AGENT_DEST"
      for name in "${ALL_AVAILABLE_AGENTS[@]+"${ALL_AVAILABLE_AGENTS[@]}"}"; do
        dst="$AGENT_DEST/$name"
        if ! array_contains "$name" "${UNINSTALL_AGENTS[@]+"${UNINSTALL_AGENTS[@]}"}"; then
          if [[ -e "$dst" || -L "$dst" ]]; then
            echo "  skip (not managed by neonskill in $META_FILENAME) $name -> $dst"
          fi
          continue
        fi
        if [[ ! -e "$dst" && ! -L "$dst" ]]; then
          echo "  skip (not installed) $name"
        elif [[ "$DRY_RUN" -eq 1 ]]; then
          echo "  would remove $name -> $dst"
        else
          rm -f "$dst"
          echo "  removed $name -> $dst"
        fi
      done
      for name in "${UNINSTALL_AGENTS[@]+"${UNINSTALL_AGENTS[@]}"}"; do
        if array_contains "$name" "${ALL_AVAILABLE_AGENTS[@]+"${ALL_AVAILABLE_AGENTS[@]}"}"; then
          continue
        fi
        dst="$AGENT_DEST/$name"
        if [[ -e "$dst" || -L "$dst" ]]; then
          if [[ "$DRY_RUN" -eq 1 ]]; then
            echo "  would remove $name -> $dst"
          else
            rm -f "$dst"
            echo "  removed $name -> $dst"
          fi
        fi
      done
    fi

    if [[ "$NO_PLUGINS" -eq 0 && "$HAS_ONLY" -eq 0 && -n "$PLUGIN_DEST" && -d "$PLUGINS_SRC" ]]; then
      UNINSTALL_PLUGINS=()
      if [[ "$HAS_PREV_META" -eq 1 ]]; then
        for name in "${PREV_PLUGINS[@]+"${PREV_PLUGINS[@]}"}"; do
          if is_safe_managed_plugin_name "$name"; then
            UNINSTALL_PLUGINS+=("$name")
          fi
        done
      else
        UNINSTALL_PLUGINS=("${ALL_AVAILABLE_PLUGINS[@]+"${ALL_AVAILABLE_PLUGINS[@]}"}")
      fi
      echo "${PREFIX}Removing ${#UNINSTALL_PLUGINS[@]} plugin(s) ($TARGET_MODE) from $PLUGIN_DEST"
      for name in "${UNINSTALL_PLUGINS[@]+"${UNINSTALL_PLUGINS[@]}"}"; do
        dst="$PLUGIN_DEST/$name"
        if [[ ! -e "$dst" && ! -L "$dst" ]]; then
          echo "  skip (not installed) $name"
        elif [[ "$DRY_RUN" -eq 1 ]]; then
          echo "  would remove $name -> $dst"
        else
          rm -rf "$dst"
          echo "  removed $name -> $dst"
        fi
      done
    fi

    if [[ -e "$meta_file" || -L "$meta_file" ]]; then
      REMAINING_SKILLS=()
      for name in "${PREV_SKILLS[@]+"${PREV_SKILLS[@]}"}"; do
        is_safe_managed_skill_name "$name" || continue
        if array_contains "$name" "${UNINSTALL_SKILLS[@]+"${UNINSTALL_SKILLS[@]}"}"; then
          continue
        fi
        if [[ -e "$SKILL_DEST/$name" || -L "$SKILL_DEST/$name" ]]; then
          REMAINING_SKILLS+=("$name")
        fi
      done

      if [[ "$HAS_ONLY" -eq 0 || "${#REMAINING_SKILLS[@]}" -eq 0 ]]; then
        if [[ "$DRY_RUN" -eq 1 ]]; then
          echo "  would remove $META_FILENAME -> $meta_file"
        else
          rm -f "$meta_file"
          echo "  removed $META_FILENAME -> $meta_file"
        fi
      elif [[ "$DRY_RUN" -eq 0 ]]; then
        REMAINING_AGENTS=()
        for name in "${PREV_AGENTS[@]+"${PREV_AGENTS[@]}"}"; do
          is_safe_managed_agent_name "$name" || continue
          if [[ -n "$AGENT_DEST" && ( -e "$AGENT_DEST/$name" || -L "$AGENT_DEST/$name" ) ]]; then
            REMAINING_AGENTS+=("$name")
          fi
        done
        REMAINING_PLUGINS=()
        for name in "${PREV_PLUGINS[@]+"${PREV_PLUGINS[@]}"}"; do
          is_safe_managed_plugin_name "$name" || continue
          if [[ -n "$PLUGIN_DEST" && ( -e "$PLUGIN_DEST/$name" || -L "$PLUGIN_DEST/$name" ) ]]; then
            REMAINING_PLUGINS+=("$name")
          fi
        done
        s_csv="$(join_unique_csv "${REMAINING_SKILLS[@]+"${REMAINING_SKILLS[@]}"}")"
        a_csv="$(join_unique_csv "${REMAINING_AGENTS[@]+"${REMAINING_AGENTS[@]}"}")"
        p_csv="$(join_unique_csv "${REMAINING_PLUGINS[@]+"${REMAINING_PLUGINS[@]}"}")"
        write_meta_explicit "$SKILL_DEST" "${PREV_VERSION:-$REPO_VERSION}" "$s_csv" "$a_csv" "$p_csv"
        echo "  updated $META_FILENAME -> $meta_file"
      fi
    fi
  else
    if [[ "$ACTION" == "update" && -n "$PREV_VERSION" && "$FORCE" -eq 0 ]]; then
      cmp_res="$(compare_semver "$PREV_VERSION" "$REPO_VERSION" || echo "err")"
      if [[ "$cmp_res" == "1" ]]; then
        echo "Warning: $SKILL_DEST is at newer version v$PREV_VERSION (> local v$REPO_VERSION); skipping downgrade (pass --force to overwrite)." >&2
        continue
      fi
    fi

    target_symlink="$USE_SYMLINK"
    if [[ "$ACTION" == "update" && "$USE_SYMLINK" -eq 0 && "$FORCE_COPY" -eq 0 ]]; then
      if target_uses_symlinks "$SKILL_DEST"; then
        target_symlink=1
      fi
    fi

    if [[ "$ACTION" == "update" ]]; then
      verb="Updating"
      done_verb="updated"
      would_verb="would update"
    else
      verb="Installing"
      done_verb="installed"
      would_verb="would install"
    fi

    echo "${PREFIX}${verb} ${#SELECTED_SKILLS[@]} skill(s) (v${REPO_VERSION}, $TARGET_MODE) -> $SKILL_DEST"
    if [[ "$DRY_RUN" -eq 0 ]]; then
      mkdir -p "$SKILL_DEST"
    fi
    for name in "${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}"; do
      skill_dir="$SKILLS_SRC/$name"
      dst="$SKILL_DEST/$name"
      if [[ "$DRY_RUN" -eq 1 ]]; then
        if [[ "$target_symlink" -eq 1 ]]; then
          echo "  would link $name -> $dst"
        else
          echo "  ${would_verb} $name -> $dst"
        fi
      else
        rm -rf "$dst"
        if [[ "$target_symlink" -eq 1 ]]; then
          ln -s "$skill_dir" "$dst"
          echo "  linked $name -> $dst"
        else
          copy_clean_dir "$skill_dir" "$dst"
          echo "  ${done_verb} $name -> $dst"
        fi
      fi
    done

    if [[ "$ACTION" == "update" && "$HAS_ONLY" -eq 0 && "${#PREV_SKILLS[@]}" -gt 0 ]]; then
      for name in "${PREV_SKILLS[@]}"; do
        if array_contains "$name" "${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}"; then
          continue
        fi
        if ! is_safe_managed_skill_name "$name"; then
          echo "  skip orphan cleanup (unsafe or non-neon skill name) $name" >&2
          continue
        fi
        dst="$SKILL_DEST/$name"
        if [[ -e "$dst" || -L "$dst" ]]; then
          if [[ "$DRY_RUN" -eq 1 ]]; then
            echo "  would remove orphan skill $name -> $dst"
          else
            rm -rf "$dst"
            echo "  removed orphan skill $name -> $dst"
          fi
        fi
      done
    fi

    NEXT_MANAGED_AGENTS=()
    if [[ "$NO_AGENTS" -eq 0 && "$HAS_ONLY" -eq 0 && -n "$AGENT_DEST" && -d "$AGENTS_SRC" ]]; then
      echo "${PREFIX}${verb} ${#ALL_AVAILABLE_AGENTS[@]} agent(s) ($TARGET_MODE) -> $AGENT_DEST"
      if [[ "$DRY_RUN" -eq 0 ]]; then
        mkdir -p "$AGENT_DEST"
      fi
      for name in "${ALL_AVAILABLE_AGENTS[@]+"${ALL_AVAILABLE_AGENTS[@]}"}"; do
        agent_file="$AGENTS_SRC/$name"
        dst="$AGENT_DEST/$name"
        exists_now=0
        if [[ -e "$dst" || -L "$dst" ]]; then
          exists_now=1
        fi
        managed_before=0
        if array_contains "$name" "${PREV_AGENTS[@]+"${PREV_AGENTS[@]}"}"; then
          managed_before=1
        fi

        if [[ "$exists_now" -eq 1 && "$managed_before" -eq 0 && "$FORCE" -eq 0 ]]; then
          echo "  warning: skipped $name -> $dst (existing user-owned file not managed in $META_FILENAME; pass --force to back up and replace)" >&2
          continue
        fi

        if [[ "$exists_now" -eq 1 && "$managed_before" -eq 0 && "$FORCE" -eq 1 ]]; then
          stamp="$(date -u +"%Y%m%dT%H%M%SZ")"
          backup_path="${dst}.bak-${stamp}"
          if [[ "$DRY_RUN" -eq 1 ]]; then
            echo "  would back up $name -> $backup_path and replace -> $dst"
          else
            mv "$dst" "$backup_path"
            if [[ "$target_symlink" -eq 1 ]]; then
              ln -s "$agent_file" "$dst"
              echo "  backed up $name -> $backup_path and linked -> $dst"
            else
              cp "$agent_file" "$dst"
              echo "  backed up $name -> $backup_path and ${done_verb} -> $dst"
            fi
          fi
          NEXT_MANAGED_AGENTS+=("$name")
          continue
        fi

        if [[ "$DRY_RUN" -eq 1 ]]; then
          if [[ "$target_symlink" -eq 1 ]]; then
            echo "  would link $name -> $dst"
          else
            echo "  ${would_verb} $name -> $dst"
          fi
        else
          rm -rf "$dst"
          if [[ "$target_symlink" -eq 1 ]]; then
            ln -s "$agent_file" "$dst"
            echo "  linked $name -> $dst"
          else
            cp "$agent_file" "$dst"
            echo "  ${done_verb} $name -> $dst"
          fi
        fi
        NEXT_MANAGED_AGENTS+=("$name")
      done

      if [[ "$ACTION" == "update" && "${#PREV_AGENTS[@]}" -gt 0 ]]; then
        for name in "${PREV_AGENTS[@]}"; do
          if array_contains "$name" "${ALL_AVAILABLE_AGENTS[@]+"${ALL_AVAILABLE_AGENTS[@]}"}"; then
            continue
          fi
          is_safe_managed_agent_name "$name" || continue
          dst="$AGENT_DEST/$name"
          if [[ -e "$dst" || -L "$dst" ]]; then
            if [[ "$DRY_RUN" -eq 1 ]]; then
              echo "  would remove orphan agent $name -> $dst"
            else
              rm -f "$dst"
              echo "  removed orphan agent $name -> $dst"
            fi
          fi
        done
      fi
    elif [[ -n "$AGENT_DEST" ]]; then
      for name in "${PREV_AGENTS[@]+"${PREV_AGENTS[@]}"}"; do
        is_safe_managed_agent_name "$name" || continue
        if [[ -e "$AGENT_DEST/$name" || -L "$AGENT_DEST/$name" ]]; then
          NEXT_MANAGED_AGENTS+=("$name")
        fi
      done
    fi

    NEXT_MANAGED_PLUGINS=()
    if [[ "$NO_PLUGINS" -eq 0 && "$HAS_ONLY" -eq 0 && -n "$PLUGIN_DEST" && -d "$PLUGINS_SRC" ]]; then
      SELECTED_PLUGINS=()
      for name in "${ALL_AVAILABLE_PLUGINS[@]+"${ALL_AVAILABLE_PLUGINS[@]}"}"; do
        if [[ "$name" == "neon-eval" ]]; then
          if [[ "$WITHOUT_EVAL_PLUGIN" -eq 1 ]]; then
            continue
          fi
          if [[ "$WITH_EVAL_PLUGIN" -eq 1 ]] || array_contains "neon-eval" "${PREV_PLUGINS[@]+"${PREV_PLUGINS[@]}"}"; then
            SELECTED_PLUGINS+=("$name")
          fi
        else
          SELECTED_PLUGINS+=("$name")
        fi
      done

      if [[ "$WITHOUT_EVAL_PLUGIN" -eq 1 ]]; then
        dst="$PLUGIN_DEST/neon-eval"
        if [[ -e "$dst" || -L "$dst" ]]; then
          if [[ "$DRY_RUN" -eq 1 ]]; then
            echo "  would remove neon-eval (--without-eval-plugin) -> $dst"
          else
            rm -rf "$dst"
            echo "  removed neon-eval (--without-eval-plugin) -> $dst"
          fi
        fi
      elif array_contains "neon-eval" "${ALL_AVAILABLE_PLUGINS[@]+"${ALL_AVAILABLE_PLUGINS[@]}"}" && ! array_contains "neon-eval" "${SELECTED_PLUGINS[@]+"${SELECTED_PLUGINS[@]}"}"; then
        echo "  skip opt-in plugin neon-eval (pass --with-eval-plugin to install)"
      fi

      if [[ "${#SELECTED_PLUGINS[@]}" -gt 0 ]]; then
        echo "${PREFIX}${verb} ${#SELECTED_PLUGINS[@]} plugin(s) ($TARGET_MODE) -> $PLUGIN_DEST"
        if [[ "$DRY_RUN" -eq 0 ]]; then
          mkdir -p "$PLUGIN_DEST"
        fi
        for name in "${SELECTED_PLUGINS[@]}"; do
          plugin_dir="$PLUGINS_SRC/$name"
          dst="$PLUGIN_DEST/$name"
          if [[ "$DRY_RUN" -eq 1 ]]; then
            if [[ "$target_symlink" -eq 1 ]]; then
              echo "  would link $name -> $dst"
            else
              echo "  ${would_verb} $name -> $dst"
            fi
          else
            rm -rf "$dst"
            if [[ "$target_symlink" -eq 1 ]]; then
              ln -s "$plugin_dir" "$dst"
              echo "  linked $name -> $dst"
            else
              copy_clean_dir "$plugin_dir" "$dst"
              echo "  ${done_verb} $name -> $dst"
            fi
          fi
          NEXT_MANAGED_PLUGINS+=("$name")
        done
      fi

      if [[ "$ACTION" == "update" && "${#PREV_PLUGINS[@]}" -gt 0 ]]; then
        for name in "${PREV_PLUGINS[@]}"; do
          if array_contains "$name" "${ALL_AVAILABLE_PLUGINS[@]+"${ALL_AVAILABLE_PLUGINS[@]}"}"; then
            continue
          fi
          is_safe_managed_plugin_name "$name" || continue
          dst="$PLUGIN_DEST/$name"
          if [[ -e "$dst" || -L "$dst" ]]; then
            if [[ "$DRY_RUN" -eq 1 ]]; then
              echo "  would remove orphan plugin $name -> $dst"
            else
              rm -rf "$dst"
              echo "  removed orphan plugin $name -> $dst"
            fi
          fi
        done
      fi
    elif [[ -n "$PLUGIN_DEST" ]]; then
      remove_eval_on_opt_out=0
      if [[ "$HAS_ONLY" -eq 0 && ( "$NO_PLUGINS" -eq 1 || "$WITHOUT_EVAL_PLUGIN" -eq 1 ) ]] && array_contains "neon-eval" "${PREV_PLUGINS[@]+"${PREV_PLUGINS[@]}"}"; then
        remove_eval_on_opt_out=1
        dst="$PLUGIN_DEST/neon-eval"
        flag_label="--no-plugins"
        if [[ "$WITHOUT_EVAL_PLUGIN" -eq 1 ]]; then
          flag_label="--without-eval-plugin"
        fi
        if [[ -e "$dst" || -L "$dst" ]]; then
          if [[ "$DRY_RUN" -eq 1 ]]; then
            echo "  would remove neon-eval ($flag_label) -> $dst"
          else
            rm -rf "$dst"
            echo "  removed neon-eval ($flag_label) -> $dst"
          fi
        fi
      fi
      for name in "${PREV_PLUGINS[@]+"${PREV_PLUGINS[@]}"}"; do
        if [[ "$remove_eval_on_opt_out" -eq 1 && "$name" == "neon-eval" ]]; then
          continue
        fi
        is_safe_managed_plugin_name "$name" || continue
        if [[ -e "$PLUGIN_DEST/$name" || -L "$PLUGIN_DEST/$name" ]]; then
          NEXT_MANAGED_PLUGINS+=("$name")
        fi
      done
    fi

    NEXT_MANAGED_SKILLS=()
    if [[ "$HAS_ONLY" -eq 1 ]]; then
      for name in "${PREV_SKILLS[@]+"${PREV_SKILLS[@]}"}"; do
        is_safe_managed_skill_name "$name" || continue
        if [[ -e "$SKILL_DEST/$name" || -L "$SKILL_DEST/$name" ]]; then
          NEXT_MANAGED_SKILLS+=("$name")
        fi
      done
      for name in "${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}"; do
        NEXT_MANAGED_SKILLS+=("$name")
      done
    else
      NEXT_MANAGED_SKILLS=("${SELECTED_SKILLS[@]+"${SELECTED_SKILLS[@]}"}")
    fi

    if [[ "$DRY_RUN" -eq 1 ]]; then
      echo "  would write $META_FILENAME (v${REPO_VERSION}) -> $meta_file"
    else
      s_csv="$(join_unique_csv "${NEXT_MANAGED_SKILLS[@]+"${NEXT_MANAGED_SKILLS[@]}"}")"
      a_csv="$(join_unique_csv "${NEXT_MANAGED_AGENTS[@]+"${NEXT_MANAGED_AGENTS[@]}"}")"
      p_csv="$(join_unique_csv "${NEXT_MANAGED_PLUGINS[@]+"${NEXT_MANAGED_PLUGINS[@]}"}")"
      write_meta_explicit "$SKILL_DEST" "$REPO_VERSION" "$s_csv" "$a_csv" "$p_csv"
      echo "  wrote $META_FILENAME (v${REPO_VERSION}) -> $meta_file"
    fi

    if [[ "$TARGET_MODE" == "global" && "$SKILL_DEST" == "$HOME/.gemini/config/skills" && "$HAS_ONLY" -eq 0 && "$NO_ACCELERATORS" -eq 0 ]]; then
      install_accelerators
    fi
  fi
done

if [[ "$NO_AGENTS" -eq 1 ]]; then
  echo "${PREFIX}Skipped agents (--no-agents)."
fi
if [[ "$NO_PLUGINS" -eq 1 ]]; then
  echo "${PREFIX}Skipped plugins (--no-plugins)."
fi
if [[ "$NO_ACCELERATORS" -eq 1 ]]; then
  echo "${PREFIX}Skipped accelerators (--no-accelerators)."
fi
if [[ "$HAS_ONLY" -eq 1 ]]; then
  echo "${PREFIX}Skipped agents & plugins (--only restricts target to selected skills)."
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "Dry-run complete. No files were written or deleted."
elif [[ "$ACTION" == "uninstall" ]]; then
  echo "Uninstall complete."
else
  echo "Done (v${REPO_VERSION}). Open a new thread/session in Antigravity, T3 Code, Orca, Claude Code, or Codex to load the updated skills & @verifier agent."
fi
