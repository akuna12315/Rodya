#!/usr/bin/env node
'use strict'

const http = require('node:http')
const crypto = require('node:crypto')

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index++) {
    const item = argv[index]
    if (!item.startsWith('--')) continue
    const [name, inline] = item.slice(2).split('=', 2)
    if (inline !== undefined) args[name] = inline
    else if (argv[index + 1] && !argv[index + 1].startsWith('--')) args[name] = argv[++index]
    else args[name] = true
  }
  return args
}

function json(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  })
  response.end(body)
}

async function readJson(request, limit = 2 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { status: 400 })
  }
}

function promptText(messages) {
  return (Array.isArray(messages) ? messages : []).map(item => String(item?.content || '')).join('\n')
}

function completionFor(body) {
  const text = promptText(body.messages)
  if (/intent compiler|Required keys: action, goalSummary/i.test(text)) {
    return JSON.stringify({
      action: 'new_goal', goalSummary: '验证本地 HTTP 模型服务', taskTitle: '执行 HTTP 兼容性测试',
      taskType: 'question', constraints: [], acceptanceCriteria: ['收到假模型回复'], relevantTaskIds: [],
      reason: 'fake_http_model', confidence: 0.99
    })
  }
  if (/You are Planner|Coding Agent finite-state machine/i.test(text)) {
    return JSON.stringify({ summary: '验证 HTTP 模型链路', steps: [{ id: 'step-1', title: '调用假模型并检查回复', dependsOn: [], acceptanceCriteria: ['返回成功信息'] }], risks: [], questions: [] })
  }
  if (/You are Reviewer|requirementsCovered|stepCoverage/i.test(text)) {
    return JSON.stringify({ decision: 'pass', summary: '假模型确认链路测试通过。', findings: [], requirementsCovered: true, testsPassed: true, stepCoverage: [{ stepId: 'step-1', status: 'covered', evidence: 'HTTP 请求和响应均成功。' }], nextInstructions: '' })
  }
  return '假模型 HTTP 链路测试成功。'
}

function standardPayload(content) {
  return {
    id: `chatcmpl-fake-${crypto.randomBytes(4).toString('hex')}`,
    object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'rodya-fake-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
  }
}

function writeSse(response, content, wrapper = null) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive'
  })
  const midpoint = Math.max(1, Math.floor(content.length / 2))
  for (const part of [content.slice(0, midpoint), content.slice(midpoint)]) {
    const event = { choices: [{ index: 0, delta: { content: part }, finish_reason: null }] }
    response.write(`data: ${JSON.stringify(wrapper ? { [wrapper]: event } : event)}\n\n`)
  }
  const usage = { choices: [], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } }
  response.write(`data: ${JSON.stringify(wrapper ? { [wrapper]: usage } : usage)}\n\n`)
  response.end('data: [DONE]\n\n')
}

function strictRequestProblem(body) {
  const forbidden = ['response_format', 'temperature', 'stream_options', 'tool_choice', 'stream']
  const field = forbidden.find(name => Object.prototype.hasOwnProperty.call(body, name))
  if (field) return `strict profile does not accept field: ${field}`
  // Compiler and role calls have no tools and can exercise the user-only
  // fallback. The main agent must retain its system safety instructions.
  if (!Array.isArray(body.tools) && body.messages?.some(item => item?.role === 'system')) return 'strict profile only accepts user messages for non-tool requests'
  return ''
}

function createFakeModelServer({ logger = console } = {}) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { ok: true, service: 'rodya-fake-model' })
    if (request.method === 'GET' && /\/v1\/models$/.test(url.pathname)) return json(response, 200, { object: 'list', data: [{ id: 'rodya-fake-model', object: 'model' }] })
    const match = /^\/(standard|strict|wrapped|sse|wrapped-sse)\/v1\/chat\/completions$/.exec(url.pathname)
    if (request.method !== 'POST' || !match) return json(response, 404, { error: { message: 'Use /{profile}/v1/chat/completions.' } })
    const profile = match[1]
    try {
      const body = await readJson(request)
      logger.log?.(`[fake-model] ${profile} model=${String(body.model || '(missing)').slice(0, 80)} fields=${Object.keys(body).sort().join(',')}`)
      if (!body.model || !Array.isArray(body.messages)) return json(response, 422, { error: { message: 'model and messages are required' } })
      if (profile === 'strict') {
        const problem = strictRequestProblem(body)
        if (problem) return json(response, 400, { error: { message: problem } })
      }
      const content = completionFor(body)
      if ((profile === 'sse' || profile === 'wrapped-sse') && body.stream === true) return writeSse(response, content, profile === 'wrapped-sse' ? 'data' : null)
      const payload = standardPayload(content)
      return json(response, 200, (profile === 'wrapped' || profile === 'wrapped-sse') ? { data: payload } : payload)
    } catch (error) {
      return json(response, error.status || 500, { error: { message: error.message || 'fake model error' } })
    }
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const host = String(args.host || '127.0.0.1')
  const port = Math.max(0, Math.min(Number(args.port) || 18080, 65535))
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && args['allow-network'] !== true) {
    throw new Error('默认只允许监听本机；如确需局域网访问，请显式添加 --allow-network。')
  }
  const server = createFakeModelServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
  const address = server.address()
  const origin = `http://${host === '::1' ? '[::1]' : host}:${address.port}`
  console.log(`Rodya 假模型 HTTP 服务已启动：${origin}`)
  console.log(`标准接口：${origin}/standard/v1/chat/completions`)
  console.log(`严格接口：${origin}/strict/v1/chat/completions`)
  console.log(`包装接口：${origin}/wrapped/v1/chat/completions`)
  console.log(`SSE 接口：${origin}/sse/v1/chat/completions`)
  console.log(`包装 SSE：${origin}/wrapped-sse/v1/chat/completions`)
  console.log('模型名称：rodya-fake-model；鉴权方式：内网服务（免密）')
  const close = () => server.close(() => process.exit(0))
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

if (require.main === module) main().catch(error => { console.error(error.message || error); process.exitCode = 1 })

module.exports = { createFakeModelServer, completionFor, strictRequestProblem }
