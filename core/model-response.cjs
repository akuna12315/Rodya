function textContent(value) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) {
    if (value == null) return null
    if (typeof value === 'object') { try { return JSON.stringify(value) } catch {} }
    return String(value)
  }
  return value.map(item => {
    if (typeof item === 'string') return item
    if (typeof item?.text === 'string') return item.text
    if (typeof item?.content === 'string') return item.content
    return ''
  }).join('') || null
}

function responseRoot(payload) {
  if (payload?.choices) return payload
  if (payload?.data?.choices) return payload.data
  if (payload?.result?.choices) return payload.result
  return payload || {}
}

function assistantMessage(payload) {
  const root = responseRoot(payload)
  const choice = root.choices?.[0]
  if (choice?.message) return {
    ...choice.message,
    role: choice.message.role || 'assistant',
    content: textContent(choice.message.content),
    ...(choice.message.reasoning_content != null ? { reasoning_content: textContent(choice.message.reasoning_content) } : {}),
    ...(choice.message.reasoning != null ? { reasoning: textContent(choice.message.reasoning) } : {})
  }
  if (typeof choice?.text === 'string') return { role: 'assistant', content: choice.text }
  const content = textContent(root.output_text ?? root.response ?? root.content ?? payload?.output_text ?? payload?.response ?? payload?.content)
  return content == null ? null : { role: 'assistant', content }
}

function responseUsage(payload) {
  const root = responseRoot(payload)
  return root.usage || payload?.usage || null
}

module.exports = { assistantMessage, responseUsage, responseRoot, textContent }
