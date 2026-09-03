async function fetchWithTimeout(url, options = {}, timeoutMs = 30_000, label = 'request', consume = response => response) {
  const controller = new AbortController()
  const externalSignal = options.signal
  let timedOut = false
  const abortFromExternal = () => controller.abort(externalSignal?.reason || new Error(`${label} aborted`))
  if (externalSignal?.aborted) abortFromExternal()
  else externalSignal?.addEventListener('abort', abortFromExternal, { once: true })
  const timeout = setTimeout(() => { timedOut = true; controller.abort(new Error(`${label} timed out after ${timeoutMs}ms`)) }, timeoutMs)
  try {
    const response = await fetch(url, { ...options, signal: controller.signal })
    return await consume(response)
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error(`${label} 超时（${timeoutMs}ms）。`)
      timeoutError.code = 'REQUEST_TIMEOUT'
      throw timeoutError
    }
    if (externalSignal?.aborted) {
      const abortError = new Error(`${label} 已取消。`)
      abortError.code = 'ABORTED'
      throw abortError
    }
    throw error
  } finally {
    clearTimeout(timeout)
    externalSignal?.removeEventListener('abort', abortFromExternal)
  }
}

async function fetchJsonWithTimeout(url, options, timeoutMs, label) {
  return fetchWithTimeout(url, options, timeoutMs, label, async response => {
    if (!response.ok) { await response.body?.cancel?.(); return response }
    const payload = await response.json()
    return { ok: response.ok, status: response.status, json: async () => payload }
  })
}

module.exports = { fetchWithTimeout, fetchJsonWithTimeout }
