const crypto = require('node:crypto')

const DSML_PREFIX = '<｜｜DSML｜｜'
const DSML_BLOCK = /<｜｜DSML｜｜tool_calls>([\s\S]*?)<\/｜｜DSML｜｜tool_calls>/g
const DSML_INVOKE = /<｜｜DSML｜｜invoke\s+name="([^"]+)">([\s\S]*?)<\/｜｜DSML｜｜invoke>/g
const DSML_PARAMETER = /<｜｜DSML｜｜parameter\s+name="([^"]+)"(?:\s+string="(?:true|false)")?>([\s\S]*?)<\/｜｜DSML｜｜parameter>/g

function decodeEntities(value) {
  return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

function parseDsmlToolCalls(content) {
  const source = String(content || '')
  const toolCalls = []
  let matchedBlock = false
  let invalid = false
  const visibleContent = source.replace(DSML_BLOCK, (_block, body) => {
    matchedBlock = true
    let invokeCount = 0
    for (const invoke of body.matchAll(DSML_INVOKE)) {
      invokeCount += 1
      const name = invoke[1]
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) { invalid = true; continue }
      const args = {}
      let parameterCount = 0
      for (const parameter of invoke[2].matchAll(DSML_PARAMETER)) {
        parameterCount += 1
        args[parameter[1]] = decodeEntities(parameter[2])
      }
      if (!parameterCount) { invalid = true; continue }
      toolCalls.push({ id: `dsml_${crypto.randomUUID()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    }
    if (!invokeCount) invalid = true
    return ''
  }).trim()

  const hasProtocolPrefix = source.includes(DSML_PREFIX)
  if (hasProtocolPrefix && !matchedBlock) invalid = true
  return {
    content: invalid && !matchedBlock ? source.slice(0, source.indexOf(DSML_PREFIX)).trim() : visibleContent,
    toolCalls: invalid ? [] : toolCalls,
    detected: hasProtocolPrefix,
    malformed: invalid
  }
}

function normalizeAssistantProtocol(assistant) {
  if (!assistant || !String(assistant.content || '').includes(DSML_PREFIX)) return { assistant, protocol: null }
  const parsed = parseDsmlToolCalls(assistant.content)
  const toolCalls = assistant.tool_calls?.length ? assistant.tool_calls : parsed.toolCalls
  return {
    assistant: { ...assistant, content: parsed.content || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
    protocol: { type: 'dsml', detected: parsed.detected, malformed: parsed.malformed, toolCallCount: toolCalls.length }
  }
}

function createProtocolStreamFilter(onText) {
  let pending = ''
  let hidden = false

  function longestPrefixSuffix(value) {
    const max = Math.min(value.length, DSML_PREFIX.length - 1)
    for (let length = max; length > 0; length--) if (DSML_PREFIX.startsWith(value.slice(-length))) return length
    return 0
  }

  function push(chunk) {
    pending += String(chunk || '')
    while (pending) {
      if (hidden) {
        const close = pending.indexOf('</｜｜DSML｜｜tool_calls>')
        if (close < 0) { pending = pending.slice(-32); return }
        pending = pending.slice(close + '</｜｜DSML｜｜tool_calls>'.length)
        hidden = false
        continue
      }
      const start = pending.indexOf(DSML_PREFIX)
      if (start >= 0) {
        if (start && onText) onText(pending.slice(0, start))
        pending = pending.slice(start + DSML_PREFIX.length)
        hidden = true
        continue
      }
      const held = longestPrefixSuffix(pending)
      const safe = pending.slice(0, pending.length - held)
      if (safe && onText) onText(safe)
      pending = held ? pending.slice(-held) : ''
      return
    }
  }

  function finish() {
    if (!hidden && pending && onText) onText(pending)
    pending = ''
  }

  return { push, finish }
}

module.exports = { createProtocolStreamFilter, normalizeAssistantProtocol, parseDsmlToolCalls }
