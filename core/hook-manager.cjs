const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createCommandOutputCollector } = require('./command-output-decoder.cjs')
const { writePrivateFile } = require('./secure-storage.cjs')

const HOOK_EVENTS = Object.freeze([
  'run.before', 'run.after', 'run.failed',
  'context.compiled',
  'model.before', 'model.after', 'model.failed',
  'tool.policy', 'tool.before', 'tool.after', 'tool.failed',
  'file.before_write', 'file.after_write',
  'git.before_checkpoint', 'git.checkpoint_created',
  'git.before_restore', 'git.restored',
  'git.before_commit', 'git.committed'
])
const HOOK_EVENT_SET = new Set(HOOK_EVENTS)
const MAX_HOOK_OUTPUT = 64 * 1024

function hookError(code, message) { return Object.assign(new Error(message), { code }) }

function terminateHookProcess(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
    killer.unref()
    return
  }
  try { process.kill(-child.pid, 'SIGTERM') } catch { try { child.kill('SIGTERM') } catch {} }
}

function createHookManager({ filePath, getRoots, logger }) {
  let hooks = []
  let saveQueue = Promise.resolve()

  async function load() {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'))
      hooks = Array.isArray(parsed) ? parsed.filter(item => item && HOOK_EVENT_SET.has(item.event)) : []
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Unable to load hooks:', error.message)
      hooks = []
    }
  }

  async function save() {
    saveQueue = saveQueue.then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, JSON.stringify(hooks, null, 2), temporary)
    })
    return saveQueue
  }

  function rootFor(rootId) {
    const root = getRoots().find(item => item.id === rootId && item.kind === 'project')
    if (!root) throw hookError('HOOK_PROJECT_NOT_FOUND', 'Hook 必须关联一个有效的项目目录。')
    return root
  }

  function publicHook(hook) { return { ...hook } }

  function list(rootId = null) {
    return hooks.filter(hook => !rootId || hook.scope === 'global' || hook.rootId === rootId).map(publicHook)
  }

  async function add(input = {}) {
    const event = String(input.event || '').trim()
    const command = String(input.command || '').trim()
    const scope = input.scope === 'global' ? 'global' : 'project'
    if (!HOOK_EVENT_SET.has(event)) throw hookError('INVALID_HOOK_EVENT', '不支持这个 Hook 生命周期事件。')
    if (!command || command.length > 4096) throw hookError('INVALID_HOOK_COMMAND', 'Hook 命令不能为空且不能超过 4096 个字符。')
    if (scope === 'project') rootFor(input.rootId)
    const timeoutMs = Math.max(1000, Math.min(Number(input.timeoutMs) || 60_000, 300_000))
    const hook = {
      id: crypto.randomUUID(),
      label: String(input.label || event).trim().slice(0, 120) || event,
      event,
      command,
      scope,
      rootId: scope === 'project' ? input.rootId : null,
      enabled: input.enabled !== false,
      blocking: Boolean(input.blocking),
      timeoutMs,
      createdAt: new Date().toISOString()
    }
    hooks.push(hook)
    await save()
    await logger?.log('hook', 'hook.added', { id: hook.id, event, scope, rootId: hook.rootId, blocking: hook.blocking })
    return publicHook(hook)
  }

  async function update(id, input = {}) {
    const hook = hooks.find(item => item.id === id)
    if (!hook) throw hookError('HOOK_NOT_FOUND', 'Hook 不存在。')
    if (input.enabled !== undefined) hook.enabled = Boolean(input.enabled)
    if (input.blocking !== undefined) hook.blocking = Boolean(input.blocking)
    if (input.timeoutMs !== undefined) hook.timeoutMs = Math.max(1000, Math.min(Number(input.timeoutMs) || 60_000, 300_000))
    hook.updatedAt = new Date().toISOString()
    await save()
    return publicHook(hook)
  }

  async function remove(id) {
    const index = hooks.findIndex(item => item.id === id)
    if (index < 0) throw hookError('HOOK_NOT_FOUND', 'Hook 不存在。')
    const [removed] = hooks.splice(index, 1)
    await save()
    await logger?.log('hook', 'hook.removed', { id: removed.id, event: removed.event, scope: removed.scope, rootId: removed.rootId })
    return publicHook(removed)
  }

  function executeCommand(hook, cwd, context) {
    return new Promise(resolve => {
      const collector = createCommandOutputCollector(MAX_HOOK_OUTPUT)
      const stdoutCollector = createCommandOutputCollector(MAX_HOOK_OUTPUT)
      const stderrCollector = createCommandOutputCollector(16 * 1024)
      const env = {
        ...process.env,
        LANG: process.env.LANG || 'C.UTF-8',
        LC_ALL: process.env.LC_ALL || 'C.UTF-8',
        DASHOU_HOOK_EVENT: hook.event,
        DASHOU_ROOT_ID: String(context.rootId || ''),
        DASHOU_RUN_ID: String(context.runId || ''),
        DASHOU_TASK_ID: String(context.taskId || ''),
        DASHOU_TOOL_NAME: String(context.toolName || ''),
        DASHOU_FILE_PATH: String(context.path || '')
      }
      const child = spawn(hook.command, {
        cwd,
        env,
        shell: process.platform === 'win32' ? true : (process.env.DASHOU_SHELL || '/bin/bash'),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      })
      let settled = false
      const finish = payload => { if (!settled) { settled = true; clearTimeout(timer); resolve(payload) } }
      const timer = setTimeout(() => { terminateHookProcess(child); const snapshot = collector.snapshot(); finish({ ok: false, status: 'timed_out', exitCode: null, ...snapshot }) }, hook.timeoutMs)
      child.stdout.on('data', chunk => { collector.append('stdout', chunk); stdoutCollector.append('stdout', chunk) })
      child.stderr.on('data', chunk => { collector.append('stderr', chunk); stderrCollector.append('stdout', chunk) })
      child.stdin?.on('error', () => {})
      child.stdin?.end(JSON.stringify(context.policyInput || {}))
      child.once('error', error => finish({ ok: false, status: 'failed', exitCode: null, error: error.message, stdout: stdoutCollector.snapshot().output, stderr: stderrCollector.snapshot().output, ...collector.snapshot() }))
      child.once('close', exitCode => finish({ ok: exitCode === 0, status: exitCode === 0 ? 'succeeded' : 'failed', exitCode, stdout: stdoutCollector.snapshot().output, stderr: stderrCollector.snapshot().output, ...collector.snapshot() }))
    })
  }

  async function run(event, context = {}) {
    if (!HOOK_EVENT_SET.has(event)) throw hookError('INVALID_HOOK_EVENT', '不支持这个 Hook 生命周期事件。')
    const root = rootFor(context.rootId)
    const selected = hooks.filter(hook => hook.enabled && hook.event === event && (hook.scope === 'global' || hook.rootId === context.rootId))
    const executions = []
    for (const hook of selected) {
      const startedAt = Date.now()
      const execution = await executeCommand(hook, root.path, context)
      const record = { hookId: hook.id, label: hook.label, event, blocking: hook.blocking, durationMs: Date.now() - startedAt, ...execution }
      executions.push(record)
      await logger?.log('hook', execution.ok ? 'hook.succeeded' : 'hook.failed', record, { runId: context.runId || null, level: execution.ok ? 'info' : 'warn' })
      if (!execution.ok && hook.blocking) return { ok: false, error: { code: 'HOOK_BLOCKED', message: `Hook“${hook.label}”执行失败，已阻止后续操作。`, details: record }, executions }
    }
    return { ok: true, executions }
  }

  function parsePolicyDecision(execution) {
    const lines = String(execution.stdout || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    let payload = null
    try { payload = JSON.parse(lines.at(-1) || '') } catch {}
    if (!payload || !['allow', 'deny', 'require_approval', 'abstain'].includes(payload.decision)) return null
    return { decision: payload.decision, risk: ['low', 'medium', 'high', 'critical'].includes(payload.risk) ? payload.risk : null, reason: String(payload.reason || '').trim().slice(0, 1000) }
  }

  async function runPolicy(context = {}) {
    const root = rootFor(context.rootId)
    const selected = hooks.filter(hook => hook.enabled && hook.event === 'tool.policy' && (hook.scope === 'global' || hook.rootId === context.rootId))
    const executions = []
    let decision = 'allow'
    let risk = 'low'
    const reasons = []
    const priority = { allow: 0, abstain: 0, require_approval: 1, deny: 2 }
    const riskPriority = { low: 0, medium: 1, high: 2, critical: 3 }
    for (const hook of selected) {
      const startedAt = Date.now()
      const execution = await executeCommand(hook, root.path, context)
      const parsed = execution.ok ? parsePolicyDecision(execution) : null
      const fallback = !execution.ok || !parsed ? (hook.blocking ? { decision: 'require_approval', risk: 'high', reason: `安全 Hook“${hook.label}”失败或返回了无效决策。` } : { decision: 'abstain', risk: 'low', reason: '' }) : parsed
      const record = { hookId: hook.id, label: hook.label, event: hook.event, blocking: hook.blocking, durationMs: Date.now() - startedAt, decision: fallback.decision, risk: fallback.risk, reason: fallback.reason, ok: execution.ok && Boolean(parsed), status: execution.status, exitCode: execution.exitCode }
      executions.push(record)
      if (priority[fallback.decision] > priority[decision]) decision = fallback.decision
      if (riskPriority[fallback.risk] > riskPriority[risk]) risk = fallback.risk
      if (fallback.reason && (['deny', 'require_approval'].includes(fallback.decision) || ['high', 'critical'].includes(fallback.risk))) reasons.push(fallback.reason)
      await logger?.log('policy', 'hook.decision', record, { runId: context.runId || null, level: fallback.decision === 'deny' ? 'warn' : 'info' })
    }
    return { decision: decision === 'abstain' ? 'allow' : decision, risk, reasons, executions }
  }

  return { add, events: () => [...HOOK_EVENTS], list, load, remove, run, runPolicy, update }
}

module.exports = { HOOK_EVENTS, createHookManager }
