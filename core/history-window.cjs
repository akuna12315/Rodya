function historyEntrySize(item) {
  return String(item?.content || '').length + String(item?.summary || '').length + JSON.stringify(item?.result || '').length + 64
}

function limitHistory(history = [], maxChars = 32_000) {
  // This limit only controls the UI payload. It is deliberately much larger
  // than the default window so the browser can reveal older local history on
  // demand without changing the Context Compiler's model-input budget.
  const budget = Math.max(4_000, Math.min(Number(maxChars) || 32_000, 2_000_000))
  let used = 0
  let start = history.length
  while (start > 0) {
    const cost = historyEntrySize(history[start - 1])
    if (used + cost > budget && start < history.length) break
    used += cost
    start--
  }
  const firstUserOffset = history.slice(start).findIndex(item => item.role === 'user')
  if (firstUserOffset > 0) start += firstUserOffset
  return { history: history.slice(start), foldedCount: start, budget, estimatedChars: used }
}

module.exports = { limitHistory }
