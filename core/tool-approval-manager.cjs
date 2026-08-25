const crypto = require('node:crypto')

function createToolApprovalManager({ logger, maxRecords = 200 } = {}) {
  const records = []
  const waiters = new Map()

  function publicRecord(record) { return { ...record } }
  function list(rootId = null) { return records.filter(record => !rootId || record.rootId === rootId).map(publicRecord) }

  function settle(id, status, approved, reason = '') {
    const record = records.find(item => item.id === id)
    if (!record) return { ok: false, error: { code: 'TOOL_APPROVAL_NOT_FOUND', message: '工具审批不存在。' } }
    if (record.status !== 'pending') return { ok: false, error: { code: 'TOOL_APPROVAL_NOT_PENDING', message: '该工具审批已经处理。' } }
    record.status = status
    record.decidedAt = new Date().toISOString()
    if (reason) record.reason = reason
    const waiter = waiters.get(id)
    waiters.delete(id)
    waiter?.cleanup()
    waiter?.resolve({ approved, approval: publicRecord(record) })
    Promise.resolve(logger?.log('policy', `tool_approval.${status}`, { id, rootId: record.rootId, toolName: record.toolName, risk: record.policy?.risk }, { runId: record.runId || null, level: approved ? 'info' : 'warn' })).catch(() => {})
    return { ok: true, data: publicRecord(record) }
  }

  function request(input = {}, metadata = {}) {
    const record = {
      id: crypto.randomUUID(),
      kind: 'tool',
      rootId: input.rootId,
      runId: input.runId || null,
      taskId: input.taskId || null,
      toolCallId: input.toolCallId || null,
      toolName: input.toolName,
      arguments: input.arguments || {},
      policy: input.policy || null,
      status: 'pending',
      createdAt: new Date().toISOString()
    }
    records.unshift(record)
    while (records.length > maxRecords) {
      const removable = records.findLastIndex(item => item.status !== 'pending')
      if (removable < 0) break
      records.splice(removable, 1)
    }
    metadata.onEvent?.({ type: 'approval_required', approval: { kind: 'tool', toolApproval: publicRecord(record) } })
    Promise.resolve(logger?.log('policy', 'tool_approval.required', { id: record.id, rootId: record.rootId, toolName: record.toolName, risk: record.policy?.risk, rule: record.policy?.rule }, { runId: record.runId })).catch(() => {})
    return new Promise(resolve => {
      const onAbort = () => settle(record.id, 'cancelled', false, 'Agent 运行已取消。')
      const cleanup = () => metadata.signal?.removeEventListener('abort', onAbort)
      waiters.set(record.id, { resolve, cleanup })
      if (metadata.signal?.aborted) onAbort()
      else metadata.signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  function approve(id) { return settle(id, 'approved', true) }
  function reject(id) { return settle(id, 'rejected', false, '用户拒绝了这次工具调用。') }
  function cancelAll(reason = 'Core 正在停止。') {
    for (const record of records.filter(item => item.status === 'pending')) settle(record.id, 'cancelled', false, reason)
  }

  return { approve, cancelAll, list, reject, request }
}

module.exports = { createToolApprovalManager }
