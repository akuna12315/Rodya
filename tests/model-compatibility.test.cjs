const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { compileMessages, readChatCompletion } = require('../core/read-only-agent.cjs')
const { modelLimits, modelTimeoutMs } = require('../core/model-limits.cjs')
const { fetchJsonWithTimeout, fetchWithTimeout } = require('../core/fetch-with-timeout.cjs')
const { createMultiRoleOrchestrator } = require('../core/multi-role-orchestrator.cjs')

test('strict message ordering survives reminders and history compaction without splitting tool pairs', () => {
  const messages = [{ role: 'system', content: 'Core policy' }, { role: 'user', content: 'Do work' }]
  for (let index = 0; index < 20; index++) {
    messages.push({ role: 'assistant', content: null, reasoning_content: 'reason', tool_calls: [{ id: `t${index}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] })
    messages.push({ role: 'tool', tool_call_id: `t${index}`, name: 'read_file', content: JSON.stringify({ data: { path: 'test', text: '证据'.repeat(500) } }) })
  }
  messages.push({ role: 'system', content: 'Latest plan reminder' })
  const original = JSON.stringify(messages)
  const small = compileMessages(messages, { maxContextTokens: 16000 })
  const large = compileMessages(messages, { maxContextTokens: 256000 })
  assert.equal(small.messages.filter(item => item.role === 'system').length, 1)
  assert.equal(small.messages[0].role, 'system')
  assert.match(small.messages[0].content, /Latest plan reminder/)
  assert.ok(small.estimatedTokens < 16000 - 10000)
  assert.ok(small.messages.length < large.messages.length)
  for (let index = 0; index < small.messages.length; index++) {
    if (small.messages[index].role === 'tool') assert.equal(small.messages[index - 1].tool_calls[0].id, small.messages[index].tool_call_id)
  }
  assert.equal(JSON.stringify(messages), original)
  assert.throws(() => compileMessages([{ role: 'system', content: '中'.repeat(20000) }, { role: 'user', content: 'hi' }], { maxContextTokens: 16000 }), { code: 'CONTEXT_BUDGET_EXCEEDED' })
})

test('model limits use saved values and longer slow-model defaults', () => {
  assert.equal(modelLimits({}).modelTimeoutSeconds, 600)
  assert.equal(modelLimits({ maxContextTokens: 64000 }).maxContextTokens, 64000)
  assert.equal(modelTimeoutMs({ modelTimeoutSeconds: 900 }, 'DASHOU_ROLE_TIMEOUT_MS'), 900000)
})

test('timeout and user cancellation cover JSON body consumption after headers arrive', async () => {
  const server = http.createServer((request, response) => { const sse = request.url === '/sse'; response.writeHead(200, { 'Content-Type': sse ? 'text/event-stream' : 'application/json' }); response.flushHeaders(); response.write(sse ? 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n' : '{') })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  try {
    await assert.rejects(() => fetchJsonWithTimeout(url, {}, 150, 'slow body'), { code: 'REQUEST_TIMEOUT' })
    await assert.rejects(() => fetchWithTimeout(`${url}/sse`, {}, 150, 'slow stream', response => readChatCompletion(response)), { code: 'REQUEST_TIMEOUT' })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 100)
    try { await assert.rejects(() => fetchJsonWithTimeout(url, { signal: controller.signal }, 2000, 'cancel body'), { code: 'ABORTED' }) } finally { clearTimeout(timer) }
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})

test('planner timeout falls back once and continues execution without bypassing user pauses', async () => {
  let roleCalls = 0
  let executions = 0
  const events = []
  const runner = createMultiRoleOrchestrator({ roleRunner: { run: async () => { roleCalls++; throw Object.assign(new Error('slow planner'), { code: 'REQUEST_TIMEOUT' }) } }, logger: { log: async () => {} } })
  const result = await runner.run({ message: 'Inspect project', compiledContext: { currentTask: { title: 'Inspect project' } }, onEvent: event => events.push(event), execute: async ({ compiledContext }) => { executions++; assert.equal(compiledContext.executionPlan.steps.length, 1); return { answer: 'waiting', trace: [], timeline: [], rounds: 1, toolRounds: 0, stopReason: 'waiting_user' } } })
  assert.equal(roleCalls, 1)
  assert.equal(executions, 1)
  assert.equal(result.stopReason, 'waiting_user')
  assert.ok(events.some(event => event.status === 'degraded'))
})

test('settings API validates, returns and persists context and timeout configuration', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rodya-model-settings-'))
  const child = spawn(process.execPath, ['core/server.cjs'], { cwd: path.resolve(__dirname, '..'), windowsHide: true, env: { ...process.env, DASHOU_PORT: '0', DASHOU_DATA_DIR: directory, DASHOU_SESSION_TOKEN: 'settings-test', DASHOU_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('startup timeout')), 10000)
      child.once('error', error => { clearTimeout(timeout); reject(error) })
      child.stdout.on('data', chunk => { const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timeout); resolve(match[0]) } })
    })
    const headers = { 'Content-Type': 'application/json', 'X-Dashou-Session': 'settings-test' }
    const saved = await fetch(`${origin}/api/v1/agent/settings`, { method: 'PUT', headers, body: JSON.stringify({ maxContextTokens: 64000, modelTimeoutSeconds: 900 }) }).then(response => response.json())
    assert.equal(saved.ok, true)
    assert.equal(saved.data.maxContextTokens, 64000)
    assert.equal(saved.data.modelTimeoutSeconds, 900)
    const stored = JSON.parse(await fs.readFile(path.join(directory, 'agent-settings.json'), 'utf8'))
    assert.equal(stored.maxContextTokens, 64000)
    assert.equal(stored.modelTimeoutSeconds, 900)
    const bad = await fetch(`${origin}/api/v1/agent/settings`, { method: 'PUT', headers, body: JSON.stringify({ maxContextTokens: 5 }) }).then(response => response.json())
    assert.equal(bad.ok, false)
  } finally {
    if (child.exitCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited }
    await fs.rm(directory, { recursive: true, force: true })
  }
})
