const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { appendPrivateFile, ensurePrivateDirectory, secureExistingFile } = require('./secure-storage.cjs')

const MAX_EVENTS = 1200
const MAX_LOG_BYTES = 5 * 1024 * 1024
const SECRET_KEYS = /api.?key|authorization|token|secret|password/i
const CONTENT_KEYS = /content|instructions|embedding|beforeContent|afterContent|output/i

function sanitize(value, key = '', depth = 0) {
  if (depth > 5) return '[depth limited]'
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value
  if (SECRET_KEYS.test(key)) return '[redacted]'
  if (CONTENT_KEYS.test(key) && typeof value === 'string') return `[text ${value.length} chars]`
  if (CONTENT_KEYS.test(key) && Array.isArray(value)) return `[array ${value.length} items]`
  if (typeof value === 'string') return value.length > 800 ? `${value.slice(0, 800)}…[truncated]` : value
  if (Array.isArray(value)) return value.slice(0, 30).map(item => sanitize(item, key, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 50).map(([childKey, childValue]) => [childKey, sanitize(childValue, childKey, depth + 1)]))
  return value
}

function createRuntimeLogger({ filePath }) {
  let events = []
  let writeQueue = Promise.resolve()

  async function load() {
    try {
      const raw = await fs.readFile(filePath, 'utf8')
      events = raw.split(/\r?\n/).filter(Boolean).slice(-MAX_EVENTS).map(line => { try { return JSON.parse(line) } catch { return null } }).filter(Boolean)
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Unable to load runtime log:', error.message)
      events = []
    }
  }

  async function rotateIfNeeded() {
    const stat = await fs.stat(filePath).catch(() => null)
    if (!stat || stat.size < MAX_LOG_BYTES) return
    const archive = `${filePath}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    await fs.rename(filePath, archive)
    await secureExistingFile(archive)
    const directory = path.dirname(filePath)
    const prefix = `${path.basename(filePath)}.`
    const archives = (await fs.readdir(directory).catch(() => [])).filter(name => name.startsWith(prefix) && name.endsWith('.bak')).sort().reverse()
    await Promise.all(archives.slice(5).map(name => fs.rm(path.join(directory, name), { force: true })))
  }

  async function log(category, type, data = {}, { runId = null, level = 'info' } = {}) {
    const event = { id: crypto.randomUUID(), timestamp: new Date().toISOString(), runId, category, type, level, data: sanitize(data) }
    events.push(event)
    events = events.slice(-MAX_EVENTS)
    writeQueue = writeQueue.then(async () => {
      await ensurePrivateDirectory(path.dirname(filePath))
      await rotateIfNeeded()
      await appendPrivateFile(filePath, `${JSON.stringify(event)}\n`)
    }).catch(error => { console.warn('Unable to write runtime log:', error.message) })
    await writeQueue
    return event
  }

  function list({ limit = 200, runId = null, category = null } = {}) {
    const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 500))
    return events.filter(event => !runId || event.runId === runId).filter(event => !category || event.category === category).slice(-safeLimit).reverse()
  }

  return { load, log, list }
}

module.exports = { createRuntimeLogger }
