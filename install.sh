#!/bin/bash
# Vibe Learning：安装，或者更新到最新（支持 macOS 和 Linux，兼容 OpenCode / dsh / Claude Code）。
#
#   curl -fsSL https://raw.githubusercontent.com/YD07-xyt/vibe-learning/main/install.sh | bash
#
# 做的事：
#   1. 确认这台电脑上装了 OpenCode、dsh 或 Claude Code 之一
#   2. 把程序放到 ~/.agents/skills/vibe-learning/（OpenCode 和 dsh 都会自动发现它）
#   3. 找一个 18 版以上的 Node；没有就下载官方的一份，只放在 ~/.vibe-learning/_node/，不动系统
#   4. 运行 setup.mjs：创建启动入口（macOS 应用图标 / Linux .desktop 快捷方式）、启动服务并打开首页
# 学习记录在 ~/.vibe-learning/，更新时不动。
#
# 测试与可选环境变量：
#   VIBE_LEARNING_AGENT（指定后端：opencode / dsh / claude）、VIBE_LEARNING_REPO（GitHub 仓库）、
#   VIBE_LEARNING_SOURCE（从本地文件夹装，不下载）、VIBE_LEARNING_DIR（装到哪）、
#   VIBE_LEARNING_HOME（数据目录）、VIBE_LEARNING_APP_DIR、VIBE_LEARNING_DESKTOP、
#   VIBE_LEARNING_NO_OPEN、VIBE_LEARNING_NODE_DOWNLOAD
set -euo pipefail

# 整个脚本包在 main 里：用 curl … | bash 运行时，bash 先读完整个脚本再执行
main() {

  REPO="${VIBE_LEARNING_REPO:-YD07-xyt/vibe-learning}"
  BRANCH="${VIBE_LEARNING_BRANCH:-main}"
  DIR="${VIBE_LEARNING_DIR:-$HOME/.agents/skills/vibe-learning}"
  DATA="${VIBE_LEARNING_HOME:-$HOME/.vibe-learning}"
  NODE_MAJOR=22

  step() { printf '\n▶ %s\n' "$*"; }
  fail() { printf '\n✗ 没装好：%s\n' "$*" >&2; exit 1; }

  OS="$(uname -s)"
  case "$OS" in
    Darwin|Linux) ;;
    *) fail "Vibe Learning 目前只支持 macOS 和 Linux（当前：$OS）。" ;;
  esac

  # ---------- 1. AI 命令行工具（OpenCode / dsh / Claude Code） ----------
  step "检查 AI 命令行工具"
  find_cli() {
    local name="$1"
    local found
    found="$(command -v "$name" 2>/dev/null || true)"
    if [ -n "$found" ]; then echo "$found"; return; fi
    for c in \
      "$HOME/.opencode/bin/$name" \
      "$HOME/.local/bin/$name" \
      "$HOME/.npm-global/bin/$name" \
      "$HOME/.claude/local/$name" \
      "$HOME/.bun/bin/$name" \
      "/opt/homebrew/bin/$name" \
      "/usr/local/bin/$name"; do
      if [ -x "$c" ]; then echo "$c"; return; fi
    done
  }

  WANT_AGENT="${VIBE_LEARNING_AGENT:-}"
  CLI_NAME=""
  CLI_PATH=""
  if [ -n "$WANT_AGENT" ]; then
    CLI_NAME="$WANT_AGENT"
    CLI_PATH="$(find_cli "$WANT_AGENT")"
    [ -n "$CLI_PATH" ] || fail "找不到指定的命令行工具：$WANT_AGENT。请先装好它，再运行一次。"
  else
    for candidate in opencode dsh claude; do
      p="$(find_cli "$candidate")"
      if [ -n "$p" ]; then
        CLI_NAME="$candidate"
        CLI_PATH="$p"
        break
      fi
    done
    [ -n "$CLI_PATH" ] || fail "这台电脑上找不到 opencode、dsh 或 claude。请先装好其中任意一个并完成登录，再运行一次。"
  fi
  export PATH="$(dirname "$CLI_PATH"):$PATH"
  echo "  找到了 $CLI_NAME：$CLI_PATH"

  # ---------- 2. 程序 ----------
  step "下载 Vibe Learning"
  mkdir -p "$(dirname "$DIR")"
  if [ -e "$DIR" ] && [ ! -f "$DIR/serve.mjs" ]; then
    fail "$DIR 已经有别的东西了（不是 Vibe Learning）。挪走它再运行一次。"
  fi
  can_git() {
    if [ "$OS" = "Darwin" ]; then
      /usr/bin/xcode-select -p >/dev/null 2>&1 && command -v git >/dev/null 2>&1
    else
      command -v git >/dev/null 2>&1
    fi
  }
  copy_dir() {
    local src="$1" dst="$2"
    mkdir -p "$dst"
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete --exclude .git --exclude local "$src/" "$dst/"
    else
      rm -rf "$dst"
      mkdir -p "$dst"
      cp -a "$src/." "$dst/"
      rm -rf "$dst/.git" "$dst/local"
    fi
  }
  if [ -n "${VIBE_LEARNING_SOURCE:-}" ]; then
    copy_dir "$VIBE_LEARNING_SOURCE" "$DIR"
    echo "  从 $VIBE_LEARNING_SOURCE 复制好了"
  elif [ -e "$DIR/.git" ] && can_git; then
    git -C "$DIR" pull --ff-only --quiet || fail "$DIR 里的文件改过，没法自动更新。用 git 自己合并一下，或者删掉这个文件夹再装。"
    echo "  更新好了"
  elif [ ! -e "$DIR" ] && can_git; then
    git clone --quiet --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$DIR" || fail "下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。"
    echo "  下载好了"
  else
    # 没有 git：下载压缩包
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" | tar -xz -C "$TMP" \
      || fail "下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。"
    SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    [ -f "$SRC/serve.mjs" ] || fail "下载下来的东西不对。"
    copy_dir "$SRC" "$DIR"
    echo "  下载好了"
  fi

  # ---------- 3. Node ----------
  step "检查 Node"
  node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; }
  NODE=""
  # VIBE_LEARNING_NODE_DOWNLOAD=1：测试用，不管有没有 Node 都下载一份
  if [ -z "${VIBE_LEARNING_NODE_DOWNLOAD:-}" ]; then
    for n in "$DATA/_node/bin/node" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
      if [ -z "$NODE" ] && [ -n "$n" ] && node_ok "$n"; then NODE="$n"; fi
    done
  fi
  if [ -z "$NODE" ]; then
    case "$OS" in Darwin) NODE_OS=darwin ;; Linux) NODE_OS=linux ;; esac
    case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; x86_64|amd64) ARCH=x64 ;; *) fail "不认识这台电脑的架构：$(uname -m)" ;; esac
    sha256_file() {
      if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
      else shasum -a 256 "$1" | awk '{print $1}'
      fi
    }
    TMPN="$(mktemp -d)"
    got=""
    # 官方源连不上时，换国内的镜像（内容一样，下面会对校验码）
    for base in "https://nodejs.org/dist/latest-v$NODE_MAJOR.x" "https://npmmirror.com/mirrors/node/latest-v$NODE_MAJOR.x"; do
      echo "  没有合适的 Node，从 $(echo "$base" | cut -d/ -f3) 下载一份（只给 Vibe Learning 用）"
      sums="$(curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --max-time 60 "$base/SHASUMS256.txt")" || continue
      file="$(printf '%s\n' "$sums" | awk -v a="$NODE_OS-$ARCH.tar.gz" '$2 ~ a"$" {print $2; exit}')"
      want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2 == f {print $1; exit}')"
      [ -n "$file" ] && [ -n "$want" ] || continue
      curl -fsSL --retry 3 --retry-delay 2 --retry-all-errors --max-time 900 -o "$TMPN/$file" "$base/$file" || continue
      [ "$(sha256_file "$TMPN/$file")" = "$want" ] || { echo "  校验码对不上，换一个源"; continue; }
      got="$TMPN/$file"; break
    done
    [ -n "$got" ] || fail "Node 下载失败，看看网络。也可以自己从 https://nodejs.org 装好 Node，再运行一次。"
    rm -rf "$DATA/_node"; mkdir -p "$DATA/_node"
    tar -xzf "$got" -C "$DATA/_node" --strip-components 1
    rm -rf "$TMPN"
    NODE="$DATA/_node/bin/node"
    node_ok "$NODE" || fail "Node 装上了却运行不了：$NODE"
  fi
  echo "  用这个：${NODE}（$("$NODE" -v)）"

  # ---------- 4. 快捷方式与启动 ----------
  step "配置启动入口，打开首页"
  "$NODE" "$DIR/setup.mjs"
}

main "$@"
