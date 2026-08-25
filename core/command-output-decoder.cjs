const { TextDecoder } = require('node:util')

const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
const utf8LenientDecoder = new TextDecoder('utf-8')
const utf16leDecoder = new TextDecoder('utf-16le')
const utf16beDecoder = new TextDecoder('utf-16be')
let gb18030Decoder = null

function decodeCommandOutput(buffer) {
  if (!buffer?.length) return ''
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return utf16leDecoder.decode(buffer.subarray(2))
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return utf16beDecoder.decode(buffer.subarray(2))
  const sampleLength = Math.min(buffer.length, 4096)
  let evenZeros = 0
  let oddZeros = 0
  for (let index = 0; index < sampleLength; index++) {
    if (buffer[index] !== 0) continue
    if (index % 2) oddZeros++
    else evenZeros++
  }
  if (oddZeros > sampleLength / 8 && oddZeros > evenZeros * 2) return utf16leDecoder.decode(buffer)
  if (evenZeros > sampleLength / 8 && evenZeros > oddZeros * 2) return utf16beDecoder.decode(buffer)
  try { return utf8Decoder.decode(buffer) } catch {}
  try {
    gb18030Decoder ||= new TextDecoder('gb18030')
    return gb18030Decoder.decode(buffer)
  } catch {
    return utf8LenientDecoder.decode(buffer)
  }
}

function createCommandOutputCollector(maxBytes) {
  const chunks = []
  let byteLength = 0
  let truncated = false

  function append(source, chunk) {
    if (truncated) return { output: decodeCommandOutput(Buffer.concat(chunks, byteLength)), truncated }
    const content = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    const prefix = source === 'stderr' ? Buffer.from('[stderr] ', 'ascii') : Buffer.alloc(0)
    const addition = prefix.length ? Buffer.concat([prefix, content]) : content
    const remaining = maxBytes - byteLength
    if (remaining <= 0) truncated = true
    else {
      const accepted = addition.length > remaining ? addition.subarray(0, remaining) : addition
      chunks.push(accepted)
      byteLength += accepted.length
      if (accepted.length < addition.length) truncated = true
    }
    return { output: decodeCommandOutput(Buffer.concat(chunks, byteLength)), truncated }
  }

  function snapshot() { return { output: decodeCommandOutput(Buffer.concat(chunks, byteLength)), truncated } }
  return { append, snapshot }
}

module.exports = { createCommandOutputCollector, decodeCommandOutput }
