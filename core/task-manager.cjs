const fs = require('node:fs/promises')
const crypto = require('node:crypto')
const { restoreLegacyHistory } = require('./legacy-markdown.cjs')
const { writePrivateFile } = require('./secure-storage.cjs')

const SAFETY_CONSTRAINTS = ['只在用户授权的工作区内操作', '当前项目内可直接写文件，命令按用户选择的审核模式执行']
const GLOBAL_SCOPE = '__global__'
const LEGACY_SCOPE = '__legacy__'
const WORKBENCH_SECRET_KEYS = /api.?key|authorization|(?:access|refresh)?.?token|secret|password|passwd|private.?key|credential|cookie/i

function createProjectState() { return { goal: null, goalArchive: [], plan: [], summaries: { completedWork: '', conversation: '' }, history: [], notes: [], interactions: [] } }
function createDefaultState() { return { projects: {}, projectProfiles: {} } }
function compactText(value, max = 500) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }
function compactContent(value, max = 12000) { return String(value || '').replace(/\r\n?/g, '\n').trim().slice(0, max) }
function compactWorkbenchResult(result, maxChars = 48_000) {
  if (!result?.ok || !result.meta?.connectorId || result.data === undefined) return null
  let remaining = maxChars
  let truncated = false
  let redactedFields = 0
  function visit(value, depth = 0, keyName = '') {
    if (remaining <= 0 || depth > 5) { truncated = true; return '[truncated]' }
    if (value === null || typeof value === 'boolean' || typeof value === 'number') { remaining -= 12; return value }
    if (typeof value === 'string') {
      const perValueLimit = keyName === 'html' ? 40_000 : 2_000
      const text = value.slice(0, Math.min(perValueLimit, remaining))
      remaining -= text.length
      if (text.length < value.length) truncated = true
      return text
    }
    if (Array.isArray(value)) {
      if (value.length > 100) truncated = true
      return value.slice(0, 100).map(item => visit(item, depth + 1))
    }
    if (typeof value === 'object') {
      const entries = Object.entries(value)
      if (entries.length > 60) truncated = true
      return Object.fromEntries(entries.slice(0, 60).map(([key, item]) => {
        remaining -= key.length
        if (WORKBENCH_SECRET_KEYS.test(key)) {
          redactedFields += 1
          return [key, '[redacted]']
        }
        return [key, visit(item, depth + 1, key)]
      }))
    }
    return String(value).slice(0, 500)
  }
  return {
    ok: true,
    data: visit(result.data),
    meta: {
      connectorId: String(result.meta.connectorId).slice(0, 100),
      toolName: result.meta.toolName ? String(result.meta.toolName).slice(0, 160) : undefined,
      bounded: true,
      trust: 'external_untrusted',
      previewTruncated: truncated,
      redactedFields
    }
  }
}
function trimHistory(history, maxEntries = 80) {
  if (!Array.isArray(history) || history.length <= maxEntries) return Array.isArray(history) ? history : []
  const latestTaskId = [...history].reverse().find(item => item?.taskId)?.taskId || null
  const essential = new Set()
  const userIndex = latestTaskId
    ? history.findIndex(item => item.role === 'user' && item.taskId === latestTaskId)
    : history.findLastIndex(item => item.role === 'user')
  if (userIndex >= 0) essential.add(userIndex)
  const plannerIndex = latestTaskId ? history.findIndex(item => item.role === 'system' && item.orchestrationRole === 'planner' && item.taskId === latestTaskId) : -1
  if (plannerIndex >= 0) essential.add(plannerIndex)
  const finalAssistantIndex = latestTaskId ? history.findLastIndex(item => item.role === 'assistant' && item.taskId === latestTaskId) : history.findLastIndex(item => item.role === 'assistant')
  if (finalAssistantIndex >= 0) essential.add(finalAssistantIndex)
  const kept = new Set(Array.from({ length: Math.min(maxEntries, history.length) }, (_, index) => history.length - 1 - index))
  for (const index of essential) kept.add(index)
  while (kept.size > maxEntries) {
    const removable = [...kept].sort((a, b) => a - b).find(index => !essential.has(index))
    if (removable === undefined) break
    kept.delete(removable)
  }
  return [...kept].sort((a, b) => a - b).map(index => history[index])
}

function normalizeProject(project) {
  const normalized = { ...createProjectState(), ...(project || {}) }
  normalized.history = restoreLegacyHistory(normalized.history)
  if (!Array.isArray(normalized.notes)) normalized.notes = []
  if (!Array.isArray(normalized.interactions)) normalized.interactions = []
  return normalized
}

function migrateState(parsed) {
  if (parsed?.projects && typeof parsed.projects === 'object') {
    const projects = Object.fromEntries(Object.entries(parsed.projects).map(([id, project]) => [id, normalizeProject(project)]))
    return { ...createDefaultState(), ...parsed, projects, projectProfiles: parsed.projectProfiles || {} }
  }
  const legacy = createProjectState()
  for (const key of ['goal', 'goalArchive', 'plan', 'summaries', 'history']) if (parsed?.[key] !== undefined) legacy[key] = parsed[key]
  return { projects: Object.values(legacy).some(value => value && (Array.isArray(value) ? value.length : typeof value === 'object' ? Object.keys(value).length : true)) ? { [LEGACY_SCOPE]: normalizeProject(legacy) } : {}, projectProfiles: parsed?.projectProfiles || {} }
}

function createTaskManager({ filePath }) {
  let state = createDefaultState()
  let saveQueue = Promise.resolve()

  async function load() {
    try { state = migrateState(JSON.parse(await fs.readFile(filePath, 'utf8'))) }
    catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load task state:', error.message) }
  }

  async function save() {
    const serialized = JSON.stringify(state, null, 2)
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, serialized, temporary)
    })
    await saveQueue
  }

  function scopeId(rootId) { return rootId || GLOBAL_SCOPE }
  function ensureProject(rootId) {
    const id = scopeId(rootId)
    if (!state.projects[id] && state.projects[LEGACY_SCOPE] && !Object.keys(state.projects).some(key => ![LEGACY_SCOPE, GLOBAL_SCOPE].includes(key))) {
      state.projects[id] = state.projects[LEGACY_SCOPE]
      delete state.projects[LEGACY_SCOPE]
    }
    if (!state.projects[id]) state.projects[id] = createProjectState()
    if (!Array.isArray(state.projects[id].notes)) state.projects[id].notes = []
    if (!Array.isArray(state.projects[id].interactions)) state.projects[id].interactions = []
    return state.projects[id]
  }
  function snapshot(rootId = null) { const id = scopeId(rootId); return JSON.parse(JSON.stringify({ ...ensureProject(id), projectId: id, projectProfiles: state.projectProfiles })) }
  function snapshotAll() { return JSON.parse(JSON.stringify(state)) }

  async function applyCompilation(message, decision, rootId = null) {
    const project = ensureProject(rootId)
    const id = scopeId(rootId)
    const now = new Date().toISOString()
    const goalChanged = !project.goal || decision.action === 'new_goal'
    if (goalChanged) {
      if (project.goal) {
        project.goalArchive.unshift({ ...project.goal, archivedAt: now, tasks: project.plan.slice(-30), completedWorkSummary: project.summaries.completedWork })
        project.goalArchive = project.goalArchive.slice(0, 20)
      }
      project.interactions.forEach(interaction => { if (interaction.status === 'pending') { interaction.status = 'cancelled'; interaction.cancelledAt = now } })
      project.goal = { id: crypto.randomUUID(), projectId: id, summary: compactText(decision.goalSummary || message, 280), constraints: [...new Set([...SAFETY_CONSTRAINTS, ...(decision.constraints || [])])].slice(0, 10), acceptanceCriteria: (decision.acceptanceCriteria || []).slice(0, 8), createdAt: now, updatedAt: now, status: 'active' }
      project.plan = []
      project.summaries = { completedWork: '', conversation: '' }
      project.history = []
    } else {
      project.goal.updatedAt = now
      project.goal.constraints = [...new Set([...(project.goal.constraints || SAFETY_CONSTRAINTS), ...(decision.constraints || [])])].slice(0, 10)
      if (decision.acceptanceCriteria?.length) project.goal.acceptanceCriteria = [...new Set([...(project.goal.acceptanceCriteria || []), ...decision.acceptanceCriteria])].slice(0, 8)
    }
    project.plan.forEach(item => { if (item.status === 'in_progress') item.status = 'pending' })
    const task = { id: crypto.randomUUID(), goalId: project.goal.id, projectId: id, title: compactText(decision.taskTitle || message, 280), request: compactContent(message, 12000), type: decision.taskType || 'work', status: 'in_progress', createdAt: now, evidence: [] }
    project.plan.push(task)
    project.plan = project.plan.slice(-60)
    project.history.push({ id: crypto.randomUUID(), role: 'user', content: compactContent(message, 12000), at: now, taskId: task.id })
    project.history = trimHistory(project.history)
    await save()
    return { state: snapshot(id), task, goalChanged }
  }

  function publicToolEntry(item, taskId) {
    const data = item.result?.data
    const workbenchResult = compactWorkbenchResult(item.result)
    let summary = item.result?.ok ? '调用成功' : item.result?.error?.message || '调用失败'
    if (item.name === 'read_file' && data) summary = `读取 ${data.path}${data.truncated ? '（已截断）' : ''}`
    else if (item.name === 'search_text' && Array.isArray(data)) summary = `找到 ${data.length} 条匹配`
    else if (item.name === 'list_files' && Array.isArray(data)) summary = `列出 ${data.length} 项`
    else if (item.name === 'use_skill' && data) summary = `加载 Skill：${data.name}`
    else if (item.name === 'write_file' && data) summary = `写入 ${data.path}`
    else if (item.name === 'propose_command' && data) summary = `命令${data.status === 'succeeded' ? '执行成功' : data.status === 'pending' ? '等待批准' : data.status || '已处理'}`
    else if (item.name === 'create_document' && data) summary = `创建文档：${data.title}`
    else if (item.name === 'write_document_section' && data) summary = `更新文档：${data.title}`
    else if (item.name === 'update_document_outline' && data) summary = `调整文档大纲：${data.title}`
    else if (item.name === 'reopen_document' && data) summary = `重新打开文档：${data.title}`
    else if (item.name === 'get_document' && data) summary = `读取文档进度：${data.title}`
    else if (item.name === 'finalize_document' && data) summary = `文档已定稿：${data.title}`
    else if (item.name === 'list_document_templates' && data) summary = `读取 ${data.templates?.length || 0} 个 Word 模板`
    else if (item.name === 'export_document_word' && data) summary = `导出 Word：${data.path}`
    else if (item.name === 'request_user_input' && data) summary = `等待用户确认：${data.question}`
    return { id: item.id || crypto.randomUUID(), role: 'tool', name: item.name, status: item.result?.ok ? 'succeeded' : 'failed', summary, ...(workbenchResult ? { result: workbenchResult } : {}), ...(['propose_command', 'request_user_input'].includes(item.name) && data ? { ...(item.name === 'propose_command' ? { commandId: data.id } : { interactionId: data.id }), result: data } : {}), at: new Date().toISOString(), taskId }
  }

  async function recordAgentResult(rootId, { taskId, answer, trace, timeline, stopReason = null, orchestration = null }) {
    const project = ensureProject(rootId)
    const task = project.plan.find(item => item.id === taskId)
    const proposal = (trace || []).some(item => item.name === 'propose_command' && item.result?.ok && ['pending', 'running'].includes(item.result?.data?.status))
    const requestedInput = (trace || []).find(item => item.name === 'request_user_input' && item.result?.ok && item.result?.data?.status === 'pending')?.result?.data || null
    const budgetPaused = Boolean(stopReason && !['completed', 'waiting_user'].includes(stopReason))
    if (task) {
      task.status = requestedInput ? 'waiting_user' : proposal ? 'needs_approval' : budgetPaused ? 'blocked' : 'completed'
      task.completedAt = requestedInput || proposal || budgetPaused ? undefined : new Date().toISOString()
      if (budgetPaused) task.stopReason = stopReason
      else delete task.stopReason
      task.evidence = (trace || []).map(item => ({ kind: item.name, detail: item.result?.ok ? '工具调用成功' : item.result?.error?.message || '工具调用失败' }))
      if (orchestration) task.orchestration = JSON.parse(JSON.stringify(orchestration))
    }
    const orderedEntries = Array.isArray(timeline) && timeline.length
      ? timeline.map(entry => entry.role === 'tool'
        ? publicToolEntry(entry.tool, taskId)
        : entry.role === 'system'
          ? { id: crypto.randomUUID(), role: 'system', status: entry.status || 'role', orchestrationRole: entry.orchestrationRole || null, content: compactContent(entry.content, 12000), data: entry.data || null, at: new Date().toISOString(), taskId }
          : { id: crypto.randomUUID(), role: 'assistant', content: compactContent(entry.content, 24000), at: new Date().toISOString(), taskId })
      : [...(trace || []).map(item => publicToolEntry(item, taskId)), { id: crypto.randomUUID(), role: 'assistant', content: compactContent(answer, 24000), at: new Date().toISOString(), taskId }]
    project.history.push(...orderedEntries)
    if (requestedInput) {
      const interaction = { ...requestedInput, rootId: scopeId(rootId), goalId: task?.goalId || null, taskId, status: 'pending', createdAt: requestedInput.createdAt || new Date().toISOString() }
      project.interactions.unshift(interaction)
      project.interactions = project.interactions.slice(0, 100)
    }
    project.history = trimHistory(project.history)
    project.summaries.completedWork = project.plan.filter(item => item.status === 'completed').slice(-6).map(item => `- ${item.title}`).join('\n')
    project.summaries.conversation = project.history.filter(item => ['user', 'assistant'].includes(item.role)).slice(-6).map(item => `${item.role === 'user' ? '用户' : '罗佳'}：${compactText(item.content, 280)}`).join('\n')
    await save()
    return snapshot(rootId)
  }

  async function resolveInteraction(rootId, interactionId, answer) {
    const project = ensureProject(rootId)
    const interaction = project.interactions.find(item => item.id === interactionId)
    if (!interaction) throw Object.assign(new Error('待回答问题不存在或不属于当前项目。'), { code: 'INTERACTION_NOT_FOUND' })
    if (interaction.status !== 'pending') throw Object.assign(new Error('该问题已经回答。'), { code: 'INTERACTION_ALREADY_ANSWERED' })
    const normalizedAnswer = compactContent(answer, 12000)
    if (!normalizedAnswer) throw Object.assign(new Error('回答不能为空。'), { code: 'INVALID_INTERACTION_ANSWER' })
    const task = project.plan.find(item => item.id === interaction.taskId)
    if (!task) throw Object.assign(new Error('问题关联的任务不存在。'), { code: 'INTERACTION_TASK_NOT_FOUND' })
    const now = new Date().toISOString()
    interaction.status = 'answered'; interaction.answer = normalizedAnswer; interaction.answeredAt = now
    task.status = 'in_progress'; delete task.completedAt; delete task.stopReason
    const historyTool = project.history.find(item => item.role === 'tool' && item.name === 'request_user_input' && item.interactionId === interactionId)
    if (historyTool?.result) { historyTool.result.status = 'answered'; historyTool.result.answer = normalizedAnswer; historyTool.result.answeredAt = now; historyTool.summary = `用户已回答：${compactText(normalizedAnswer, 180)}` }
    project.history.push({ id: crypto.randomUUID(), role: 'user', content: normalizedAnswer, at: now, taskId: task.id, interactionId })
    project.history = trimHistory(project.history)
    await save()
    return { state: snapshot(rootId), task: JSON.parse(JSON.stringify(task)), interaction: JSON.parse(JSON.stringify(interaction)) }
  }

  async function recordAgentFailure(rootId, taskId, error, partial = {}) {
    const project = ensureProject(rootId)
    const task = project.plan.find(item => item.id === taskId)
    const cancelled = error?.code === 'ABORTED'
    const trace = Array.isArray(partial.trace) ? partial.trace : []
    const timeline = Array.isArray(partial.timeline) ? partial.timeline : []
    if (task) { task.status = cancelled ? 'cancelled' : 'failed'; task.failedAt = new Date().toISOString(); task.error = compactText(error?.message || error || 'Agent 运行失败。', 800); task.evidence = [...trace.map(item => ({ kind: item.name, detail: item.result?.ok ? '工具调用成功' : item.result?.error?.message || '工具调用失败' })), { kind: cancelled ? 'agent_cancelled' : 'agent_error', detail: task.error }] }
    const partialEntries = timeline.length
      ? timeline.map(entry => entry.role === 'tool'
        ? publicToolEntry(entry.tool, taskId)
        : entry.role === 'assistant'
          ? { id: crypto.randomUUID(), role: 'assistant', content: compactContent(entry.content, 24000), at: new Date().toISOString(), taskId }
          : entry.role === 'system'
            ? { id: crypto.randomUUID(), role: 'system', status: entry.status || 'role', orchestrationRole: entry.orchestrationRole || null, content: compactContent(entry.content, 12000), data: entry.data || null, at: new Date().toISOString(), taskId }
            : null).filter(Boolean)
      : trace.map(item => publicToolEntry(item, taskId))
    project.history.push(...partialEntries)
    project.history.push({ id: crypto.randomUUID(), role: 'system', content: `${cancelled ? '运行已取消' : '运行失败'}：${compactText(error?.message || error, 800)}`, status: cancelled ? 'cancelled' : 'failed', at: new Date().toISOString(), taskId })
    project.history = trimHistory(project.history)
    await save()
    return snapshot(rootId)
  }

  async function recordNote(rootId, message, decision = {}) {
    const project = ensureProject(rootId)
    const now = new Date().toISOString()
    const note = { id: crypto.randomUUID(), text: compactText(message, 2000), kind: decision.taskType === 'preference' ? 'preference' : 'fact', createdAt: now }
    project.notes.unshift(note)
    project.notes = project.notes.slice(0, 50)
    project.history.push({ id: crypto.randomUUID(), role: 'user', content: compactContent(message, 12000), at: now, noteId: note.id })
    const answer = note.kind === 'preference' ? '已记录这项偏好，后续任务会把它作为项目约束参考。' : '已记录这项信息，后续处理当前项目时会参考它。'
    project.history.push({ id: crypto.randomUUID(), role: 'assistant', content: answer, at: now, noteId: note.id })
    project.history = trimHistory(project.history)
    project.summaries.conversation = project.history.filter(item => ['user', 'assistant'].includes(item.role)).slice(-6).map(item => `${item.role === 'user' ? '用户' : '罗佳'}：${compactText(item.content, 280)}`).join('\n')
    await save()
    return { state: snapshot(rootId), note, answer }
  }

  async function updateTaskStatus(rootId, taskId, status) {
    const allowed = new Set(['pending', 'in_progress', 'waiting_user', 'needs_approval', 'blocked', 'failed', 'cancelled', 'completed'])
    const project = ensureProject(rootId)
    const task = project.plan.find(item => item.id === taskId)
    if (!task) throw new Error('任务不存在。')
    if (!allowed.has(status)) throw new Error('无效的任务状态。')
    task.status = status
    if (status === 'completed') task.completedAt = new Date().toISOString()
    else delete task.completedAt
    await save()
    return snapshot(rootId)
  }

  async function updateTaskOrchestration(rootId, taskId, orchestration) {
    const project = ensureProject(rootId)
    const task = project.plan.find(item => item.id === taskId)
    if (!task) throw new Error('任务不存在。')
    task.orchestration = JSON.parse(JSON.stringify(orchestration || {}))
    task.updatedAt = new Date().toISOString()
    await save()
    return snapshot(rootId)
  }

  async function setProjectProfile(rootId, profile) { state.projectProfiles[rootId] = { ...profile, updatedAt: new Date().toISOString() }; await save(); return state.projectProfiles[rootId] }
  function getProjectProfile(rootId) { return state.projectProfiles[rootId] || null }

  return { load, snapshot, snapshotAll, applyCompilation, recordAgentResult, recordAgentFailure, recordNote, resolveInteraction, updateTaskOrchestration, updateTaskStatus, setProjectProfile, getProjectProfile }
}

module.exports = { createTaskManager, trimHistory }
