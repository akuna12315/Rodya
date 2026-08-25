#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(tr -d '\r\n' < "$SCRIPT_DIR/VERSION")"
BUILD_ID="$(tr -d '\r\n' < "$SCRIPT_DIR/BUILD_ID")"
INSTALL_BASE="${DASHOU_INSTALL_DIR:-$HOME/.local/opt/dashou}"
[[ "$BUILD_ID" =~ ^[0-9a-f]{12}$ ]] || { echo "错误：安装包 BUILD_ID 无效。" >&2; exit 1; }
FINAL_RELEASE_DIR="$INSTALL_BASE/releases/$VERSION-$BUILD_ID"
STAGING_RELEASE_DIR="$INSTALL_BASE/releases/.install-$VERSION-$BUILD_ID-$$"
RELEASE_DIR="$STAGING_RELEASE_DIR"
CURRENT_LINK="$INSTALL_BASE/current"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dashou"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dashou"
BIN_DIR="$HOME/.local/bin"
SERVICE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ENV_FILE="$CONFIG_DIR/dashou.env"

cleanup() {
  [[ -d "$STAGING_RELEASE_DIR" ]] && rm -rf -- "$STAGING_RELEASE_DIR"
  return 0
}
trap cleanup EXIT

mark_kysec_original() {
  command -v getstatus >/dev/null 2>&1 || return 0
  command -v kysec_set >/dev/null 2>&1 || return 0
  getstatus 2>/dev/null | grep -q 'KySec status: enabled' || return 0
  for target in "$@"; do
    [[ -e "$target" ]] || continue
    target="$(readlink -f "$target")"
    if ! kysec_set -n exectl -v original "$target" >/dev/null 2>&1; then
      echo "错误：KYSEC 无法授权 $target" >&2
      echo "请在安全中心将该文件加入“应用程序执行控制”白名单后重试。" >&2
      exit 1
    fi
  done
}

install_docx_dependencies() {
  local python="${DASHOU_PYTHON:-python3}"
  command -v unzip >/dev/null 2>&1 || {
    echo "错误：Word 导出离线依赖安装需要 unzip。" >&2
    exit 1
  }
  command -v "$python" >/dev/null 2>&1 || {
    echo "错误：Word 导出需要银河麒麟自带的 Python 3.8。" >&2
    exit 1
  }
  local version
  version="$("$python" -c 'import platform; print(platform.python_version())')"
  [[ "$version" == 3.8.* ]] || {
    echo "错误：此安装包的 Word 依赖适配 Python 3.8，当前版本为 $version。" >&2
    exit 1
  }
  rm -rf "$RELEASE_DIR/python-packages"
  mkdir -p "$RELEASE_DIR/python-packages"
  local wheels=("$SCRIPT_DIR"/vendor/python-wheels/*.whl)
  [[ -e "${wheels[0]}" ]] || {
    echo "错误：安装包中没有 Python wheels。" >&2
    exit 1
  }
  # 银河麒麟 KYSEC 会阻止 Python 的 zipfile 直接落盘未标记的 ELF
  # 扩展。先用系统 unzip 解包，再逐个为 .so 设置执行标签。
  local wheel
  for wheel in "${wheels[@]}"; do
    unzip -q -o "$wheel" -d "$RELEASE_DIR/python-packages"
  done
  while IFS= read -r -d '' module; do
    mark_kysec_original "$module"
  done < <(find "$RELEASE_DIR/python-packages" -type f -name '*.so' -print0)
  PYTHONPATH="$RELEASE_DIR/python-packages" "$python" -c \
    'import docx, lxml; assert docx.__version__ == "1.1.2"; print("DOCX_OK")' >/dev/null
}

wait_for_core() {
  local attempts=40
  local port
  local token
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  port="${DASHOU_PORT:-3210}"
  token="${DASHOU_SESSION_TOKEN:-}"
  while (( attempts > 0 )); do
    if curl --silent --fail --max-time 1 \
      -H "X-Dashou-Session: $token" \
      "http://127.0.0.1:${port}/api/v1/agent/settings" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
    attempts=$((attempts - 1))
  done
  return 1
}

if [[ "$(uname -m)" != "x86_64" ]]; then
  echo "错误：此安装包仅支持海光/AMD64/x86_64，当前架构为 $(uname -m)。" >&2
  exit 1
fi

command -v git >/dev/null 2>&1 || {
  echo "错误：未找到 Git。完整的罗佳安装需要 Git 工作流。" >&2
  echo "请先通过麒麟软件源或内网离线仓库安装 git 后重试。" >&2
  exit 1
}
command -v bwrap >/dev/null 2>&1 || {
  echo "错误：沙箱模式需要 Bubblewrap（bwrap）。" >&2
  echo "请先执行 sudo apt install bubblewrap，或从麒麟内网软件源安装后重试。" >&2
  exit 1
}
if ! bwrap --die-with-parent --unshare-all --ro-bind / / -- /bin/true >/dev/null 2>&1; then
  echo "错误：Bubblewrap 已安装，但当前内核或 KYSEC 策略不允许创建沙箱。" >&2
  exit 1
fi

for item in \
  "$SCRIPT_DIR/app/core/server.cjs" \
  "$SCRIPT_DIR/vendor/node-linux-x64.tar.xz" \
  "$SCRIPT_DIR/VERSION" \
  "$SCRIPT_DIR/BUILD_ID" \
  "$SCRIPT_DIR/MANIFEST.json"; do
  [[ -f "$item" ]] || { echo "错误：安装包缺少 $item" >&2; exit 1; }
done

umask 077
rm -rf -- "$STAGING_RELEASE_DIR"
mkdir -p "$RELEASE_DIR/app" "$RELEASE_DIR/runtime" "$CONFIG_DIR" "$DATA_DIR" \
  "$BIN_DIR" "$SERVICE_DIR" "$DESKTOP_DIR"
cp -a "$SCRIPT_DIR/app/." "$RELEASE_DIR/app/"
tar -xJf "$SCRIPT_DIR/vendor/node-linux-x64.tar.xz" \
  -C "$RELEASE_DIR/runtime" --strip-components=1
chmod 0755 "$RELEASE_DIR/runtime/bin/node"
cp "$SCRIPT_DIR/dashouctl" "$RELEASE_DIR/dashouctl"
cp "$SCRIPT_DIR/doctor.sh" "$RELEASE_DIR/doctor.sh"
cp "$SCRIPT_DIR/uninstall.sh" "$RELEASE_DIR/uninstall.sh"
cp "$SCRIPT_DIR/acceptance-test.sh" "$RELEASE_DIR/acceptance-test.sh"
cp "$SCRIPT_DIR/VERSION" "$SCRIPT_DIR/BUILD_ID" "$SCRIPT_DIR/MANIFEST.json" "$RELEASE_DIR/"
chmod 0755 "$RELEASE_DIR/dashouctl" "$RELEASE_DIR/doctor.sh" "$RELEASE_DIR/uninstall.sh" "$RELEASE_DIR/acceptance-test.sh"
install_docx_dependencies

if [[ ! -f "$ENV_FILE" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    SESSION_TOKEN="$(openssl rand -hex 32)"
  else
    SESSION_TOKEN="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  fi
  cat > "$ENV_FILE" <<EOF
DASHOU_PORT=3210
DASHOU_NO_OPEN=1
DASHOU_DATA_DIR=$DATA_DIR
DASHOU_SESSION_TOKEN=$SESSION_TOKEN
DASHOU_SHELL=/bin/bash
DASHOU_LLM_BASE_URL=
DASHOU_LLM_API_KEY=
DASHOU_LLM_MODEL=
EOF
fi
chmod 0600 "$ENV_FILE"
chmod 0700 "$DATA_DIR"
mark_kysec_original "$ENV_FILE"

sed \
  -e "s|@INSTALL_BASE@|$INSTALL_BASE|g" \
  -e "s|@ENV_FILE@|$ENV_FILE|g" \
  -e "s|@USER_BIN@|$BIN_DIR|g" \
  -e "s|@RUNTIME_BIN@|$CURRENT_LINK/runtime/bin|g" \
  "$SCRIPT_DIR/dashou.service.in" > "$SERVICE_DIR/dashou.service"
chmod 0644 "$SERVICE_DIR/dashou.service"

cat > "$BIN_DIR/dashou" <<EOF
#!/usr/bin/env bash
exec "$CURRENT_LINK/dashouctl" "\$@"
EOF
chmod 0755 "$BIN_DIR/dashou"

mark_kysec_original \
  "$RELEASE_DIR/runtime/bin/node" \
  "$RELEASE_DIR/runtime/bin/npm" \
  "$RELEASE_DIR/runtime/bin/npx" \
  "$RELEASE_DIR/runtime/bin/corepack" \
  "$RELEASE_DIR/dashouctl" \
  "$RELEASE_DIR/doctor.sh" \
  "$RELEASE_DIR/uninstall.sh" \
  "$RELEASE_DIR/acceptance-test.sh" \
  "$RELEASE_DIR/app/services/docx_exporter.pyc" \
  "$RELEASE_DIR/app/services/docx_reader.pyc" \
  "$BIN_DIR/dashou"

sed \
  -e "s|@DASHOU_COMMAND@|$BIN_DIR/dashou|g" \
  -e "s|@DASHOU_ICON@|$CURRENT_LINK/app/logo-removebg.png|g" \
  "$SCRIPT_DIR/dashou.desktop.in" > "$DESKTOP_DIR/dashou.desktop"
chmod 0644 "$DESKTOP_DIR/dashou.desktop"

if [[ -d "$FINAL_RELEASE_DIR" ]]; then
  rm -rf -- "$STAGING_RELEASE_DIR"
else
  mv -- "$STAGING_RELEASE_DIR" "$FINAL_RELEASE_DIR"
fi
RELEASE_DIR="$FINAL_RELEASE_DIR"
CURRENT_LINK_TEMP="$INSTALL_BASE/.current-$BUILD_ID-$$"
ln -s "$FINAL_RELEASE_DIR" "$CURRENT_LINK_TEMP"
mv -Tf -- "$CURRENT_LINK_TEMP" "$CURRENT_LINK"

# KYSEC 的执行标签与最终路径绑定。在临时 release 目录中设置的标签，
# 原子移动到 releases/ 后可能恢复为 unknown，因此切换完成后必须复核
# 并重新标记最终路径。
mark_kysec_original \
  "$RELEASE_DIR/runtime/bin/node" \
  "$RELEASE_DIR/runtime/bin/npm" \
  "$RELEASE_DIR/runtime/bin/npx" \
  "$RELEASE_DIR/runtime/bin/corepack" \
  "$RELEASE_DIR/dashouctl" \
  "$RELEASE_DIR/doctor.sh" \
  "$RELEASE_DIR/uninstall.sh" \
  "$RELEASE_DIR/acceptance-test.sh" \
  "$RELEASE_DIR/app/services/docx_exporter.pyc" \
  "$RELEASE_DIR/app/services/docx_reader.pyc"
while IFS= read -r -d '' module; do
  mark_kysec_original "$module"
done < <(find "$RELEASE_DIR/python-packages" -type f -name '*.so' -print0)

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable dashou.service
  systemctl --user restart dashou.service
else
  echo "提示：当前会话没有可用的 systemd 用户服务，将使用后台进程模式。"
  "$CURRENT_LINK/dashouctl" restart
fi

echo "Rodya · 罗佳 $VERSION 已安装。"
echo "管理命令：$BIN_DIR/dashou status|logs|open|doctor|stop|restart"
echo "模型配置：$ENV_FILE（也可以启动后在界面中配置）"
if ! wait_for_core; then
  echo "提示：Core 尚未在 10 秒内就绪，可稍后执行 $BIN_DIR/dashou doctor 查看状态。"
fi
"$CURRENT_LINK/doctor.sh" --brief || true
