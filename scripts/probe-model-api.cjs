#!/usr/bin/env node
'use strict'

const { fetchWithTimeout } = require('../core/fetch-with-timeout.cjs')

function parseArgs(argv) {
  const result = {}
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    if (!argument.startsWith('--')) continue
    const [rawName, inlineValue] = argument.slice(2).split('=', 2)
    const value = inlineValue === undefined ? argv[index + 1] : inlineValue
    if (inlineValue === undefined && value && !value.startsWith('--')) index++
    result[rawName] = inlineValue === undefined && (!value || value.startsWith('--')) ? true : value
  }
  return result
}

function usage() {
  console.log(`Rodya 模型接口探测器

用法：
  npm run probe:model -- --url http://192.168.1.20:8000 --model 模型名

可选参数：
  --auth intranet|api_key     默认 intranet
  --key-env 环境变量名        默认 DASHOU_PROBE_API_KEY
  --timeout 毫秒              默认 15000

API Key 建议通过环境变量传入，避免写入命令历史：
  $env:DASHOU_PROBE_API_KEY='...'
  npm run probe:model -- --url http://host:port/v1 --model model --auth api_key

脚本只发送固定的“回复 OK”探测消息，不打印密钥，也不打印完整模型回复。`)
}

function normalizeInputUrl(value) {
  let input = String(value || '').trim()
  if (!input) throw new Error('缺少 --url。')
  if (!/^https?:\/\//i.test(input)) input = `http://${input}`
  const parsed = new URL(input)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('URL 只支持 http:// 或 https://。')
  if (parsed.username || parsed.password) throw new Error('URL 中不能包含用户名或密码。')
  parsed.hash = ''
  return parsed.toString().replace(/\/$/, '')
}

function candidateEndpoints(input) {
  const url = new URL(input)
  const pathname = url.pathname.replace(/\/+$/, '')
  const base = `${url.origin}${pathname}`
  const candidates = []
  const add = value => { if (!candidates.includes(value)) candidates.push(value) }
  if (/\/chat\/completions$/i.test(pathname)) add(base)
  else {
    add(`${base}/chat/completions`)
    if (!/\/v1$/i.test(pathname)) add(`${base}/v1/chat/completions`)
  }
  return candidates
}

function responseShape(payload) {
  if (payload === null) return 'null'
  if (Array.isArray(payload)) return `array[${payload.length}]`
  if (typeof payload !== 'object') return typeof payload
  const keys = Object.keys(payload).slice(0, 12)
  const choice = payload.choices?.[0] || payload.data?.choices?.[0] || payload.result?.choices?.[0]
  const message = choice?.message
  const content = message?.content ?? choice?.text ?? payload.content ?? payload.response ?? payload.output_text
  const contentType = Array.isArray(content) ? 'array' : typeof content
  return `object keys=[${keys.join(', ')}]${choice ? `; choice keys=[${Object.keys(choice).slice(0, 10).join(', ')}]` : ''}${content !== undefined ? `; content=${contentType}` : ''}`
}

function safeError(payload, rawText) {
  const value = payload?.error?.message || payload?.message || payload?.detail || rawText || ''
  return String(value).replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').replace(/[\r\n]+/g, ' ').slice(0, 240)
}

async function probe(endpoint, profile, headers, model, timeoutMs) {
  const messages = [{ role: 'user', content: '这是接口兼容性探测。请只回复 OK。' }]
  const bodies = {
    standard: { model, messages, temperature: 0, stream: false },
    minimal: { model, messages },
    prompt_string: { model, prompt: '这是接口兼容性探测。请只回复 OK。', stream: false }
  }
  try {
    const response = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodies[profile])
    }, timeoutMs, `探测 ${endpoint}`)
    const rawText = await response.text()
    let payload = null
    try { payload = rawText ? JSON.parse(rawText) : null } catch {}
    return {
      ok: response.ok,
      status: response.status,
      contentType: response.headers.get('content-type') || '',
      shape: responseShape(payload),
      error: response.ok ? '' : safeError(payload, rawText)
    }
  } catch (error) {
    return { ok: false, status: 0, contentType: '', shape: '', error: String(error.message || error).slice(0, 240) }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || args.h) return usage()
  const inputUrl = normalizeInputUrl(args.url)
  const model = String(args.model || '').trim()
  if (!model) throw new Error('缺少 --model。')
  const auth = args.auth === 'api_key' ? 'api_key' : 'intranet'
  const keyEnvironment = String(args['key-env'] || 'DASHOU_PROBE_API_KEY')
  const apiKey = String(process.env[keyEnvironment] || '').trim()
  if (auth === 'api_key' && !apiKey) throw new Error(`鉴权模式为 api_key，但环境变量 ${keyEnvironment} 为空。`)
  const timeoutMs = Math.max(1000, Math.min(Number(args.timeout) || 15_000, 120_000))
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
  if (auth === 'api_key') headers.Authorization = `Bearer ${apiKey}`

  console.log(`\n目标：${inputUrl}`)
  console.log(`协议：${new URL(inputUrl).protocol.replace(':', '').toUpperCase()}（请求由 Node 后端发出，不受浏览器 Mixed Content 限制）`)
  console.log(`模型：${model}`)
  console.log(`鉴权：${auth === 'api_key' ? `Bearer（来自 ${keyEnvironment}，不会显示）` : '无 Authorization 请求头'}\n`)

  const results = []
  for (const endpoint of candidateEndpoints(inputUrl)) {
    for (const profile of ['standard', 'minimal']) {
      const outcome = await probe(endpoint, profile, headers, model, timeoutMs)
      results.push({ endpoint, profile, ...outcome })
      const marker = outcome.ok ? '成功' : `失败 ${outcome.status || 'NETWORK'}`
      console.log(`[${marker}] ${profile.padEnd(8)} ${endpoint}`)
      console.log(`  响应：${outcome.shape || outcome.error || '(空)'}`)
      if (outcome.error && outcome.shape) console.log(`  错误：${outcome.error}`)
      if (outcome.ok) break
      if (![400, 404, 405, 415, 422].includes(outcome.status)) break
    }
  }

  const compatible = results.find(item => item.ok)
  console.log('\n结论：')
  if (compatible) {
    console.log(`  可用接口：${compatible.endpoint}`)
    console.log(`  请求格式：${compatible.profile === 'minimal' ? '精简 Chat Completions（model + messages）' : '标准 Chat Completions'}`)
    console.log('  在罗佳设置中可直接填写上面的完整接口地址；HTTP 会由本地 Node 核心访问。')
  } else {
    console.log('  未探测到兼容的 Chat Completions 接口。请把本段输出交给模型平台维护人员。')
    console.log('  如果服务采用自定义请求字段，需要他们提供接口文档或一个成功的 curl 示例。')
    process.exitCode = 2
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`探测失败：${error.message || error}`)
    process.exitCode = 1
  })
}

module.exports = { normalizeInputUrl, candidateEndpoints, responseShape, safeError, probe }
