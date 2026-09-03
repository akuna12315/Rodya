const AUTH_MODES = new Set(['api_key', 'intranet'])

function normalizeAuthMode(value) {
  return AUTH_MODES.has(value) ? value : 'api_key'
}

function modelEndpoint(settings = {}) {
  const baseUrl = String(settings.baseUrl || '').trim().replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(baseUrl)) return baseUrl
  return `${baseUrl}/chat/completions`
}

function modelHeaders(settings = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (normalizeAuthMode(settings.authMode) === 'api_key' && String(settings.apiKey || '').trim()) {
    headers.Authorization = `Bearer ${String(settings.apiKey).trim()}`
  }
  return headers
}

function isModelConfigured(settings = {}) {
  if (!String(settings.baseUrl || '').trim() || !String(settings.model || '').trim()) return false
  return normalizeAuthMode(settings.authMode) === 'intranet' || Boolean(String(settings.apiKey || '').trim())
}

function modelConfigurationMessage(settings = {}) {
  return normalizeAuthMode(settings.authMode) === 'intranet'
    ? '请先配置内网模型服务地址与模型名称。'
    : '请先配置 API Key、服务地址与模型名称。'
}

module.exports = { normalizeAuthMode, modelEndpoint, modelHeaders, isModelConfigured, modelConfigurationMessage }
