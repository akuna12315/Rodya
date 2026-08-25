#!/usr/bin/env bash
set -u

SELF_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ -n "${DASHOU_INSTALL_ROOT:-}" ]]; then
  INSTALL_BASE="$DASHOU_INSTALL_ROOT"
  CURRENT_LINK="$DASHOU_INSTALL_ROOT"
elif [[ "$(basename "$SELF_DIR")" == "current" ]]; then
  INSTALL_BASE="$(dirname "$SELF_DIR")"
  CURRENT_LINK="$INSTALL_BASE/current"
else
  INSTALL_BASE="$(cd "$SELF_DIR/../.." && pwd)"
  CURRENT_LINK="$INSTALL_BASE/current"
fi
ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/dashou/dashou.env"
FAILURES=0
export PATH="$CURRENT_LINK/runtime/bin:$PATH"

ok() { printf '  [通过] %s\n' "$1"; }
warn() { printf '  [提示] %s\n' "$1"; }
fail() { printf '  [失败] %s\n' "$1"; FAILURES=$((FAILURES + 1)); }

echo "罗佳麒麟环境诊断"
echo "  系统：$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | tr -d '\"' | head -n1)"
echo "  内核：$(uname -sr)"

[[ "$(uname -m)" == "x86_64" ]] && ok "架构为 x86_64（适配海光）" || fail "架构不是 x86_64：$(uname -m)"

if command -v getconf >/dev/null 2>&1; then
  GLIBC="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}')"
  if [[ -n "$GLIBC" ]] && printf '2.28\n%s\n' "$GLIBC" | sort -V -C; then
    ok "glibc $GLIBC（要求不低于 2.28）"
  else
    fail "glibc ${GLIBC:-未知} 低于 Node.js 运行要求 2.28"
  fi
else
  warn "无法读取 glibc 版本"
fi

if [[ -x "$CURRENT_LINK/runtime/bin/node" ]]; then
  ok "内置 Node.js $("$CURRENT_LINK/runtime/bin/node" --version)"
else
  fail "内置 Node.js 不存在或不可执行"
fi
if command -v kysec_get >/dev/null 2>&1 && getstatus 2>/dev/null | grep -q 'KySec status: enabled'; then
  KYSEC_LABEL="$(kysec_get -n exectl "$CURRENT_LINK/runtime/bin/node" 2>/dev/null | awk -F': ' 'END {print $2}')"
  if [[ "$KYSEC_LABEL" == "original" || "$KYSEC_LABEL" == "trusted" || "$KYSEC_LABEL" == "verified" ]]; then
    ok "内置 Node.js 已加入 KYSEC 执行白名单（$KYSEC_LABEL）"
  else
    fail "内置 Node.js 的 KYSEC 标签不可执行：${KYSEC_LABEL:-未知}"
  fi
fi

for command in bash npm tar; do
  command -v "$command" >/dev/null 2>&1 && ok "已安装 $command" || warn "未找到 $command"
done
if command -v bwrap >/dev/null 2>&1 &&
  bwrap --die-with-parent --unshare-all --ro-bind / / -- /bin/true >/dev/null 2>&1; then
  ok "Bubblewrap 沙箱可用（用户命名空间正常）"
else
  fail "Bubblewrap 沙箱不可用，请检查 bubblewrap、用户命名空间和 KYSEC 策略"
fi
if [[ -n "${DASHOU_GIT_BIN:-}" && -x "$DASHOU_GIT_BIN" ]]; then
  ok "已配置 Git（$DASHOU_GIT_BIN）"
elif command -v git >/dev/null 2>&1; then
  ok "已安装 git（Git 工作流可用）"
else
  fail "未找到 git，Git 工作流不可用"
fi
if command -v python3 >/dev/null 2>&1; then
  PYTHON_VERSION="$(python3 -c 'import platform; print(platform.python_version())')"
  [[ "$PYTHON_VERSION" == 3.8.* ]] &&
    ok "系统 Python $PYTHON_VERSION（DOCX 运行时）" ||
    fail "DOCX 离线依赖要求 Python 3.8，当前为 $PYTHON_VERSION"
  DOCX_VERSIONS="$(PYTHONPATH="$CURRENT_LINK/python-packages" python3 -c \
    'import docx, lxml; print(f"python-docx {docx.__version__}, lxml {lxml.__version__}")' 2>/dev/null || true)"
  [[ "$DOCX_VERSIONS" == "python-docx 1.1.2, lxml 6.1.1" ]] &&
    ok "Word 导出依赖可用（$DOCX_VERSIONS）" ||
    fail "Word 导出离线依赖缺失或版本不匹配"
else
  fail "未找到银河麒麟系统 Python 3.8"
fi

if [[ -f "$ENV_FILE" ]]; then
  MODE="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || true)"
  [[ "$MODE" == "600" ]] && ok "配置文件权限为 600" || fail "配置文件权限应为 600，当前为 ${MODE:-未知}"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  PORT="${DASHOU_PORT:-3210}"
  if command -v curl >/dev/null 2>&1 &&
    curl --silent --fail --max-time 3 \
      -H "X-Dashou-Session: ${DASHOU_SESSION_TOKEN}" \
      "http://127.0.0.1:${PORT}/api/v1/agent/settings" >/dev/null; then
    ok "Core API 可访问（仅本机 127.0.0.1:${PORT}）"
  else
    fail "Core API 当前不可访问"
  fi
else
  fail "配置文件不存在：$ENV_FILE"
fi

[[ "$FAILURES" -eq 0 ]] || exit 1
