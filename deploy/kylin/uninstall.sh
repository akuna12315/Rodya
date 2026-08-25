#!/usr/bin/env bash
set -euo pipefail

INSTALL_BASE="${DASHOU_INSTALL_DIR:-$HOME/.local/opt/dashou}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/dashou"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/dashou"

systemctl --user disable --now dashou.service 2>/dev/null || true
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/dashou.service"
systemctl --user daemon-reload 2>/dev/null || true
rm -f "$HOME/.local/bin/dashou"
rm -f "${XDG_DATA_HOME:-$HOME/.local/share}/applications/dashou.desktop"
rm -rf "$INSTALL_BASE"

if [[ "${1:-}" == "--purge" ]]; then
  rm -rf "$CONFIG_DIR" "$DATA_DIR" "${XDG_STATE_HOME:-$HOME/.local/state}/dashou"
  echo "罗佳程序、配置与数据已删除。"
else
  echo "罗佳程序已删除；用户配置和数据已保留。使用 --purge 可一并删除。"
fi
