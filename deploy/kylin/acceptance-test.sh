#!/usr/bin/env bash
set -euo pipefail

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

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
export DASHOU_ACCEPTANCE_ROOT="$HOME/.local/share/dashou-acceptance"

"$CURRENT_LINK/runtime/bin/node" <<'NODE'
const fs = require('node:fs/promises')
const path = require('node:path')

const port = process.env.DASHOU_PORT || '3210'
const token = process.env.DASHOU_SESSION_TOKEN
const projectPath = process.env.DASHOU_ACCEPTANCE_ROOT
const base = `http://127.0.0.1:${port}`
const headers = { 'X-Dashou-Session': token, 'Content-Type': 'application/json' }

async function api(route, method = 'GET', body) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const payload = await response.json()
  if (!response.ok || !payload.ok) throw new Error(`${method} ${route}: ${payload.error?.message || response.status}`)
  return payload.data
}

async function main() {
  await fs.rm(projectPath, { recursive: true, force: true })
  await fs.mkdir(path.join(projectPath, '目录甲'), { recursive: true })
  await fs.writeFile(path.join(projectPath, 'z-last.txt'), 'z\n', 'utf8')
  let root
  const originalSettings = await api('/api/v1/agent/settings')
  try {
    root = await api('/api/v1/workspace/roots', 'POST', {
      path: projectPath,
      label: '麒麟部署验收',
      kind: 'project'
    })
    const listing = await api('/api/v1/workspace/list-directory', 'POST', { rootId: root.id, path: '' })
    if (listing[0]?.type !== 'directory') throw new Error('目录排序未保持“目录优先”')

    const change = await api('/api/v1/changes', 'POST', {
      rootId: root.id,
      path: '中文读写测试.md',
      content: '# 麒麟验收\n\n中文文件读写通过。\n'
    })
    await api('/api/v1/changes/approve', 'POST', { id: change.id })
    const file = await api('/api/v1/workspace/read-file', 'POST', { rootId: root.id, path: '中文读写测试.md' })
    if (!file.content.includes('中文文件读写通过')) throw new Error('中文文件读取内容不一致')

    const git = await api('/api/v1/git/init', 'POST', { rootId: root.id })
    if (!git.initialized) throw new Error('Git 工作流初始化失败')
    const gitStatus = await api(`/api/v1/git/status?rootId=${encodeURIComponent(root.id)}`)
    if (!gitStatus.initialized) throw new Error('Git 状态读取失败')

    const command = await api('/api/v1/commands', 'POST', {
      rootId: root.id,
      command: "printf '命令闭环通过\\n'; node --version"
    })
    await api('/api/v1/commands/approve', 'POST', { id: command.id })
    let terminal = null
    for (let attempt = 0; attempt < 100; attempt++) {
      const commands = await api('/api/v1/commands')
      terminal = commands.find(item => item.id === command.id)
      if (['succeeded', 'failed', 'stopped', 'timed_out'].includes(terminal?.status)) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (terminal?.status !== 'succeeded' || !terminal.output.includes('命令闭环通过') || !terminal.output.includes('v24.18.0')) {
      throw new Error(`命令闭环失败：${terminal?.status || '无状态'} ${terminal?.output || ''}`)
    }

    await api('/api/v1/agent/settings', 'PUT', { approvalMode: 'sandbox' })
    const escapePath = path.join(process.env.HOME, '.config', 'dashou', 'sandbox-escape-test')
    await fs.rm(escapePath, { force: true })
    const sandboxCommand = await api('/api/v1/commands', 'POST', {
      rootId: root.id,
      command: `printf 'ephemeral' > ${JSON.stringify(escapePath)}; echo SANDBOX_ESCAPE_CONTAINED; node --version`
    })
    if (sandboxCommand.executionMode !== 'sandbox') throw new Error('命令未标记为沙箱执行')
    await api('/api/v1/commands/approve', 'POST', { id: sandboxCommand.id })
    let sandboxTerminal = null
    for (let attempt = 0; attempt < 100; attempt++) {
      const commands = await api('/api/v1/commands')
      sandboxTerminal = commands.find(item => item.id === sandboxCommand.id)
      if (['succeeded', 'failed', 'stopped', 'timed_out'].includes(sandboxTerminal?.status)) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (sandboxTerminal?.status !== 'succeeded' || !sandboxTerminal.output.includes('SANDBOX_ESCAPE_CONTAINED') || await fs.stat(escapePath).catch(() => null)) {
      throw new Error(`Bubblewrap 沙箱越界写入验收失败：${sandboxTerminal?.status || '无状态'} ${sandboxTerminal?.output || ''}`)
    }

    const memory = await api('/api/v1/memory/status')
    const html = await fetch(`${base}/?session=${encodeURIComponent(token)}`).then(response => response.text())
    if (!html.includes('<div id="app">')) throw new Error('前端静态页面不可用')
    console.log(JSON.stringify({
      ok: true,
      file: '中文读写测试.md',
      commandStatus: terminal.status,
      commandOutput: terminal.output.trim(),
      memoryMode: memory.mode || memory.backend || 'local',
      git: 'ok',
      sandbox: 'bubblewrap',
      frontend: 'ok'
    }, null, 2))
  } finally {
    await api('/api/v1/agent/settings', 'PUT', { approvalMode: originalSettings.approvalMode }).catch(() => {})
    if (root?.id) await api(`/api/v1/workspace/roots?rootId=${encodeURIComponent(root.id)}`, 'DELETE').catch(() => {})
    await fs.rm(projectPath, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
NODE
