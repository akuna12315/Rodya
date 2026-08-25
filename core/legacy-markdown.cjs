const { parseDsmlToolCalls } = require('./tool-protocol.cjs')

function restoreLegacyMarkdown(value) {
  const original = String(value || '')
  if (!original || /\r|\n/.test(original)) return original

  // Older task-state files collapsed every whitespace run before persistence.
  // Only touch messages with strong block-Markdown signals so ordinary prose is
  // never reformatted merely because it contains a hash or a dash.
  const hasHeading = /(?:^|\s)#{1,6}\s+\S/.test(original)
  const hasRule = /\s---(?:\s|$)/.test(original)
  const hasTable = /\|\s*:?-{3,}:?\s*\|/.test(original)
  const hasFence = /```/.test(original)
  if (!hasHeading && !hasRule && !hasTable && !hasFence) return original

  let restored = original.trim()
  restored = restored.replace(/\s+(#{1,6}\s+)/g, '\n\n$1')
  restored = restored.replace(/\s+(---+)\s+/g, '\n\n$1\n\n')

  if (hasTable) {
    // A collapsed GFM table looks like "| a | b | |---|---| | x | y |".
    restored = restored.replace(/\|\s+\|(?=[^\n]*\|)/g, '|\n|')
  }

  if (hasFence) {
    let fenceIndex = 0
    restored = restored.replace(/\s*```([\w+-]*)\s*/g, (_match, language) => {
      const opening = fenceIndex++ % 2 === 0
      return opening ? `\n\n\`\`\`${language}\n` : '\n```\n\n'
    })
  }

  return restored.replace(/\n{3,}/g, '\n\n').trim()
}

function restoreLegacyHistory(history) {
  if (!Array.isArray(history)) return []
  return history.map(item => {
    if (item?.role !== 'assistant') return item
    const protocol = parseDsmlToolCalls(item.content)
    const content = protocol.detected ? protocol.content : item.content
    return { ...item, content: restoreLegacyMarkdown(content) }
  })
}

module.exports = { restoreLegacyMarkdown, restoreLegacyHistory }
