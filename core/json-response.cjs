function parseJson(value) {
  try { return JSON.parse(value) } catch { return null }
}

function balancedCandidates(text) {
  const source = String(text || '')
  const parsed = []
  for (let start = 0; start < source.length; start += 1) {
    if (source[start] !== '{' && source[start] !== '[') continue
    const stack = []
    let inString = false
    let escaped = false
    for (let index = start; index < source.length; index += 1) {
      const character = source[index]
      if (inString) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === '"') inString = false
        continue
      }
      if (character === '"') { inString = true; continue }
      if (character === '{' || character === '[') stack.push(character)
      else if (character === '}' || character === ']') {
        const opening = stack.pop()
        if ((opening === '{' && character !== '}') || (opening === '[' && character !== ']')) break
        if (!stack.length) {
          const value = parseJson(source.slice(start, index + 1))
          if (value !== null) parsed.push(value)
          start = index
          break
        }
      }
    }
  }
  return parsed
}

function extractJson(text) {
  const cleaned = String(text || '').trim()
  if (!cleaned) return null
  const direct = parseJson(cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim())
  if (direct !== null) return direct
  const fenced = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
    .map(match => parseJson(match[1].trim()))
    .filter(value => value !== null)
  if (fenced.length) return fenced.at(-1)
  const balanced = balancedCandidates(cleaned)
  return balanced.length ? balanced.at(-1) : null
}

module.exports = { extractJson }
