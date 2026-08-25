const fs = require('node:fs/promises')
const path = require('node:path')
const { TextDecoder } = require('node:util')

const MAX_INPUT_BYTES = 25 * 1024 * 1024
const DEFAULT_ROWS = 200
const HARD_ROWS = 5000
const MAX_COLUMNS = 200
const MAX_CELL_CHARS = 4000
const MAX_XML_DEPTH = 12
const MAX_XML_NODES = 50_000

function failure(code, message) { return { ok: false, error: { code, message } } }
function success(data) { return { ok: true, data } }
function limitRows(value) { return Math.max(1, Math.min(Number(value) || DEFAULT_ROWS, HARD_ROWS)) }
function limitCell(value) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `[BINARY ${value.length} bytes]`
  if (typeof value === 'object') value = JSON.stringify(value)
  const text = String(value)
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…[truncated]` : text
}

function detectDelimiter(text) {
  const sample = text.split(/\r?\n/).slice(0, 20).join('\n')
  const candidates = [',', '\t', ';', '|'].map((delimiter, priority) => {
    try {
      const widths = parseDelimited(sample, delimiter).map(row => row.length).filter(width => width > 1)
      const frequencies = new Map()
      for (const width of widths) frequencies.set(width, (frequencies.get(width) || 0) + 1)
      const consistency = Math.max(0, ...frequencies.values())
      return { delimiter, consistency, width: Math.max(0, ...widths), priority }
    } catch { return { delimiter, consistency: 0, width: 0, priority } }
  })
  return candidates.sort((a, b) => b.consistency - a.consistency || b.width - a.width || a.priority - b.priority)[0].delimiter
}

function markSourceRow(row, sourceRow) { Object.defineProperty(row, 'sourceRow', { value: sourceRow, enumerable: false }); return row }

function parseDelimited(text, delimiter) {
  const rows = []
  let row = [], value = '', quoted = false, line = 1, rowStartLine = 1
  for (let index = 0; index <= text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { value += '"'; index++; continue }
      if (char === '"') { quoted = false; continue }
      if (char === undefined) throw Object.assign(new Error('CSV 引号没有闭合。'), { code: 'CSV_INVALID' })
      value += char
      if (char === '\n') line++
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === delimiter) { row.push(value); value = ''; continue }
    if (char === '\r' && text[index + 1] === '\n') { row.push(value); if (row.some(item => item !== '')) rows.push(markSourceRow(row, rowStartLine)); row = []; value = ''; index++; line++; rowStartLine = line; continue }
    if (char === '\n' || char === undefined) { row.push(value); if (row.some(item => item !== '')) rows.push(markSourceRow(row, rowStartLine)); row = []; value = ''; if (char === '\n') { line++; rowStartLine = line }; continue }
    value += char
  }
  return rows
}

function rowsToObjects(matrix, options = {}) {
  if (!matrix.length) return { columns: [], rows: [] }
  const requestedHeaderRow = options.headerRow == null ? (matrix[0].sourceRow || 1) : Math.max(1, Number(options.headerRow) || 1)
  const headerIndex = matrix.findIndex((row, index) => (row.sourceRow || index + 1) === requestedHeaderRow)
  if (headerIndex < 0) throw Object.assign(new Error('表头行超出了数据范围或该行为空。'), { code: 'STRUCTURED_HEADER_OUT_OF_RANGE' })
  const columns = matrix[headerIndex].slice(0, MAX_COLUMNS).map((value, index) => String(value ?? '').trim() || `COLUMN_${index + 1}`)
  const duplicates = [...new Set(columns.filter((column, index) => columns.indexOf(column) !== index))]
  if (duplicates.length) throw Object.assign(new Error(`表头包含重复列名：${duplicates.join('、')}`), { code: 'STRUCTURED_DUPLICATE_COLUMNS' })
  const selected = matrix.slice(headerIndex + 1, headerIndex + 1 + limitRows(options.limit))
  const rows = selected.map((values, selectedIndex) => ({
    _sourceRow: values.sourceRow || requestedHeaderRow + selectedIndex + 1,
    ...(values.formulaColumns?.length ? { _formulaColumns: values.formulaColumns.map(index => columns[index]).filter(Boolean) } : {}),
    ...Object.fromEntries(columns.map((column, index) => [column, limitCell(values[index])]))
  })).filter(row => Object.entries(row).some(([key, value]) => !key.startsWith('_') && value !== '' && value != null))
  return { columns, rows, headerRow: requestedHeaderRow, rowCount: rows.length, truncated: matrix.length > headerIndex + 1 + selected.length }
}

function decodeText(buffer) {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return { text: buffer.subarray(3).toString('utf8'), encoding: 'utf-8-bom' }
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer), encoding: 'utf-8' } }
  catch { return { text: new TextDecoder('gb18030', { fatal: true }).decode(buffer), encoding: 'gb18030' } }
}

function summarizeRows(rows, requestedColumns = []) {
  const columns = requestedColumns.length ? requestedColumns.slice(0, 50) : [...new Set(rows.flatMap(row => Object.keys(row)))].slice(0, 50)
  const summary = {}
  for (const column of columns) {
    const values = rows.map(row => row[column]).filter(value => value !== '' && value != null)
    const numeric = values.map(Number).filter(Number.isFinite)
    const unique = new Set(values.map(value => String(value)))
    summary[column] = {
      count: values.length,
      missing: rows.length - values.length,
      distinct: unique.size,
      ...(numeric.length === values.length && numeric.length ? { min: Math.min(...numeric), max: Math.max(...numeric), average: numeric.reduce((a, b) => a + b, 0) / numeric.length, sum: numeric.reduce((a, b) => a + b, 0) } : {}),
      samples: [...unique].slice(0, 10)
    }
  }
  return { rowCount: rows.length, columns: summary }
}

function flattenXml(value, prefix = '', output = {}, state = { nodes: 0 }, depth = 0) {
  if (depth > MAX_XML_DEPTH) throw Object.assign(new Error('XML 嵌套深度超过安全上限。'), { code: 'XML_TOO_DEEP' })
  state.nodes++
  if (state.nodes > MAX_XML_NODES) throw Object.assign(new Error('XML 节点数超过安全上限。'), { code: 'XML_TOO_COMPLEX' })
  if (value == null || typeof value !== 'object') { output[prefix || 'value'] = limitCell(value); return output }
  for (const [key, child] of Object.entries(value)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (Array.isArray(child)) child.slice(0, HARD_ROWS).forEach((item, index) => flattenXml(item, `${next}[${index}]`, output, state, depth + 1))
    else flattenXml(child, next, output, state, depth + 1)
  }
  return output
}

function findXmlRecords(value, recordPath) {
  let current = value
  for (const part of String(recordPath || '').split('.').filter(Boolean)) {
    if (current == null || typeof current !== 'object' || !(part in current)) throw Object.assign(new Error(`XML 记录路径不存在：${recordPath}`), { code: 'XML_PATH_NOT_FOUND' })
    current = current[part]
  }
  return Array.isArray(current) ? current : [current]
}

function createStructuredDataManager({ resolveFile }) {
  async function load(input, extensions) {
    const resolved = await resolveFile(input.rootId, input.path)
    if (!resolved.ok) return resolved
    const extension = path.extname(resolved.data.filePath).toLowerCase()
    if (!extensions.includes(extension)) return failure('STRUCTURED_FILE_TYPE', `只支持 ${extensions.join('、')} 文件。`)
    const stat = await fs.stat(resolved.data.filePath).catch(() => null)
    if (!stat?.isFile()) return failure('NOT_A_FILE', '请求路径不是文件。')
    if (stat.size > MAX_INPUT_BYTES) return failure('STRUCTURED_FILE_TOO_LARGE', `结构化数据文件不能超过 ${MAX_INPUT_BYTES} 字节。`)
    return success({ ...resolved.data, extension, size: stat.size })
  }

  async function inspectTabular(input = {}) {
    const loaded = await load(input, ['.csv', '.tsv', '.xlsx'])
    if (!loaded.ok) return loaded
    try {
      let sheets
      if (loaded.data.extension === '.xlsx') {
        const ExcelJS = require('exceljs')
        const workbook = new ExcelJS.Workbook()
        await workbook.xlsx.readFile(loaded.data.filePath, { ignoreNodes: ['dataValidations', 'extLst'] })
        sheets = workbook.worksheets.map(sheet => ({ name: sheet.name, rows: sheet.rowCount, columns: sheet.columnCount, hidden: sheet.state !== 'visible' }))
      } else {
        const { text, encoding } = decodeText(await fs.readFile(loaded.data.filePath))
        const delimiter = loaded.data.extension === '.tsv' ? '\t' : detectDelimiter(text)
        const matrix = parseDelimited(text, delimiter)
        sheets = [{ name: 'data', rows: matrix.length, columns: Math.max(0, ...matrix.map(row => row.length)), delimiter, encoding }]
      }
      return success({ path: input.path, type: loaded.data.extension.slice(1), size: loaded.data.size, sheets })
    } catch (error) { return failure(error.code || 'STRUCTURED_PARSE_FAILED', `无法解析结构化数据：${error.message}`) }
  }

  async function readTabular(input = {}) {
    const loaded = await load(input, ['.csv', '.tsv', '.xlsx'])
    if (!loaded.ok) return loaded
    try {
      let matrix, sheetName = 'data'
      if (loaded.data.extension === '.xlsx') {
        const ExcelJS = require('exceljs')
        const workbook = new ExcelJS.Workbook()
        await workbook.xlsx.readFile(loaded.data.filePath, { ignoreNodes: ['dataValidations', 'extLst'] })
        const sheet = input.sheet ? workbook.getWorksheet(input.sheet) : workbook.worksheets[0]
        if (!sheet) return failure('SHEET_NOT_FOUND', '指定工作表不存在。')
        sheetName = sheet.name
        matrix = []
        sheet.eachRow({ includeEmpty: false }, row => {
          const cells = row.values.slice(1, MAX_COLUMNS + 1)
          const values = markSourceRow(cells.map(cell => cell?.result ?? cell?.text ?? cell), row.number)
          Object.defineProperty(values, 'formulaColumns', { value: cells.map((cell, index) => cell && typeof cell === 'object' && 'formula' in cell ? index : -1).filter(index => index >= 0), enumerable: false })
          matrix.push(values)
        })
      } else {
        const { text } = decodeText(await fs.readFile(loaded.data.filePath))
        matrix = parseDelimited(text, loaded.data.extension === '.tsv' ? '\t' : detectDelimiter(text))
      }
      const data = rowsToObjects(matrix, input)
      return success({ path: input.path, sheet: sheetName, ...data, ...(input.includeSummary ? { summary: summarizeRows(data.rows, input.summaryColumns || []) } : {}) })
    } catch (error) { return failure(error.code || 'STRUCTURED_PARSE_FAILED', `无法读取结构化数据：${error.message}`) }
  }

  async function inspectXml(input = {}) {
    const loaded = await load(input, ['.xml'])
    if (!loaded.ok) return loaded
    try {
      const text = await fs.readFile(loaded.data.filePath, 'utf8')
      if (/<!DOCTYPE|<!ENTITY/i.test(text)) return failure('XML_UNSAFE_DECLARATION', 'XML 包含 DOCTYPE 或 ENTITY，已拒绝解析以防止外部实体和文件读取。')
      const { XMLParser } = require('fast-xml-parser')
      const value = new XMLParser({ ignoreAttributes: false, processEntities: false, allowBooleanAttributes: true, parseTagValue: false, parseAttributeValue: false }).parse(text)
      const records = input.recordPath ? findXmlRecords(value, input.recordPath) : [value]
      const state = { nodes: 0 }
      const limited = records.slice(0, limitRows(input.limit)).map((item, index) => ({ _recordIndex: index + 1, ...flattenXml(item, '', {}, state) }))
      return success({ path: input.path, recordPath: input.recordPath || '', rows: limited, rowCount: limited.length, truncated: records.length > limited.length, summary: input.includeSummary ? summarizeRows(limited, input.summaryColumns || []) : undefined })
    } catch (error) { return failure(error.code || 'XML_PARSE_FAILED', `无法解析 XML：${error.message}`) }
  }

  return { inspectTabular, inspectXml, readTabular, summarizeRows }
}

module.exports = { createStructuredDataManager, decodeText, detectDelimiter, flattenXml, parseDelimited, rowsToObjects, summarizeRows }
