const DEFAULT_PORT = 1521
const DEFAULT_MAX_ROWS = 200
const HARD_MAX_ROWS = 1000
const DEFAULT_TIMEOUT_MS = 15_000
const HARD_TIMEOUT_MS = 60_000
const MAX_CELL_CHARS = 8_000

function failure(code, message, details) { return { ok: false, error: { code, message, ...(details ? { details } : {}) } } }
function success(data) { return { ok: true, data } }
function abortedFailure() { return failure('ABORTED', 'Oracle 只读操作已取消。') }

function normalizeConfiguration(input = {}, previous = {}) {
  const host = input.host === undefined ? String(previous.host || '') : String(input.host || '').trim()
  const port = input.port === undefined ? Number(previous.port || DEFAULT_PORT) : Number(input.port)
  const serviceName = input.serviceName === undefined ? String(previous.serviceName || '') : String(input.serviceName || '').trim()
  const user = input.user === undefined ? String(previous.user || '') : String(input.user || '').trim()
  const password = typeof input.password === 'string' && input.password ? input.password : String(previous.password || '')
  const enabled = input.enabled === undefined ? previous.enabled !== false : Boolean(input.enabled)
  const allowedSchemasInput = input.allowedSchemas === undefined ? previous.allowedSchemas || [] : input.allowedSchemas
  const allowedSchemas = [...new Set((Array.isArray(allowedSchemasInput) ? allowedSchemasInput : String(allowedSchemasInput || '').split(',')).map(item => String(item).trim().toUpperCase()).filter(Boolean))]
  if (host && (!/^[a-z0-9._:-]+$/i.test(host) || host.length > 255)) throw Object.assign(new Error('Oracle 主机名格式无效。'), { code: 'INVALID_ORACLE_CONFIG' })
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Object.assign(new Error('Oracle 端口必须在 1 到 65535 之间。'), { code: 'INVALID_ORACLE_CONFIG' })
  if (serviceName && (!/^[a-z0-9._$#-]+$/i.test(serviceName) || serviceName.length > 128)) throw Object.assign(new Error('Oracle Service Name 格式无效。'), { code: 'INVALID_ORACLE_CONFIG' })
  if (user && (!/^[a-z][a-z0-9_$#]{0,127}$/i.test(user))) throw Object.assign(new Error('Oracle 用户名格式无效。请使用普通未加引号账号。'), { code: 'INVALID_ORACLE_CONFIG' })
  if (password.length > 1024) throw Object.assign(new Error('Oracle 密码过长。'), { code: 'INVALID_ORACLE_CONFIG' })
  const hasConnectionInput = Boolean(host || serviceName || user || password)
  if (!allowedSchemas.length && enabled && hasConnectionInput) throw Object.assign(new Error('至少需要配置一个允许访问的 Oracle Schema。'), { code: 'INVALID_ORACLE_CONFIG' })
  if (allowedSchemas.length > 50 || allowedSchemas.some(item => !/^[A-Z][A-Z0-9_$#]{0,127}$/.test(item))) throw Object.assign(new Error('Oracle Schema 白名单格式无效。'), { code: 'INVALID_ORACLE_CONFIG' })
  return { enabled, host, port, serviceName, user, password, allowedSchemas }
}

function publicConfiguration(config = {}) {
  return {
    enabled: config.enabled !== false,
    host: config.host || '',
    port: Number(config.port || DEFAULT_PORT),
    serviceName: config.serviceName || '',
    user: config.user || '',
    allowedSchemas: [...(config.allowedSchemas || [])],
    configured: Boolean(config.enabled !== false && config.host && config.serviceName && config.user && config.password && config.allowedSchemas?.length),
    driver: 'node-oracledb Thin',
    databaseCompatibility: 'Oracle Database'
  }
}

function quoteIdentifier(value, label = '标识符') {
  const text = String(value || '')
  if (!text || text.length > 128 || /[\0\r\n]/.test(text)) throw Object.assign(new Error(`${label}无效。`), { code: 'ORACLE_INVALID_IDENTIFIER' })
  return `"${text.replace(/"/g, '""')}"`
}

function normalizeLimit(value) { return Math.max(1, Math.min(Number(value) || DEFAULT_MAX_ROWS, HARD_MAX_ROWS)) }
function normalizeTimeout(value) { return Math.max(1_000, Math.min(Number(value) || DEFAULT_TIMEOUT_MS, HARD_TIMEOUT_MS)) }
function normalizePattern(value) { return String(value || '').trim().toUpperCase().slice(0, 128) }

function serializeValue(value) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (Buffer.isBuffer(value)) return `[BINARY ${value.length} bytes]`
  if (typeof value === 'object') return `[${value.constructor?.name || 'OBJECT'} omitted]`
  const text = String(value)
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…[truncated]` : text
}

function typedBind(value, valueType, name, binds) {
  const type = String(valueType || 'auto').toLowerCase()
  const text = String(value ?? '')
  if (type === 'auto') { binds[name] = value; return `:${name}` }
  if (type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw Object.assign(new Error('date 过滤值必须使用 YYYY-MM-DD。'), { code: 'ORACLE_INVALID_FILTER_VALUE' })
    binds[name] = text; return `TO_DATE(:${name}, 'YYYY-MM-DD')`
  }
  if (type === 'timestamp') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/.test(text)) throw Object.assign(new Error('timestamp 过滤值必须使用不带时区的 ISO 8601 格式。'), { code: 'ORACLE_INVALID_FILTER_VALUE' })
    binds[name] = text.includes('.') ? text : `${text}.0`; return `TO_TIMESTAMP(:${name}, 'YYYY-MM-DD"T"HH24:MI:SS.FF')`
  }
  if (type === 'timestamp_tz') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) throw Object.assign(new Error('timestamp_tz 过滤值必须使用带 Z 或 ±HH:MM 时区的 ISO 8601 格式。'), { code: 'ORACLE_INVALID_FILTER_VALUE' })
    const zoned = text.endsWith('Z') ? `${text.slice(0, -1)}+00:00` : text
    binds[name] = /\.\d+(?:[+-]\d{2}:\d{2})$/.test(zoned) ? zoned : zoned.replace(/([+-]\d{2}:\d{2})$/, '.0$1')
    return `TO_TIMESTAMP_TZ(:${name}, 'YYYY-MM-DD"T"HH24:MI:SS.FFTZH:TZM')`
  }
  throw Object.assign(new Error(`不支持的过滤值类型：${valueType}`), { code: 'ORACLE_INVALID_FILTER_VALUE' })
}

function buildStructuredSelect(input = {}) {
  const owner = quoteIdentifier(String(input.schema || '').toUpperCase(), 'Schema')
  const object = quoteIdentifier(input.object, '表或视图名')
  const requestedColumns = Array.isArray(input.columns) ? input.columns.filter(Boolean).slice(0, 100) : []
  const columns = requestedColumns.length ? requestedColumns.map(item => quoteIdentifier(item, '列名')).join(', ') : '*'
  const binds = {}
  const clauses = []
  const allowedOperators = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'is_null', 'is_not_null'])
  for (const [index, filter] of (Array.isArray(input.filters) ? input.filters : []).slice(0, 20).entries()) {
    const column = quoteIdentifier(filter?.column, '过滤列名')
    const operator = String(filter?.operator || 'eq')
    if (!allowedOperators.has(operator)) throw Object.assign(new Error(`不支持的过滤操作符：${operator}`), { code: 'ORACLE_INVALID_FILTER' })
    if (operator === 'is_null') { clauses.push(`${column} IS NULL`); continue }
    if (operator === 'is_not_null') { clauses.push(`${column} IS NOT NULL`); continue }
    if (operator === 'in') {
      const values = Array.isArray(filter.value) ? filter.value.slice(0, 50) : []
      if (!values.length) throw Object.assign(new Error('IN 过滤必须提供至少一个值。'), { code: 'ORACLE_INVALID_FILTER' })
      const names = values.map((value, valueIndex) => { const name = `b${index}_${valueIndex}`; return typedBind(value, filter.valueType, name, binds) })
      clauses.push(`${column} IN (${names.join(', ')})`)
      continue
    }
    const symbols = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE' }
    const name = `b${index}`
    const expression = typedBind(filter.value, filter.valueType, name, binds)
    clauses.push(`${column} ${symbols[operator]} ${expression}`)
  }
  const order = (Array.isArray(input.orderBy) ? input.orderBy : []).slice(0, 10).map(item => `${quoteIdentifier(item?.column, '排序列名')} ${String(item?.direction || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`)
  const limit = normalizeLimit(input.limit)
  let sql = `SELECT ${columns} FROM ${owner}.${object}`
  if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`
  if (order.length) sql += ` ORDER BY ${order.join(', ')}`
  sql = `SELECT * FROM (${sql}) WHERE ROWNUM <= :dashou_max_rows`
  binds.dashou_max_rows = limit
  return { sql, binds, limit }
}

function buildStructuredAggregate(input = {}) {
  const owner = quoteIdentifier(String(input.schema || '').toUpperCase(), 'Schema')
  const object = quoteIdentifier(input.object, '表或视图名')
  const groupBy = (Array.isArray(input.groupBy) ? input.groupBy : []).slice(0, 10).map(item => quoteIdentifier(item, '分组列名'))
  const allowedFunctions = new Set(['count', 'min', 'max', 'avg', 'sum'])
  const aggregates = (Array.isArray(input.aggregates) ? input.aggregates : []).slice(0, 20).map((item, index) => {
    const fn = String(item?.function || '').toLowerCase()
    if (!allowedFunctions.has(fn)) throw Object.assign(new Error(`不支持的聚合函数：${fn}`), { code: 'ORACLE_INVALID_AGGREGATE' })
    const column = fn === 'count' && (item.column === '*' || !item.column) ? '*' : quoteIdentifier(item.column, '聚合列名')
    const alias = quoteIdentifier(item.alias || `${fn}_${index + 1}`, '聚合别名')
    return `${fn.toUpperCase()}(${column}) ${alias}`
  })
  if (!aggregates.length) throw Object.assign(new Error('至少需要一个聚合指标。'), { code: 'ORACLE_INVALID_AGGREGATE' })
  const binds = {}
  const clauses = []
  const allowedOperators = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'is_null', 'is_not_null'])
  for (const [index, filter] of (Array.isArray(input.filters) ? input.filters : []).slice(0, 20).entries()) {
    const column = quoteIdentifier(filter?.column, '过滤列名')
    const operator = String(filter?.operator || 'eq')
    if (!allowedOperators.has(operator)) throw Object.assign(new Error(`不支持的过滤操作符：${operator}`), { code: 'ORACLE_INVALID_FILTER' })
    if (operator === 'is_null') { clauses.push(`${column} IS NULL`); continue }
    if (operator === 'is_not_null') { clauses.push(`${column} IS NOT NULL`); continue }
    if (operator === 'in') {
      const values = Array.isArray(filter.value) ? filter.value.slice(0, 50) : []
      if (!values.length) throw Object.assign(new Error('IN 过滤必须提供至少一个值。'), { code: 'ORACLE_INVALID_FILTER' })
      const names = values.map((value, valueIndex) => { const name = `b${index}_${valueIndex}`; return typedBind(value, filter.valueType, name, binds) })
      clauses.push(`${column} IN (${names.join(', ')})`)
      continue
    }
    const symbols = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE' }
    const name = `b${index}`; const expression = typedBind(filter.value, filter.valueType, name, binds); clauses.push(`${column} ${symbols[operator]} ${expression}`)
  }
  const limit = normalizeLimit(input.limit || 200)
  const select = [...groupBy, ...aggregates].join(', ')
  let sql = `SELECT ${select} FROM ${owner}.${object}`
  if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`
  if (groupBy.length) sql += ` GROUP BY ${groupBy.join(', ')}`
  sql = `SELECT * FROM (${sql}) WHERE ROWNUM <= :dashou_max_rows`
  binds.dashou_max_rows = limit
  return { sql, binds, limit }
}

function createOracleReadonlyManager({ getConfiguration, logger, loadDriver = () => require('oracledb') }) {
  function configuration() { return normalizeConfiguration(getConfiguration?.() || {}) }
  function configured() { return publicConfiguration(configuration()).configured }
  function assertAllowedSchema(value) {
    const schema = String(value || '').trim().toUpperCase()
    if (!configuration().allowedSchemas.includes(schema)) throw Object.assign(new Error(`Schema ${schema || '(empty)'} 不在数据库连接的允许名单中。`), { code: 'ORACLE_SCHEMA_DENIED' })
    return schema
  }

  async function withReadonlyConnection(operation, metadata, callback) {
    const config = configuration()
    if (!publicConfiguration(config).configured) return failure('ORACLE_NOT_CONFIGURED', '请先在 Agent 设置中配置并启用 Oracle 只读连接。')
    if (metadata?.signal?.aborted) return abortedFailure()
    let connection
    let abortListener
    const startedAt = Date.now()
    try {
      const oracledb = loadDriver()
      oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT
      connection = await oracledb.getConnection({ user: config.user, password: config.password, connectString: `${config.host}:${config.port}/${config.serviceName}`, externalAuth: false })
      if (metadata?.signal?.aborted) return abortedFailure()
      abortListener = () => {
        if (typeof connection?.break === 'function') Promise.resolve(connection.break()).catch(() => {})
      }
      metadata?.signal?.addEventListener('abort', abortListener, { once: true })
      connection.callTimeout = normalizeTimeout(metadata?.timeoutMs)
      await connection.execute('SET TRANSACTION READ ONLY')
      const data = await callback(connection, oracledb)
      if (metadata?.signal?.aborted) return abortedFailure()
      await logger?.log('database', operation, { ok: true, durationMs: Date.now() - startedAt, rowCount: data?.rows?.length ?? null }, { runId: metadata?.runId || null })
      return success(data)
    } catch (error) {
      if (metadata?.signal?.aborted) return abortedFailure()
      await logger?.log('database', `${operation}.failed`, { ok: false, durationMs: Date.now() - startedAt, code: error.code || null, error: error.message }, { runId: metadata?.runId || null, level: 'warning' })
      return failure(error.code || 'ORACLE_QUERY_FAILED', `Oracle 只读操作失败：${error.message}`)
    } finally {
      if (abortListener) metadata?.signal?.removeEventListener('abort', abortListener)
      if (connection) {
        try { await connection.rollback() } catch {}
        try { await connection.close() } catch {}
      }
    }
  }

  function rows(result) {
    return (result.rows || []).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, serializeValue(value)])))
  }

  async function test(metadata = {}) {
    return withReadonlyConnection('connection.test', metadata, async connection => {
      const result = await connection.execute("SELECT SYS_CONTEXT('USERENV','DB_NAME') DB_NAME, SYS_CONTEXT('USERENV','CURRENT_SCHEMA') CURRENT_SCHEMA FROM DUAL", {}, { maxRows: 1 })
      return { connected: true, ...rows(result)[0] }
    })
  }

  async function databaseInfo(_input = {}, metadata = {}) {
    return withReadonlyConnection('info.read', metadata, async connection => {
      const identity = await connection.execute("SELECT SYS_CONTEXT('USERENV','DB_NAME') DB_NAME, SYS_CONTEXT('USERENV','SERVICE_NAME') SERVICE_NAME, SYS_CONTEXT('USERENV','CURRENT_USER') CURRENT_USER, SYS_CONTEXT('USERENV','CURRENT_SCHEMA') CURRENT_SCHEMA FROM DUAL", {}, { maxRows: 1 })
      let versions = []
      try { versions = rows(await connection.execute("SELECT PRODUCT, VERSION, STATUS FROM PRODUCT_COMPONENT_VERSION WHERE ROWNUM <= 20", {}, { maxRows: 20 })) } catch {}
      return { identity: rows(identity)[0], versions, serverVersion: connection.oracleServerVersionString || null, mode: connection.thin === false ? 'thick' : 'thin' }
    })
  }

  async function listSchemas(input = {}, metadata = {}) {
    return withReadonlyConnection('schema.list', metadata, async connection => {
      const limit = normalizeLimit(input.limit || 100)
      const pattern = normalizePattern(input.pattern)
      const schemas = configuration().allowedSchemas.filter(item => !pattern || item.includes(pattern)).slice(0, limit)
      if (!schemas.length) return { rows: [], limit }
      const binds = Object.fromEntries(schemas.map((schema, index) => [`schema${index}`, schema]))
      const result = await connection.execute(`SELECT USERNAME, CREATED FROM ALL_USERS WHERE USERNAME IN (${schemas.map((_, index) => `:schema${index}`).join(', ')}) ORDER BY USERNAME`, binds, { maxRows: limit })
      return { rows: rows(result), limit }
    })
  }

  async function listObjects(input = {}, metadata = {}) {
    return withReadonlyConnection('object.list', metadata, async connection => {
      const schema = assertAllowedSchema(input.schema)
      const limit = normalizeLimit(input.limit || 200)
      const pattern = normalizePattern(input.pattern)
      const types = Array.isArray(input.types) && input.types.length ? input.types.filter(type => ['TABLE', 'VIEW', 'MATERIALIZED VIEW'].includes(type)).slice(0, 3) : ['TABLE', 'VIEW']
      if (!types.length) return { rows: [], limit }
      const typeBinds = Object.fromEntries(types.map((type, index) => [`type${index}`, type]))
      const result = await connection.execute(`SELECT OWNER, OBJECT_NAME, OBJECT_TYPE, STATUS, LAST_DDL_TIME FROM ALL_OBJECTS WHERE OWNER = :owner AND OBJECT_TYPE IN (${types.map((_, index) => `:type${index}`).join(', ')}) AND (:pattern IS NULL OR OBJECT_NAME LIKE :pattern ESCAPE '\\') AND ROWNUM <= :max_rows ORDER BY OBJECT_TYPE, OBJECT_NAME`, { owner: schema, pattern: pattern ? `%${pattern}%` : null, max_rows: limit, ...typeBinds }, { maxRows: limit })
      return { rows: rows(result), limit }
    })
  }

  async function describeObject(input = {}, metadata = {}) {
    return withReadonlyConnection('object.describe', metadata, async connection => {
      const owner = assertAllowedSchema(input.schema)
      const name = String(input.object || '')
      const base = { owner, name }
      const columns = await connection.execute('SELECT COLUMN_ID, COLUMN_NAME, DATA_TYPE, DATA_LENGTH, DATA_PRECISION, DATA_SCALE, NULLABLE, DATA_DEFAULT FROM ALL_TAB_COLUMNS WHERE OWNER = :owner AND TABLE_NAME = :name ORDER BY COLUMN_ID', base, { maxRows: 1000 })
      const comments = await connection.execute('SELECT COLUMN_NAME, COMMENTS FROM ALL_COL_COMMENTS WHERE OWNER = :owner AND TABLE_NAME = :name AND COMMENTS IS NOT NULL ORDER BY COLUMN_NAME', base, { maxRows: 1000 })
      const constraints = await connection.execute("SELECT C.CONSTRAINT_NAME, C.CONSTRAINT_TYPE, C.STATUS, CC.COLUMN_NAME, CC.POSITION FROM ALL_CONSTRAINTS C LEFT JOIN ALL_CONS_COLUMNS CC ON CC.OWNER=C.OWNER AND CC.CONSTRAINT_NAME=C.CONSTRAINT_NAME AND CC.TABLE_NAME=C.TABLE_NAME WHERE C.OWNER=:owner AND C.TABLE_NAME=:name AND C.CONSTRAINT_TYPE IN ('P','U','R','C') ORDER BY C.CONSTRAINT_NAME, CC.POSITION", base, { maxRows: 2000 })
      const indexes = await connection.execute('SELECT I.INDEX_NAME, I.UNIQUENESS, IC.COLUMN_NAME, IC.COLUMN_POSITION FROM ALL_INDEXES I JOIN ALL_IND_COLUMNS IC ON IC.INDEX_OWNER=I.OWNER AND IC.INDEX_NAME=I.INDEX_NAME WHERE I.TABLE_OWNER=:owner AND I.TABLE_NAME=:name ORDER BY I.INDEX_NAME, IC.COLUMN_POSITION', base, { maxRows: 2000 })
      return { owner, object: name, columns: rows(columns), comments: rows(comments), constraints: rows(constraints), indexes: rows(indexes) }
    })
  }

  async function query(input = {}, metadata = {}) {
    try { assertAllowedSchema(input.schema) } catch (error) { return failure(error.code, error.message) }
    let built
    try { built = buildStructuredSelect(input) } catch (error) { return failure(error.code || 'ORACLE_INVALID_QUERY', error.message) }
    return withReadonlyConnection('data.query', { ...metadata, timeoutMs: input.timeoutMs }, async connection => {
      const result = await connection.execute(built.sql, built.binds, { maxRows: built.limit, fetchArraySize: Math.min(built.limit, 100), fetchInfo: {} })
      return { rows: rows(result), columns: (result.metaData || []).map(item => ({ name: item.name, dbTypeName: item.dbTypeName || null, nullable: item.nullable ?? null })), rowCount: result.rows?.length || 0, limit: built.limit, truncated: (result.rows?.length || 0) >= built.limit }
    })
  }

  async function aggregate(input = {}, metadata = {}) {
    try { assertAllowedSchema(input.schema) } catch (error) { return failure(error.code, error.message) }
    let built
    try { built = buildStructuredAggregate(input) } catch (error) { return failure(error.code || 'ORACLE_INVALID_AGGREGATE', error.message) }
    return withReadonlyConnection('data.aggregate', { ...metadata, timeoutMs: input.timeoutMs }, async connection => {
      const result = await connection.execute(built.sql, built.binds, { maxRows: built.limit, fetchArraySize: Math.min(built.limit, 100) })
      return { rows: rows(result), rowCount: result.rows?.length || 0, limit: built.limit, truncated: (result.rows?.length || 0) >= built.limit }
    })
  }

  return { aggregate, buildStructuredSelect, configured, databaseInfo, describeObject, listObjects, listSchemas, publicConfiguration: () => publicConfiguration(configuration()), query, test }
}

module.exports = { HARD_MAX_ROWS, buildStructuredAggregate, buildStructuredSelect, createOracleReadonlyManager, normalizeConfiguration, publicConfiguration, quoteIdentifier }
