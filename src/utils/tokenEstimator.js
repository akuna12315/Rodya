/**
 * Rough token estimation: ~2 chars per token for English, ~1.5 for Chinese.
 * We use a conservative 1 char ≈ 0.5 tokens (i.e. chars / 2).
 * This is good enough for trimming decisions — exact count isn't needed.
 */
export function estimateTokens(text) {
  return Math.ceil(text.length / 2)
}

export function estimateTokensForMessages(messages) {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content), 0)
}
