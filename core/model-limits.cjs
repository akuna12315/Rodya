function bounded(value, fallback, min, max) {
  const number = Number(value)
  return Number.isFinite(number) && number >= min && number <= max ? Math.floor(number) : fallback
}

function modelLimits(settings = {}) {
  return {
    maxContextTokens: bounded(settings.maxContextTokens ?? process.env.DASHOU_MAX_CONTEXT_TOKENS, 256000, 16000, 2000000),
    modelTimeoutSeconds: bounded(settings.modelTimeoutSeconds, 600, 30, 3600)
  }
}

function modelTimeoutMs(settings, legacyEnvironmentName) {
  const explicit = Number(settings.modelTimeoutSeconds) * 1000
  if (explicit >= 30000 && explicit <= 3600000) return explicit
  return bounded(process.env[legacyEnvironmentName], 600000, 1000, 3600000)
}

module.exports = { modelLimits, modelTimeoutMs }
