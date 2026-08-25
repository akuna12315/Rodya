const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const { writePrivateFile } = require('./secure-storage.cjs')

const MAX_ENTRIES = 1000
const MAX_TEXT_CHARS = 8000
const MAX_QUERY_CHARS = 4000

function normalizeText(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function isLegacyIdentityMemory(entry) {
  const text = normalizeText(entry?.text)
  return /任务[:：](?:你是谁|介绍(?:一下)?你自己|自我介绍)/i.test(text) && /结果[:：].{0,80}(?:我是.{0,20}搭手|搭手.{0,20}executor)/i.test(text)
}

function lexicalTokens(value) {
  const normalized = normalizeText(value)
  const tokens = new Set()
  for (const word of normalized.match(/[a-z0-9_./:@-]{2,}/g) || []) tokens.add(word)
  for (const span of normalized.match(/[\p{Script=Han}]+/gu) || []) {
    if (span.length === 1) tokens.add(span)
    for (let index = 0; index < span.length - 1; index++) tokens.add(span.slice(index, index + 2))
    for (let index = 0; index < span.length - 2; index++) tokens.add(span.slice(index, index + 3))
  }
  return tokens
}

function ageScore(createdAt) {
  const ageDays = Math.max(0, (Date.now() - Date.parse(createdAt || 0)) / 86_400_000)
  if (!Number.isFinite(ageDays)) return 0
  return Math.max(0, 0.12 * (1 - Math.min(ageDays, 180) / 180))
}

function relevanceScore(entry, normalizedQuery, queryTokens) {
  const normalizedMemory = normalizeText(entry.text)
  const memoryTokens = lexicalTokens(normalizedMemory)
  let matches = 0
  for (const token of queryTokens) if (memoryTokens.has(token)) matches += 1
  const tokenScore = queryTokens.size ? matches / queryTokens.size : 0
  const substringScore = normalizedQuery.length >= 2 && (normalizedMemory.includes(normalizedQuery) || normalizedQuery.includes(normalizedMemory)) ? 0.5 : 0
  const pinnedScore = entry.pinned ? 0.2 : 0
  if (!matches && !substringScore && !entry.pinned) return 0
  return tokenScore + substringScore + pinnedScore + ageScore(entry.updatedAt || entry.createdAt)
}

function abortError() {
  return Object.assign(new Error('Memory 检索已取消。'), { code: 'ABORTED' })
}

function normalizeEntry(entry) {
  if (!entry || !String(entry.text || '').trim()) return null
  return {
    id: String(entry.id || crypto.randomUUID()),
    rootId: entry.rootId || null,
    kind: String(entry.kind || 'task_outcome'),
    text: String(entry.text).slice(0, MAX_TEXT_CHARS),
    goalId: entry.goalId || null,
    taskId: entry.taskId || null,
    pinned: Boolean(entry.pinned),
    createdAt: entry.createdAt || new Date().toISOString(),
    updatedAt: entry.updatedAt || entry.createdAt || new Date().toISOString(),
    lastAccessedAt: entry.lastAccessedAt || null,
    accessCount: Math.max(0, Number(entry.accessCount) || 0)
  }
}

function createMemoryStore({ filePath, getSettings }) {
  let entries = []
  let saveQueue = Promise.resolve()

  async function load() {
    let parsed = []
    try { parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load memories:', error.message) }
    const source = Array.isArray(parsed) ? parsed : []
    entries = source.map(normalizeEntry).filter(Boolean).slice(0, MAX_ENTRIES)
    const requiresMigration = source.some(entry => entry?.embedding !== undefined || !entry?.updatedAt || entry?.accessCount === undefined)
    if (requiresMigration && entries.length) await save()
  }

  async function save() {
    const serialized = JSON.stringify(entries, null, 2)
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, serialized, temporary)
    })
    await saveQueue
  }

  async function remember({ text, rootId = null, kind = 'task_outcome', goalId = null, taskId = null, pinned = false }) {
    if (!text || !getSettings().memoryEnabled) return null
    const storedText = String(text).slice(0, MAX_TEXT_CHARS)
    const fingerprint = normalizeText(storedText)
    const existingIndex = entries.findIndex(entry => entry.rootId === (rootId || null) && entry.kind === kind && normalizeText(entry.text) === fingerprint)
    const now = new Date().toISOString()
    if (existingIndex >= 0) {
      const existing = entries.splice(existingIndex, 1)[0]
      entries.unshift({ ...existing, goalId: goalId || existing.goalId, taskId: taskId || existing.taskId, pinned: pinned || existing.pinned, updatedAt: now })
    } else {
      entries.unshift(normalizeEntry({ id: crypto.randomUUID(), rootId, kind, text: storedText, goalId, taskId, pinned, createdAt: now, updatedAt: now }))
    }
    entries = entries.slice(0, MAX_ENTRIES)
    await save()
    return true
  }

  async function recall(query, { rootId = null, limit = 6, signal = null } = {}) {
    if (!query || !getSettings().memoryEnabled) return []
    if (signal?.aborted) throw abortError()
    const normalizedQuery = normalizeText(String(query).slice(0, MAX_QUERY_CHARS))
    const queryTokens = lexicalTokens(normalizedQuery)
    const selected = entries
      .filter(entry => rootId ? !entry.rootId || entry.rootId === rootId : !entry.rootId)
      .filter(entry => !isLegacyIdentityMemory(entry))
      .map(entry => ({ entry, score: relevanceScore(entry, normalizedQuery, queryTokens) }))
      .filter(item => item.score >= 0.12)
      .sort((a, b) => b.score - a.score || Date.parse(b.entry.updatedAt) - Date.parse(a.entry.updatedAt))
      .slice(0, Math.max(1, Math.min(limit, 12)))
    if (signal?.aborted) throw abortError()
    if (selected.length) {
      const accessedAt = new Date().toISOString()
      for (const item of selected) {
        item.entry.lastAccessedAt = accessedAt
        item.entry.accessCount += 1
      }
      await save()
    }
    return selected.map(({ entry, score }) => ({
      text: entry.text,
      kind: entry.kind,
      score: Number(score.toFixed(3)),
      createdAt: entry.createdAt,
      goalId: entry.goalId,
      taskId: entry.taskId,
      pinned: entry.pinned
    }))
  }

  function status() {
    return { enabled: Boolean(getSettings().memoryEnabled), count: entries.length, mode: 'local_lexical' }
  }

  return { load, remember, recall, status }
}

module.exports = { createMemoryStore, lexicalTokens }
