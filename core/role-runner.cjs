const { fetchJsonWithTimeout: fetchWithTimeout } = require('./fetch-with-timeout.cjs')
const { modelTimeoutMs } = require('./model-limits.cjs')
const { modelEndpoint, modelHeaders } = require('./model-connection.cjs')
const { assistantMessage, responseUsage } = require('./model-response.cjs')
const { extractJson } = require('./json-response.cjs')

const RESPONSE_FORMAT_UNSUPPORTED = new Set()
const ROLE_MINIMAL_BODY_REQUIRED = new Set()

function mergeUsage(...items) {
  const usages = items.filter(item => item && typeof item === 'object')
  if (!usages.length) return null
  const merged = {}
  for (const usage of usages) {
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number' && Number.isFinite(value)) merged[key] = (Number(merged[key]) || 0) + value
      else if (merged[key] == null) merged[key] = value
    }
  }
  return merged
}

function jsonFromPayload(payload) {
  const message = assistantMessage(payload)
  return extractJson(message?.content) || extractJson(message?.reasoning_content) || extractJson(message?.reasoning)
}

function createRoleRunner({ getSettings, logger, runHooks = async () => ({ ok: true, executions: [] }) }) {
  async function run({ role, system, input, runId = null, rootId = null, taskId = null, signal = null }) {
    const settings = getSettings()
    const ROLE_TIMEOUT_MS = modelTimeoutMs(settings, 'DASHOU_ROLE_TIMEOUT_MS')
    const endpoint = modelEndpoint(settings)
    const headers = modelHeaders(settings)
    const messages = [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) }]
    const capabilityKey = `${endpoint}|${settings.model}`
    await logger?.log('role', `${role}.started`, { model: settings.model }, { runId })
    await logger?.log('model', 'role_request', { role, model: settings.model, messageCount: messages.length }, { runId })
    try {
      const beforeHook = await runHooks('model.before', { rootId, runId, taskId, role })
      if (!beforeHook.ok) throw Object.assign(new Error(beforeHook.error.message), { code: beforeHook.error.code })
      const standardBody = { model: settings.model, messages, temperature: 0 }
      const minimalBody = { model: settings.model, messages: [{ role: 'user', content: `${system}\n\nInput JSON:\n${JSON.stringify(input)}` }] }
      const useMinimalBody = ROLE_MINIMAL_BODY_REQUIRED.has(capabilityKey)
      const useResponseFormat = !useMinimalBody && !RESPONSE_FORMAT_UNSUPPORTED.has(capabilityKey)
      let response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(useMinimalBody ? minimalBody : useResponseFormat ? { ...standardBody, response_format: { type: 'json_object' } } : standardBody), signal }, ROLE_TIMEOUT_MS, `${role} 角色请求`)
      if (response.status === 400 && useResponseFormat) {
        await logger?.log('model', 'role_compatibility_retry', { role, reason: 'response_format rejected' }, { runId, level: 'warning' })
        response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(standardBody), signal }, ROLE_TIMEOUT_MS, `${role} 角色兼容请求`)
        if (response.ok) RESPONSE_FORMAT_UNSUPPORTED.add(capabilityKey)
      }
      if (response.status === 400 && !useMinimalBody) {
        await logger?.log('model', 'role_compatibility_retry', { role, reason: 'standard request body rejected; retrying minimal user message' }, { runId, level: 'warning' })
        response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(minimalBody), signal }, ROLE_TIMEOUT_MS, `${role} 角色最小兼容请求`)
        if (response.ok) {
          RESPONSE_FORMAT_UNSUPPORTED.add(capabilityKey)
          ROLE_MINIMAL_BODY_REQUIRED.add(capabilityKey)
        }
      }
      if (!response.ok) throw new Error(`${role} model request failed (${response.status})`)
      let payload = await response.json()
      let parsed = jsonFromPayload(payload)
      let usage = responseUsage(payload)
      if (!parsed) {
        await logger?.log('model', 'role_json_repair_retry', { role }, { runId, level: 'warning' })
        const repairBody = {
          model: settings.model,
          messages: [{ role: 'user', content: `${system}\n\nYour previous response was not valid JSON. Return exactly one JSON object with no Markdown or commentary.\n\nInput JSON:\n${JSON.stringify(input)}` }]
        }
        const repaired = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(repairBody), signal }, ROLE_TIMEOUT_MS, `${role} JSON 修复请求`)
        if (repaired.ok) {
          payload = await repaired.json()
          parsed = jsonFromPayload(payload)
          usage = mergeUsage(usage, responseUsage(payload))
        }
      }
      if (!parsed) {
        const invalid = new Error(`${role} returned invalid JSON after repair retry`)
        invalid.code = 'ROLE_INVALID_JSON'
        throw invalid
      }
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

module.exports = { createRoleRunner, extractJson, mergeUsage }
