const { createOracleReadonlyManager, normalizeConfiguration, publicConfiguration } = require('./oracle-readonly-manager.cjs')

const MAX_CONNECTIONS = 20

function normalizeConnectionId(value) {
  const id = String(value || '').trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw Object.assign(new Error('Oracle 连接 ID 只能包含字母、数字、下划线和连字符。'), { code: 'INVALID_ORACLE_CONFIG' })
  return id
}

function normalizeConnection(input = {}, previous = {}) {
  const id = normalizeConnectionId(input.id === undefined ? previous.id : input.id)
  const label = String(input.label === undefined ? previous.label || id : input.label || '').trim().slice(0, 100)
  if (!label) throw Object.assign(new Error('Oracle 连接名称不能为空。'), { code: 'INVALID_ORACLE_CONFIG' })
  return { id, label, ...normalizeConfiguration(input, previous) }
}

function migrateOracleSettings(input = {}, previous = { connections: [] }) {
  const previousConnections = Array.isArray(previous.connections) ? previous.connections : []
  if (Array.isArray(input.connections)) {
    if (input.connections.length > MAX_CONNECTIONS) throw Object.assign(new Error(`最多配置 ${MAX_CONNECTIONS} 个 Oracle 连接。`), { code: 'INVALID_ORACLE_CONFIG' })
    const ids = new Set()
    const connections = input.connections.map(item => {
      const previousItem = previousConnections.find(existing => existing.id === item.id) || {}
      const normalized = normalizeConnection(item, previousItem)
      if (ids.has(normalized.id)) throw Object.assign(new Error(`Oracle 连接 ID 重复：${normalized.id}`), { code: 'INVALID_ORACLE_CONFIG' })
      ids.add(normalized.id)
      return normalized
    })
    return { version: 2, connections }
  }
  const hasLegacyFields = ['host', 'serviceName', 'user', 'password', 'allowedSchemas'].some(key => input[key] !== undefined)
  if (hasLegacyFields) {
    const prior = previousConnections.find(item => item.id === 'default') || {}
    return { version: 2, connections: [normalizeConnection({ id: 'default', label: '默认 Oracle 库', ...input }, prior)] }
  }
  return { version: 2, connections: previousConnections.map(item => normalizeConnection(item, item)) }
}

function publicOracleSettings(settings = {}) {
  const connections = (settings.connections || []).map(connection => ({ id: connection.id, label: connection.label, ...publicConfiguration(connection) }))
  return { version: 2, connections, configured: connections.some(item => item.configured), configuredCount: connections.filter(item => item.configured).length }
}

function createOracleConnectionsManager({ getSettings, logger, loadDriver }) {
  function connections() { return migrateOracleSettings(getSettings?.() || {}).connections }
  function list() { return publicOracleSettings({ connections: connections() }).connections }
  function selected(connectionId) {
    const configured = list().filter(item => item.configured)
    const id = String(connectionId || '').trim()
    if (!id) {
      if (configured.length === 1) return connections().find(item => item.id === configured[0].id)
      throw Object.assign(new Error(configured.length ? '已配置多个 Oracle 库，必须显式提供 connectionId。' : '尚未配置可用的 Oracle 连接。'), { code: configured.length ? 'ORACLE_CONNECTION_REQUIRED' : 'ORACLE_NOT_CONFIGURED' })
    }
    const connection = connections().find(item => item.id === id)
    if (!connection) throw Object.assign(new Error(`Oracle 连接不存在：${id}`), { code: 'ORACLE_CONNECTION_NOT_FOUND' })
    return connection
  }
  function manager(connectionId) {
    const connection = selected(connectionId)
    return { connection, manager: createOracleReadonlyManager({ getConfiguration: () => connection, logger, loadDriver }) }
  }
  async function invoke(method, input = {}, metadata = {}) {
    let target
    try { target = manager(input.connectionId) } catch (error) { return { ok: false, error: { code: error.code, message: error.message } } }
    const result = await target.manager[method](input, metadata)
    if (result?.ok && result.data && typeof result.data === 'object') result.data.connection = { id: target.connection.id, label: target.connection.label }
    return result
  }
  return {
    configured: () => list().some(item => item.configured),
    list,
    aggregate: (input, metadata) => invoke('aggregate', input, metadata),
    databaseInfo: (input, metadata) => invoke('databaseInfo', input, metadata),
    describeObject: (input, metadata) => invoke('describeObject', input, metadata),
    listObjects: (input, metadata) => invoke('listObjects', input, metadata),
    listSchemas: (input, metadata) => invoke('listSchemas', input, metadata),
    query: (input, metadata) => invoke('query', input, metadata),
    test: (input = {}, metadata = {}) => invoke('test', input, metadata)
  }
}

module.exports = { MAX_CONNECTIONS, createOracleConnectionsManager, migrateOracleSettings, normalizeConnection, publicOracleSettings }
