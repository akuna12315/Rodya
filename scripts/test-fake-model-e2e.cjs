#!/usr/bin/env node
'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createFakeModelServer } = require('./fake-model-http-server.cjs')

const repository = path.resolve(__dirname, '..')

function waitForCore(child, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let stderr = ''
    const timeout = setTimeout(() => reject(new Error(`Core 启动超时。${stderr}`)), timeoutMs)
    child.once('error', reject)
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.stdout.on('data', chunk => {
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)
      if (!match) return
      clearTimeout(timeout)
      resolve(match[0])
    })
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Core 提前退出 (${code})。${stderr}`)) })
  })
}

async function api(origin, token, pathname, options = {}) {
  const response = await fetch(`${origin}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'X-Dashou-Session': token, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
  })
  const payload = await response.json()
  if (!response.ok || payload.ok === false) throw new Error(`${pathname} 失败：${payload.error?.message || response.status}`)
  return payload.data
}

async function streamAgent(origin, token, body) {
  const response = await fetch(`${origin}/api/v1/agent/stream`, {
    method: 'POST', headers: { 'X-Dashou-Session': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error(`Agent stream HTTP ${response.status}`)
  const text = await response.text()
  const events = text.split(/\r?\n/).filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  const failure = events.find(event => event.type === 'error')
  if (failure) throw new Error(`${failure.code}: ${failure.message}`)
  if (!events.some(event => event.type === 'done')) throw new Error('流中缺少 done 事件。')
  return events
}

async function stopCore(child, origin, token) {
  if (!child || child.exitCode !== null) return
  await fetch(`${origin}/api/v1/system/shutdown`, { method: 'POST', headers: { 'X-Dashou-Session': token, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {})
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, 2_000))
  ])
  if (child.exitCode === null) child.kill()
}

async function runProfile(profile, fakeOrigin, root) {
  const token = `fake-e2e-${profile}`
  const dataDirectory = path.join(root, `data-${profile}`)
  const projectDirectory = path.join(root, `project-${profile}`)
  await fs.mkdir(projectDirectory, { recursive: true })
  await fs.writeFile(path.join(projectDirectory, 'README.md'), '# HTTP E2E\n', 'utf8')
  const child = spawn(process.execPath, ['core/server.cjs'], {
    cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, DASHOU_PORT: '0', DASHOU_SESSION_TOKEN: token, DASHOU_DATA_DIR: dataDirectory,
      DASHOU_NO_OPEN: '1', DASHOU_LLM_BASE_URL: `${fakeOrigin}/${profile}/v1`,
      DASHOU_LLM_API_KEY: 'local-fake-key', DASHOU_LLM_MODEL: `rodya-fake-${profile}`
    }
  })
  let coreOrigin
  try {
    coreOrigin = await waitForCore(child)
    const rootEntry = await api(coreOrigin, token, '/api/v1/workspace/roots', { method: 'POST', body: { path: projectDirectory, kind: 'project', label: `HTTP ${profile}` } })
    await api(coreOrigin, token, '/api/v1/agent/settings', { method: 'PUT', body: { authMode: 'intranet', baseUrl: `${fakeOrigin}/${profile}/v1`, model: `rodya-fake-${profile}`, approvalMode: 'auto' } })
    const events = await streamAgent(coreOrigin, token, { message: '请用一句话说明本次 HTTP 接口测试结果', activeRootId: rootEntry.id })
    const text = events.filter(event => event.type === 'assistant_delta').map(event => event.delta || '').join('')
    const done = events.find(event => event.type === 'done')
    if (!text.includes('假模型 HTTP 链路测试成功')) throw new Error(`回复异常：${text || '(空)'}`)
    if (!done.taskState?.history?.some(item => item.role === 'assistant' && String(item.content || '').includes('假模型 HTTP 链路测试成功'))) throw new Error('回复未正确保存到历史记录。')
    const diagnostics = await api(coreOrigin, token, `/api/v1/runtime/diagnostics?rootId=${encodeURIComponent(rootEntry.id)}`)
    if (!diagnostics.recentLogs.some(item => item.category === 'model')) throw new Error('运行日志中缺少模型事件。')
    return { profile, eventCount: events.length, answer: text, historyItems: done.taskState.history.length, modelLogs: diagnostics.recentLogs.filter(item => item.category === 'model').length }
  } finally {
    if (coreOrigin) await stopCore(child, coreOrigin, token)
    else if (child.exitCode === null) child.kill()
  }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-http-e2e-'))
  const fakeServer = createFakeModelServer({ logger: { log: () => {} } })
  await new Promise((resolve, reject) => fakeServer.once('error', reject).listen(0, '127.0.0.1', resolve))
  const fakeOrigin = `http://127.0.0.1:${fakeServer.address().port}`
  try {
    console.log(`临时假模型：${fakeOrigin}`)
    for (const profile of ['standard', 'strict', 'wrapped', 'sse', 'wrapped-sse']) {
      const result = await runProfile(profile, fakeOrigin, root)
      console.log(`[通过] ${profile.padEnd(11)} events=${result.eventCount} history=${result.historyItems} modelLogs=${result.modelLogs} answer=${result.answer}`)
    }
    console.log('端到端 HTTP 模型测试全部通过。')
  } finally {
    fakeServer.closeAllConnections?.()
    await new Promise(resolve => fakeServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
}

if (require.main === module) main().catch(error => { console.error(`端到端测试失败：${error.message || error}`); process.exitCode = 1 })

module.exports = { streamAgent }
