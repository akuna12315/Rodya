const { fetchWithTimeout } = require('./fetch-with-timeout.cjs')
const { modelEndpoint, modelHeaders } = require('./model-connection.cjs')

const ROLE_TIMEOUT_MS = Math.max(1000, Number(process.env.DASHOU_ROLE_TIMEOUT_MS) || 60_000)
const RESPONSE_FORMAT_UNSUPPORTED = new Set()

function extractJson(text) {
  const cleaned = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try { return JSON.parse(cleaned) } catch {}
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) { try { return JSON.parse(cleaned.slice(start, end + 1)) } catch {} }
  return null
}

function createRoleRunner({ getSettings, logger, runHooks = async () => ({ ok: true, executions: [] }) }) {
  async function run({ role, system, input, runId = null, rootId = null, taskId = null, signal = null }) {
    const settings = getSettings()
    const endpoint = modelEndpoint(settings)
    const headers = modelHeaders(settings)
    const messages = [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }]
    const baseBody = { model: settings.model, messages, temperature: 0 }
    const capabilityKey = `${endpoint}|${settings.model}`
    await logger?.log('role', `${role}.started`, { model: settings.model }, { runId })
    await logger?.log('model', 'role_request', { role, model: settings.model, messageCount: messages.length }, { runId })
    try {
      const beforeHook = await runHooks('model.before', { rootId, runId, taskId, role })
      if (!beforeHook.ok) throw Object.assign(new Error(beforeHook.error.message), { code: beforeHook.error.code })
      let response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(RESPONSE_FORMAT_UNSUPPORTED.has(capabilityKey) ? baseBody : { ...baseBody, response_format: { type: 'json_object' } }), signal }, ROLE_TIMEOUT_MS, `${role} 角色请求`)
      if (response.status === 400 && !RESPONSE_FORMAT_UNSUPPORTED.has(capabilityKey)) {
        await logger?.log('model', 'role_compatibility_retry', { role, reason: 'response_format rejected' }, { runId, level: 'warning' })
        response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(baseBody), signal }, ROLE_TIMEOUT_MS, `${role} 角色兼容请求`)
        if (response.ok) RESPONSE_FORMAT_UNSUPPORTED.add(capabilityKey)
      }
      if (!response.ok) throw new Error(`${role} model request failed (${response.status})`)
      const payload = await response.json()
      const parsed = extractJson(payload.choices?.[0]?.message?.content)
      if (!parsed) throw new Error(`${role} returned invalid JSON`)
      const usage = payload.usage || null
      await logger?.log('model', 'role_response', { role, usage, response: parsed }, { runId })
      await logger?.log('role', `${role}.completed`, { usage }, { runId })
      await runHooks('model.after', { rootId, runId, taskId, role })
      return { data: parsed, usage }
    } catch (error) {
      if (error.code === 'ABORTED') throw error
      await logger?.log('role', `${role}.failed`, { error: error.message }, { runId, level: 'error' })
      await runHooks('model.failed', { rootId, runId, taskId, role, errorCode: error.code || null }).catch(() => {})
      throw error
    }
  }

  return { run }
}

module.exports = { createRoleRunner, extractJson }
