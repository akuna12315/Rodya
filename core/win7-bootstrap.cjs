// This bootstrap is packaged only by the Windows 7 compatibility build.
// The modern Windows and Kylin releases never load it.
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const https = require('node:https')
if (!global.TextDecoder) global.TextDecoder = require('node:util').TextDecoder

if (!crypto.randomUUID) {
  crypto.randomUUID = () => {
    const bytes = crypto.randomBytes(16)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const value = bytes.toString('hex')
    return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
  }
}
if (!Object.fromEntries) Object.fromEntries = entries => Array.from(entries).reduce((result, [key, value]) => { result[key] = value; return result }, {})
if (!Object.hasOwn) Object.hasOwn = (target, key) => Object.prototype.hasOwnProperty.call(target, key)
if (!Array.prototype.at) Object.defineProperty(Array.prototype, 'at', { value(index) { const offset = Number(index); return this[offset < 0 ? this.length + offset : offset] }, configurable: true, writable: true })

const promises = fs.promises
if (!promises.rm) {
  promises.rm = async (target, options = {}) => {
    try {
      const stat = await promises.lstat(target)
      if (stat.isDirectory()) return promises.rmdir(target, { recursive: Boolean(options.recursive) })
      return promises.unlink(target)
    } catch (error) {
      if (options.force && error.code === 'ENOENT') return
      throw error
    }
  }
}

class DashouAbortSignal {
  constructor() { this.aborted = false; this.reason = null; this.listeners = [] }
  addEventListener(name, listener) { if (name === 'abort') this.listeners.push(listener) }
  removeEventListener(name, listener) { if (name === 'abort') this.listeners = this.listeners.filter(item => item !== listener) }
}
class DashouAbortController {
  constructor() { this.signal = new DashouAbortSignal() }
  abort(reason) { if (this.signal.aborted) return; this.signal.aborted = true; this.signal.reason = reason; for (const listener of this.signal.listeners.splice(0)) listener() }
}
if (!global.AbortController) global.AbortController = DashouAbortController

function headersObject(headers) {
  const normalized = Object.fromEntries(Object.entries(headers || {}).map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value || '')]))
  return { get: name => normalized[String(name).toLowerCase()] || null }
}
function webReader(stream) {
  const iterator = stream[Symbol.asyncIterator]()
  return {
    read: async () => { const item = await iterator.next(); return { value: item.value ? new Uint8Array(item.value) : undefined, done: item.done } },
    cancel: async () => { try { stream.destroy(new Error('response body limit exceeded')) } catch {} }
  }
}
if (!global.fetch) {
  global.fetch = (input, options = {}) => new Promise((resolve, reject) => {
    const target = new URL(input)
    const transport = target.protocol === 'https:' ? https : http
    const request = transport.request(target, { method: options.method || 'GET', headers: options.headers || {} }, response => {
      let consumed = null
      const consume = () => {
        if (!consumed) consumed = (async () => { const chunks = []; for await (const chunk of response) chunks.push(chunk); return Buffer.concat(chunks) })()
        return consumed
      }
      response.body = response
      response.body.getReader = () => webReader(response)
      response.headers = headersObject(response.headers)
      response.status = response.statusCode
      response.ok = response.status >= 200 && response.status < 300
      response.text = async () => (await consume()).toString('utf8')
      response.json = async () => JSON.parse(await response.text())
      resolve(response)
    })
    request.once('error', reject)
    if (options.signal) {
      const abort = () => request.destroy(options.signal.reason instanceof Error ? options.signal.reason : new Error('aborted'))
      if (options.signal.aborted) abort()
      else options.signal.addEventListener('abort', abort, { once: true })
    }
    if (options.body != null) request.write(options.body)
    request.end()
  })
}

// node-oracledb 5.x uses Thick mode. The client is deliberately not bundled;
// administrators may point to an authorized Oracle Instant Client installation.
if (process.env.DASHOU_ORACLE_CLIENT_DIR) {
  try { require('oracledb').initOracleClient({ libDir: process.env.DASHOU_ORACLE_CLIENT_DIR }) }
  catch (error) { console.warn(`Win7 Oracle Client 初始化失败：${error.message}`) }
}

require('./server.cjs')
