const DEFAULT_DECISION = {
  action: 'continue_goal',
  goalSummary: '',
  taskTitle: '',
  taskType: 'work',
  constraints: [],
  acceptanceCriteria: [],
  relevantTaskIds: [],
  reason: 'fallback',
  confidence: 0.35
}
const { fetchJsonWithTimeout: fetchWithTimeout } = require('./fetch-with-timeout.cjs')
const { modelTimeoutMs } = require('./model-limits.cjs')
const { modelEndpoint, modelHeaders } = require('./model-connection.cjs')
const { assistantMessage, responseUsage } = require('./model-response.cjs')
const { extractJson } = require('./json-response.cjs')
const RESPONSE_FORMAT_UNSUPPORTED = new Set()
const COMPILER_MINIMAL_BODY_REQUIRED = new Set()

function compact(value, max) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }
function throwIfAborted(signal) { if (signal?.aborted) { const error = new Error('Agent 运行已取消。'); error.code = 'ABORTED'; throw error } }
function compilerJson(payload) {
  const message = assistantMessage(payload)
  return extractJson(message?.content) || extractJson(message?.reasoning_content) || extractJson(message?.reasoning)
}

function inferTaskType(message) {
  const value = String(message || '')
  if (/文档|报告|手册|方案书|word|docx/i.test(value)) return 'document'
  if (/review|审查|复查|审核代码/i.test(value)) return 'review'
  if (/报错|错误|bug|故障|调试|修复/i.test(value)) return 'debug'
  if (/规划|计划|架构|设计/i.test(value)) return 'planning'
  if (/^(怎么|如何|什么|为什么|是否|能不能)|[？?]$/.test(value.trim())) return 'question'
  return 'work'
}

function isIdentityQuery(message) {
  const value = compact(message, 200)
  return /^(?:你(?:到底)?是(?:谁|什么(?:人|东西)?|哪个(?:助手|智能体|agent))|你叫(?:什么|啥)(?:名字)?|介绍(?:一下)?你自己|自我介绍(?:一下)?|who are you|what(?:'s| is) your name)[。！!？?\s]*$/i.test(value)
}

function fastDecision(message, currentGoal) {
  const value = String(message || '').trim()
  if (isIdentityQuery(value)) return normalizeDecision({ action: currentGoal ? 'continue_goal' : 'new_goal', goalSummary: currentGoal?.summary || '了解罗佳的产品身份与能力', taskTitle: value, taskType: 'question', reason: 'deterministic_identity_question', confidence: 1 }, value, currentGoal, false)
  if (!currentGoal) return null
  const explicitNew = /新目标|新的目标|新任务|另一个项目|另外一个项目|换个项目|换个话题|与之前无关|重新开始一个|全新的/i.test(value)
  const clearContinuation = /^(继续|继续吧|开始|开始吧|可以|可以了|好的|好吧|行|行了|下一步|修复|修复一下|改进|改进一下|测试|测试一下|运行|运行一下|执行|执行吧)[。！!？?~～\s]*$/i.test(value)
  if (!explicitNew && clearContinuation) return normalizeDecision({ action: 'continue_goal', goalSummary: currentGoal.summary, taskTitle: value, taskType: inferTaskType(value), reason: 'deterministic_clear_continuation', confidence: 0.96 }, value, currentGoal, false)
  return null
}

function localFallbackDecision(message, currentGoal) {
  const value = String(message || '').trim()
  const explicitNew = /新目标|新的目标|新任务|另一个项目|另外一个项目|换个项目|换个话题|与之前无关|重新开始一个|全新的/i.test(value)
  const durableNote = /^(记住|注意|以后|偏好|我(?:更)?喜欢|不要再|默认)/i.test(value)
  const action = durableNote ? 'note_only' : (!currentGoal || explicitNew ? 'new_goal' : 'continue_goal')
  return normalizeDecision({
    action,
    goalSummary: action === 'new_goal' ? value : currentGoal?.summary,
    taskTitle: value,
    taskType: durableNote ? 'preference' : inferTaskType(value),
    reason: 'local_compatibility_fallback',
    confidence: 0.45
  }, value, currentGoal, false)
}

function normalizeDecision(raw, message, currentGoal, forceNewGoal) {
  const requestedAction = ['new_goal', 'continue_goal', 'note_only'].includes(raw?.action) ? raw.action : null
  const action = forceNewGoal ? 'new_goal' : requestedAction === 'note_only' ? 'note_only' : !currentGoal ? 'new_goal' : requestedAction || 'continue_goal'
  return {
    ...DEFAULT_DECISION,
    action,
    goalSummary: compact(raw?.goalSummary || (action === 'new_goal' ? message : currentGoal?.summary), 280),
    taskTitle: compact(raw?.taskTitle || message, 280),
    taskType: ['work', 'question', 'preference', 'review', 'debug', 'planning', 'document'].includes(raw?.taskType) ? raw.taskType : 'work',
    constraints: Array.isArray(raw?.constraints) ? raw.constraints.map(value => compact(value, 240)).filter(Boolean).slice(0, 8) : [],
    acceptanceCriteria: Array.isArray(raw?.acceptanceCriteria) ? raw.acceptanceCriteria.map(value => compact(value, 240)).filter(Boolean).slice(0, 8) : [],
    relevantTaskIds: Array.isArray(raw?.relevantTaskIds) ? raw.relevantTaskIds.map(String).slice(0, 8) : [],
    reason: compact(raw?.reason || (forceNewGoal ? 'user_forced_new_goal' : 'fallback'), 300),
    confidence: Math.max(0, Math.min(Number(raw?.confidence) || DEFAULT_DECISION.confidence, 1))
  }
}

function createContextCompiler({ getSettings, getTaskState, recallMemory, listSkills, logger }) {
  async function classify(message, { forceNewGoal = false, runId = null, activeRootId = null, signal = null } = {}) {
    const state = getTaskState(activeRootId)
    if (forceNewGoal) return normalizeDecision({}, message, state.goal, true)
    const deterministic = fastDecision(message, state.goal)
    if (deterministic) {
      await logger.log('context', 'compiler_fast_path', { reason: deterministic.reason, action: deterministic.action, taskType: deterministic.taskType }, { runId })
      return deterministic
    }
    const settings = getSettings()
    const COMPILER_TIMEOUT_MS = modelTimeoutMs(settings, 'DASHOU_COMPILER_TIMEOUT_MS')
    const recentTasks = state.plan.slice(-8).map(task => ({ id: task.id, title: task.title, status: task.status }))
    const recentConversation = state.history.filter(item => ['user', 'assistant'].includes(item.role) && String(item.content || '').trim()).slice(-6).map(item => ({ role: item.role, content: compact(item.content, 400) }))
    const instructions = [
      'You are the intent compiler for a coding agent. Classify the newest user message against the current goal.',
      'Return one JSON object only. Never answer the user and never call tools.',
      'action: new_goal when the user changes the intended outcome; continue_goal when it advances, tests, clarifies, or follows up on the current goal; note_only for a durable preference/fact that does not replace the goal.',
      'Use taskType=document when the requested outcome is a technical document, report, manual, proposal, design document, or other structured long-form writing.',
      'Required keys: action, goalSummary, taskTitle, taskType, constraints, acceptanceCriteria, relevantTaskIds, reason, confidence.'
    ].join('\n')
    const contextPrompt = [
      `Current goal: ${JSON.stringify(state.goal)}`,
      `Recent tasks: ${JSON.stringify(recentTasks)}`,
      `Recent conversation: ${JSON.stringify(recentConversation)}`,
      `Newest message: ${JSON.stringify(message)}`
    ].join('\n')
    let parsed = null
    try {
      await logger.log('model', 'compiler_request', { model: settings.model, currentGoalId: state.goal?.id || null }, { runId })
      const endpoint = modelEndpoint(settings)
      const headers = modelHeaders(settings)
      const capabilityKey = `${endpoint}|${settings.model}`
      const standardBody = { model: settings.model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: contextPrompt }], temperature: 0 }
      const minimalBody = { model: settings.model, messages: [{ role: 'user', content: `${instructions}\n\n${contextPrompt}` }] }
      const useMinimalBody = COMPILER_MINIMAL_BODY_REQUIRED.has(capabilityKey)
      const useResponseFormat = !useMinimalBody && !RESPONSE_FORMAT_UNSUPPORTED.has(capabilityKey)
      let response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(useMinimalBody ? minimalBody : useResponseFormat ? { ...standardBody, response_format: { type: 'json_object' } } : standardBody), signal }, COMPILER_TIMEOUT_MS, 'Context Compiler 请求')
      if (response.status === 400 && useResponseFormat) {
        await logger.log('model', 'compiler_compatibility_retry', { reason: 'response_format rejected' }, { runId, level: 'warning' })
        response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(standardBody), signal }, COMPILER_TIMEOUT_MS, 'Context Compiler 兼容请求')
        if (response.ok) RESPONSE_FORMAT_UNSUPPORTED.add(capabilityKey)
      }
      if (response.status === 400 && !useMinimalBody) {
        await logger.log('model', 'compiler_compatibility_retry', { reason: 'standard request body rejected; retrying minimal user message' }, { runId, level: 'warning' })
        response = await fetchWithTimeout(endpoint, { method: 'POST', headers, body: JSON.stringify(minimalBody), signal }, COMPILER_TIMEOUT_MS, 'Context Compiler 最小兼容请求')
        if (response.ok) {
          RESPONSE_FORMAT_UNSUPPORTED.add(capabilityKey)
          COMPILER_MINIMAL_BODY_REQUIRED.add(capabilityKey)
        }
      }
      if (!response.ok) {
        const requestError = new Error(`compiler model request failed (${response.status})`)
        requestError.status = response.status
        throw requestError
      }
      const payload = await response.json()
      parsed = compilerJson(payload)
      if (!parsed) throw new Error('compiler returned invalid JSON')
      await logger.log('model', 'compiler_response', { decision: parsed, usage: responseUsage(payload) }, { runId })
    } catch (error) {
      if (error.code === 'ABORTED') throw error
      await logger.log('model', 'compiler_failed', { error: error.message }, { runId, level: 'warning' })
      if ([400, 404, 405, 415, 422].includes(Number(error.status))) {
        const fallback = localFallbackDecision(message, state.goal)
        await logger.log('context', 'compiler_local_fallback', { status: error.status, decision: fallback, reason: 'model gateway rejected all compatible compiler request shapes' }, { runId, level: 'warning' })
        return fallback
      }
      const compilerError = new Error(`Context Compiler 无法可靠识别当前目标：${error.message}`)
      compilerError.code = 'CONTEXT_COMPILER_FAILED'
      throw compilerError
    }
    return normalizeDecision(parsed, message, state.goal, forceNewGoal)
  }

  async function build({ message, activeRootId, decision, runId = null, signal = null, currentTaskId = null }) {
    throwIfAborted(signal)
    const state = getTaskState(activeRootId)
    const identityQuery = isIdentityQuery(message)
    const enabledSkills = identityQuery ? [] : (await listSkills()).filter(skill => skill.enabled && (!skill.rootId || skill.rootId === activeRootId))
    throwIfAborted(signal)
    let memories = []
    try { if (!identityQuery) memories = await recallMemory(message, { rootId: activeRootId, limit: 4, signal }) } catch (error) {
      if (error.code === 'ABORTED') throw error
      await logger.log('memory', 'recall_failed', { error: error.message }, { runId, level: 'warning' })
    }
    throwIfAborted(signal)
    const relevantIds = new Set(decision.relevantTaskIds)
    const activeTasks = identityQuery ? [] : state.plan.filter(task => !['completed', 'failed', 'cancelled'].includes(task.status)).slice(-6)
    const completedTasks = identityQuery ? [] : state.plan.filter(task => task.status === 'completed' && relevantIds.has(task.id)).slice(-4)
    const currentTask = (currentTaskId ? state.plan.find(task => task.id === currentTaskId) : null) || state.plan.at(-1) || null
    const recentConversation = identityQuery ? [] : state.history.filter(item => item.taskId !== currentTask?.id && ['user', 'assistant'].includes(item.role) && String(item.content || '').trim()).slice(-6).map(item => ({ role: item.role, content: compact(item.content, 500) }))
    const activeProfile = identityQuery ? null : activeRootId ? state.projectProfiles?.[activeRootId] || null : null
    const projectNotes = identityQuery ? [] : (state.notes || []).slice(0, 12)
    const context = { goal: identityQuery ? null : state.goal, currentTask, activeTasks, relevantCompletedTasks: completedTasks, recentConversation, activeProfile, projectNotes, memories, enabledSkills, identityQuery }
    await logger.log('context', 'compiled', {
      decision,
      included: { activeTasks: activeTasks.map(task => task.id), completedTasks: completedTasks.map(task => task.id), conversationItems: recentConversation.length, notes: projectNotes.map(note => note.id), memories: memories.map(memory => ({ kind: memory.kind, score: memory.score })), skills: enabledSkills.map(skill => ({ id: skill.id, name: skill.name })) }
    }, { runId })
    return context
  }

  return { classify, build }
}

module.exports = { createContextCompiler, fastDecision, inferTaskType, isIdentityQuery, localFallbackDecision, compilerJson }
