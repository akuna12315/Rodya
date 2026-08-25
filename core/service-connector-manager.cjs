const fs = require('node:fs/promises')
const path = require('node:path')

const TOOL_NAME = /^[a-z][a-z0-9_.-]*$/
const CONNECTOR_ID = /^[a-z][a-z0-9_-]*$/
const MAX_TIMEOUT_MS = 30_000
const MAX_RESPONSE_BYTES = 1024 * 1024

function connectorError(code, message) {
  return Object.assign(new Error(message), { code })
}

function validateManifest(manifest) {
  if (!manifest || manifest.specVersion !== 1) throw connectorError('CONNECTOR_MANIFEST_INVALID', 'Connector specVersion 必须为 1。')
  if (!CONNECTOR_ID.test(manifest.id || '')) throw connectorError('CONNECTOR_MANIFEST_INVALID', 'Connector ID 无效。')
  if (manifest.transport?.type !== 'http-json') throw connectorError('CONNECTOR_TRANSPORT_UNSUPPORTED', '首版 Connector 仅支持有界 HTTP JSON 请求。')
  const tools = Array.isArray(manifest.tools) ? manifest.tools : []
  if (!tools.length) throw connectorError('CONNECTOR_MANIFEST_INVALID', 'Connector 至少需要注册一个工具。')
  const names = new Set()
  for (const tool of tools) {
    if (!TOOL_NAME.test(tool.name || '') || names.has(tool.name)) throw connectorError('CONNECTOR_MANIFEST_INVALID', `Connector 工具名称无效或重复：${tool.name || '(empty)'}`)
    names.add(tool.name)
    if (tool.mode !== 'bounded_request') throw connectorError('CONNECTOR_UNBOUNDED_FORBIDDEN', `工具 ${tool.name} 不是有界请求；实时流不能直接暴露给 Agent。`)
    if (tool.method !== 'GET') throw connectorError('CONNECTOR_WRITE_FORBIDDEN', `工具 ${tool.name} 不是只读 GET 请求。`)
    if (!/^\/[A-Za-z0-9_./-]+$/.test(tool.path || '') || /\.\.|[{}]/.test(tool.path)) throw connectorError('CONNECTOR_PATH_INVALID', `工具 ${tool.name} 必须使用固定的站内相对路径。`)
    if (!tool.schema || tool.schema.type !== 'object') throw connectorError('CONNECTOR_MANIFEST_INVALID', `工具 ${tool.name} 缺少对象 Schema。`)
    for (const [name, rule] of Object.entries(tool.query || {})) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !rule?.source || !Object.hasOwn(tool.schema.properties || {}, rule.source)) throw connectorError('CONNECTOR_MANIFEST_INVALID', `工具 ${tool.name} 的查询参数映射无效。`)
    }
  }
  return manifest
}

function loopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

function normalizeBaseUrl(value, { allowInsecureHttp = false } = {}) {
  let url
  try { url = new URL(String(value || '').trim()) } catch { throw connectorError('CONNECTOR_BASE_URL_INVALID', '服务地址必须是完整的 HTTP 或 HTTPS URL。') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw connectorError('CONNECTOR_BASE_URL_INVALID', '服务地址只能使用 HTTP/HTTPS，且不能包含凭证、查询参数或锚点。')
  if (url.protocol === 'http:' && !loopbackHost(url.hostname) && !allowInsecureHttp) throw connectorError('CONNECTOR_INSECURE_HTTP', '非本机服务使用 HTTP 会明文传输访问令牌；请改用 HTTPS，或明确允许不安全内网 HTTP。')
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.toString().replace(/\/$/, '')
}

function connectionOrigin(baseUrl, options = {}) {
  return new URL(normalizeBaseUrl(baseUrl, options)).origin
}

function normalizeSettings(input = {}, previous = { version: 1, connections: [] }, manifests = []) {
  const prior = new Map((previous.connections || []).map(item => [item.id, item]))
  const incoming = new Map((input.connections || []).map(item => [item.id, item]))
  const known = new Set(manifests.map(item => item.id))
  for (const id of incoming.keys()) if (!known.has(id)) throw connectorError('CONNECTOR_UNKNOWN', `未知 Connector：${id}`)
  return {
    version: 1,
    connections: manifests.map(manifest => {
      const old = prior.get(manifest.id) || {}
      const next = incoming.get(manifest.id) || old
      const allowInsecureHttp = Boolean(next.allowInsecureHttp)
      const baseUrl = String(next.baseUrl || '').trim()
      const normalizedBaseUrl = baseUrl ? normalizeBaseUrl(baseUrl, { allowInsecureHttp }) : ''
      const submittedToken = typeof next.accessToken === 'string' ? next.accessToken.trim() : ''
      const nextOrigin = normalizedBaseUrl ? connectionOrigin(normalizedBaseUrl, { allowInsecureHttp }) : ''
      const oldAllowInsecure = Boolean(old.allowInsecureHttp)
      const oldOrigin = old.credentialOrigin || (old.baseUrl ? connectionOrigin(old.baseUrl, { allowInsecureHttp: oldAllowInsecure }) : '')
      const accessToken = submittedToken || (nextOrigin && nextOrigin === oldOrigin ? old.accessToken || '' : '')
      return {
        id: manifest.id,
        enabled: Boolean(next.enabled),
        baseUrl: normalizedBaseUrl,
        allowInsecureHttp,
        accessToken,
        credentialOrigin: accessToken ? nextOrigin : ''
      }
    })
  }
}

function publicSettings(settings, manifests) {
  const byId = new Map((settings.connections || []).map(item => [item.id, item]))
  return {
    version: 1,
    connections: manifests.map(manifest => {
      const connection = byId.get(manifest.id) || {}
      return {
        id: manifest.id,
        label: manifest.label,
        description: manifest.description || '',
        enabled: Boolean(connection.enabled),
        baseUrl: connection.baseUrl || '',
        allowInsecureHttp: Boolean(connection.allowInsecureHttp),
        hasAccessToken: Boolean(connection.accessToken),
        configured: Boolean(connection.enabled && connection.baseUrl && (!manifest.auth?.required || connection.accessToken)),
        toolCount: manifest.tools.length
      }
    })
  }
}

function coerceQuery(value, rule, property = {}) {
  if (value === undefined || value === null || value === '') return rule.default
  if (property.type === 'integer') {
    const number = Number(value)
    if (!Number.isInteger(number)) throw connectorError('CONNECTOR_ARGUMENT_INVALID', `${rule.source} 必须是整数。`)
    return Math.max(property.minimum ?? number, Math.min(property.maximum ?? number, number))
  }
  if (property.type === 'number') {
    const number = Number(value)
    if (!Number.isFinite(number)) throw connectorError('CONNECTOR_ARGUMENT_INVALID', `${rule.source} 必须是数字。`)
    return Math.max(property.minimum ?? number, Math.min(property.maximum ?? number, number))
  }
  const text = String(value)
  if (text.length > (property.maxLength || 200)) throw connectorError('CONNECTOR_ARGUMENT_INVALID', `${rule.source} 过长。`)
  return text
}

async function readBoundedJson(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0)
  const reader = response.body?.getReader?.()
  if (declared > maxBytes) {
    if (typeof reader?.cancel === 'function') await reader.cancel().catch(() => {})
    throw connectorError('CONNECTOR_RESPONSE_TOO_LARGE', '服务响应超过 Connector 允许的大小。')
  }
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw connectorError('CONNECTOR_RESPONSE_TOO_LARGE', '服务响应超过 Connector 允许的大小。')
    return JSON.parse(text)
  }
  const chunks = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) { if (typeof reader.cancel === 'function') await reader.cancel(); throw connectorError('CONNECTOR_RESPONSE_TOO_LARGE', '服务响应超过 Connector 允许的大小。') }
    chunks.push(Buffer.from(value))
  }
  try { return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) } catch { throw connectorError('CONNECTOR_RESPONSE_INVALID', '服务没有返回有效 JSON。') }
}

function createServiceConnectorManager({ directory, getSettings, logger, fetchImpl = globalThis.fetch }) {
  let manifests = []
  const limiters = new Map()

  function acquire(connectorId, manifest, signal) {
    if (signal?.aborted) return Promise.reject(connectorError('ABORTED', 'Agent 运行已取消。'))
    const maxConcurrency = Math.max(1, Math.min(4, Number(manifest.transport.maxConcurrency || 2)))
    const minIntervalMs = Math.max(0, Math.min(2000, Number(manifest.transport.minIntervalMs || 100)))
    const state = limiters.get(connectorId) || { active: 0, lastStartedAt: 0, queue: [] }
    limiters.set(connectorId, state)
    if (state.queue.length >= 20) return Promise.reject(connectorError('CONNECTOR_BUSY', '服务查询队列已满，请稍后重试。'))
    return new Promise((resolve, reject) => {
      const ticket = { signal, resolve, reject, onAbort: null }
      const pump = () => {
        while (state.active < maxConcurrency && state.queue.length) {
          const next = state.queue.shift()
          if (next.signal?.aborted) { next.signal.removeEventListener('abort', next.onAbort); next.reject(connectorError('ABORTED', 'Agent 运行已取消。')); continue }
          state.active += 1
          const now = Date.now()
          const scheduledAt = Math.max(now, state.lastStartedAt + minIntervalMs)
          state.lastStartedAt = scheduledAt
          const delay = scheduledAt - now
          setTimeout(() => {
            if (next.signal?.aborted) {
              state.active -= 1
              next.signal.removeEventListener('abort', next.onAbort)
              next.reject(connectorError('ABORTED', 'Agent 运行已取消。'))
              pump()
              return
            }
            next.signal?.removeEventListener('abort', next.onAbort)
            let released = false
            next.resolve(() => {
              if (released) return
              released = true
              state.active -= 1
              pump()
            })
          }, delay)
        }
      }
      ticket.onAbort = () => {
        const index = state.queue.indexOf(ticket)
        if (index >= 0) {
          state.queue.splice(index, 1)
          reject(connectorError('ABORTED', 'Agent 运行已取消。'))
        }
      }
      signal?.addEventListener('abort', ticket.onAbort, { once: true })
      state.queue.push(ticket)
      pump()
    })
  }

  async function load() {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))
    const loaded = []
    for (const entry of entries.filter(item => item.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name, 'connector.json')
      try { loaded.push(validateManifest(JSON.parse(await fs.readFile(file, 'utf8')))) }
      catch (error) { if (error.code === 'ENOENT') continue; throw connectorError(error.code || 'CONNECTOR_MANIFEST_INVALID', `${file}: ${error.message}`) }
    }
    manifests = loaded
    return manifests
  }

  function configured(id) {
    const manifest = manifests.find(item => item.id === id)
    const connection = (getSettings().connections || []).find(item => item.id === id)
    return Boolean(manifest && connection?.enabled && connection.baseUrl && (!manifest.auth?.required || connection.accessToken))
  }

  function status() { return publicSettings(getSettings(), manifests) }

  async function invoke(connectorId, toolName, args = {}, context = {}) {
    const manifest = manifests.find(item => item.id === connectorId)
    const tool = manifest?.tools.find(item => item.name === toolName)
    const connection = (getSettings().connections || []).find(item => item.id === connectorId)
    if (!manifest || !tool) return { ok: false, error: { code: 'CONNECTOR_TOOL_NOT_FOUND', message: '服务工具未注册。' } }
    if (!configured(connectorId)) return { ok: false, error: { code: 'CONNECTOR_NOT_CONFIGURED', message: `${manifest.label} 尚未启用或配置完整。` } }
    const url = new URL(`${normalizeBaseUrl(connection.baseUrl, { allowInsecureHttp: connection.allowInsecureHttp })}${tool.path}`)
    const properties = tool.schema.properties || {}
    for (const [queryName, rule] of Object.entries(tool.query || {})) {
      const value = coerceQuery(args[rule.source], rule, properties[rule.source] || {})
      if (value !== undefined && value !== '') url.searchParams.set(queryName, String(value))
    }
    const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Number(tool.timeoutMs || manifest.transport.timeoutMs || 10_000)))
    const maxBytes = Math.min(MAX_RESPONSE_BYTES, Math.max(1024, Number(tool.maxResponseBytes || manifest.transport.maxResponseBytes || 262_144)))
    const controller = new AbortController()
    const onAbort = () => controller.abort(context.signal?.reason)
    context.signal?.addEventListener('abort', onAbort, { once: true })
    let timer = null
    let release = null
    try {
      release = await acquire(connectorId, manifest, context.signal)
      timer = setTimeout(() => controller.abort(), timeoutMs)
      const headers = { Accept: 'application/json' }
      if (manifest.auth?.type === 'access-token-header') {
        const token = String(connection.accessToken || '')
        headers[manifest.auth.header || 'AccessToken'] = /^Bearer\s/i.test(token) ? token : `Bearer ${token}`
      }
      const response = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal, redirect: 'error' })
      const payload = await readBoundedJson(response, maxBytes)
      if (!response.ok || (typeof payload?.code === 'number' && payload.code >= 400)) return { ok: false, error: { code: 'CONNECTOR_REMOTE_ERROR', message: `远端服务拒绝了查询（HTTP ${response.status}）。`, details: { status: response.status, connectorId, toolName, remoteCode: typeof payload?.code === 'number' ? payload.code : null } } }
      await logger?.log('connector', 'tool.completed', { connectorId, toolName, status: response.status, responseBytesLimit: maxBytes }, { runId: context.runId || null })
      return { ok: true, data: payload?.data === undefined ? payload : payload.data, meta: { connectorId, toolName, bounded: true, trust: 'external_untrusted' } }
    } catch (error) {
      const code = error.code || (controller.signal.aborted ? (context.signal?.aborted ? 'ABORTED' : 'CONNECTOR_TIMEOUT') : 'CONNECTOR_REQUEST_FAILED')
      await logger?.log('connector', 'tool.failed', { connectorId, toolName, code, message: error.message }, { runId: context.runId || null, level: 'warn' })
      return { ok: false, error: { code, message: code === 'CONNECTOR_TIMEOUT' ? '服务查询超时。' : error.message } }
    } finally {
      if (timer) clearTimeout(timer)
      release?.()
      context.signal?.removeEventListener('abort', onAbort)
    }
  }

  function definitions() {
    return manifests.flatMap(manifest => manifest.tools.map(tool => ({
      name: tool.name,
      description: tool.description,
      source: `connector:${manifest.id}`,
      scope: 'active_project',
      capabilities: ['service-read', `${manifest.id}-read`],
      policy: { kind: 'read', risk: tool.risk || 'medium', defaultDecision: tool.approvalRequired ? 'require_approval' : 'allow', effects: ['network.internal', 'service.data.read'] },
      timeout: 'default',
      parallelSafe: tool.parallelSafe === true,
      available: () => configured(manifest.id),
      schema: ctx => ({ ...tool.schema, properties: { rootId: ctx.activeProjectRoot, ...(tool.schema.properties || {}) }, required: ['rootId', ...(tool.schema.required || [])] }),
      execute: (args, context) => invoke(manifest.id, tool.name, args, context),
      compactResult: (_name, result) => result?.ok ? { ...result, data: Array.isArray(result.data) ? result.data.slice(0, 50) : result.data } : result
    })))
  }

  async function test(id) {
    const manifest = manifests.find(item => item.id === id)
    if (!manifest) return { ok: false, error: { code: 'CONNECTOR_UNKNOWN', message: 'Connector 不存在。' } }
    const result = await invoke(id, manifest.testTool || manifest.tools[0].name, { rootId: 'diagnostic' }, {})
    return result.ok ? { ok: true, data: { id, label: manifest.label, reachable: true } } : result
  }

  return { configured, definitions, load, manifests: () => manifests.map(item => ({ ...item })), normalizeSettings: (input, previous) => normalizeSettings(input, previous, manifests), status, test }
}

module.exports = { createServiceConnectorManager, normalizeBaseUrl, normalizeSettings, publicSettings, validateManifest }
