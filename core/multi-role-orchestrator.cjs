const { modelLimits } = require('./model-limits.cjs')
function compact(value, max = 1000) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }
function truncate(value, max = 1000) { return String(value || '').replace(/\r\n?/g, '\n').slice(0, max) }
function compactList(values, count, max) { return (Array.isArray(values) ? values : []).slice(0, count).map(value => compact(value, max)).filter(Boolean) }
function sanitizePlan(plan) {
  return {
    summary: compact(plan?.summary, 800),
    steps: (Array.isArray(plan?.steps) ? plan.steps : []).slice(0, 12).map((step, index) => ({ id: compact(step?.id || `step-${index + 1}`, 80), title: compact(step?.title, 240), status: compact(step?.status || 'pending', 40), dependsOn: compactList(step?.dependsOn, 8, 80), acceptanceCriteria: compactList(step?.acceptanceCriteria, 8, 300), reason: compact(step?.reason, 500), evidence: (Array.isArray(step?.evidence) ? step.evidence : []).slice(-8).map(item => ({ kind: compact(item?.kind, 40), tool: compact(item?.tool, 100), ok: item?.ok !== false, summary: compact(item?.summary, 400) })) })).filter(step => step.title),
    risks: compactList(plan?.risks, 8, 300),
    questions: compactList(plan?.questions, 5, 300)
  }
}
function compactPlanStep(step, { titleMax = 240, criteriaCount = 4, evidenceCount = 4, evidenceMax = 240 } = {}) {
  return {
    id: compact(step?.id, 80),
    title: compact(step?.title, titleMax),
    status: compact(step?.status || 'pending', 40),
    reason: compact(step?.reason, Math.min(500, titleMax * 2)),
    acceptanceCriteria: (step?.acceptanceCriteria || []).slice(0, criteriaCount).map(value => compact(value, Math.min(300, titleMax))).filter(Boolean),
    evidence: (step?.evidence || []).slice(-evidenceCount).map(item => ({ kind: compact(item?.kind, 40), tool: compact(item?.tool, 100), ok: item?.ok !== false, summary: compact(item?.summary, evidenceMax) }))
  }
}
function usageTotal(...items) {
  const total = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  for (const item of items) for (const key of Object.keys(total)) total[key] += Number(item?.[key]) || 0
  return total
}

const MODEL_CONTEXT_TOKENS = Math.max(16_000, Number(process.env.DASHOU_MAX_CONTEXT_TOKENS) || 256_000)
const REVIEW_INPUT_TOKEN_BUDGET = Math.max(4_000, Math.min(Number(process.env.DASHOU_REVIEW_CONTEXT_TOKENS) || 48_000, Math.max(4_000, MODEL_CONTEXT_TOKENS - 8_000)))

function estimateTokens(value) {
  const serialized = JSON.stringify(value || {})
  let ascii = 0
  let nonAscii = 0
  for (const character of serialized) character.codePointAt(0) <= 0x7f ? ascii++ : nonAscii++
  return Math.ceil(ascii / 4 + nonAscii * 1.5)
}

function boundedValue(value, maxChars = 12_000) {
  const serialized = JSON.stringify(value ?? null)
  if (serialized.length <= maxChars) return value
  return { truncated: true, originalChars: serialized.length, preview: serialized.slice(0, Math.max(0, maxChars - 100)) }
}

function reviewToolPriority(item) {
  if (item?.result?.ok === false) return 0
  if (['propose_command', 'write_file', 'create_document', 'finalize_document', 'export_document_word'].includes(item?.name)) return 1
  if (['git_status', 'git_diff', 'get_command_results'].includes(item?.name)) return 2
  return 3
}

function compileReviewInput(input, tokenBudget = REVIEW_INPUT_TOKEN_BUDGET) {
  const evidence = input.evidence || {}
  const git = evidence.git || {}
  const compactGitState = state => state ? {
    initialized: Boolean(state.initialized),
    branch: compact(state.branch, 300) || null,
    changes: (Array.isArray(state.changes) ? state.changes : []).slice(0, 200).map(item => ({ path: compact(item?.path, 500), index: compact(item?.index, 4), worktree: compact(item?.worktree, 4), untracked: Boolean(item?.untracked) })),
    unstagedDiff: truncate(state.unstagedDiff || state.diff, 24_000),
    stagedDiff: truncate(state.stagedDiff, 24_000),
    truncated: Boolean(state.truncated),
    omittedSensitivePaths: Number(state.omittedSensitivePaths) || 0,
    omittedDiffPaths: Number(state.omittedDiffPaths) || 0,
    error: compact(state.error, 500)
  } : null
  const output = {
    message: truncate(input.message, 12_000),
    goal: input.goal ? { summary: compact(input.goal.summary, 800), constraints: compactList(input.goal.constraints, 12, 400), acceptanceCriteria: compactList(input.goal.acceptanceCriteria, 12, 400) } : null,
    task: input.task ? { id: compact(input.task.id, 100), title: compact(input.task.title, 800), type: compact(input.task.type, 80), status: compact(input.task.status, 80), request: truncate(input.task.request, 12_000) } : null,
    interaction: input.interaction ? { question: compact(input.interaction.question, 2_000), answer: truncate(input.interaction.answer, 4_000), kind: compact(input.interaction.kind, 80) } : null,
    plan: sanitizePlan(input.plan),
    priorReviews: (input.priorReviews || []).slice(-2).map(review => ({ decision: compact(review?.decision, 40), summary: compact(review?.summary, 800), findings: (Array.isArray(review?.findings) ? review.findings : []).slice(0, 8).map(item => ({ severity: compact(item?.severity, 20), title: compact(item?.title, 200), detail: compact(item?.detail, 800) })), nextInstructions: compact(review?.nextInstructions, 1_600) })),
    executor: { answer: truncate(input.executor?.answer, 24_000), stopReason: compact(input.executor?.stopReason, 80), toolCallCount: Number(input.executor?.toolCallCount) || 0 },
    evidence: { git: { before: compactGitState(git.before), after: compactGitState(git.after) }, commandSummary: { successful: Number(evidence.commandSummary?.successful) || 0, failed: Number(evidence.commandSummary?.failed) || 0, testSuccessful: Number(evidence.commandSummary?.testSuccessful) || 0, testFailed: Number(evidence.commandSummary?.testFailed) || 0, lastExitCodes: (Array.isArray(evidence.commandSummary?.lastExitCodes) ? evidence.commandSummary.lastExitCodes : []).slice(-12) }, limitations: compactList(evidence.limitations, 12, 500), writtenFiles: [], toolResults: [] },
    revision: input.revision
  }
  let baseCompacted = false
  if (estimateTokens(output) > tokenBudget) {
    baseCompacted = true
    output.message = truncate(output.message, 4_000)
    if (output.task) output.task.request = truncate(output.task.request, 4_000)
    output.executor.answer = truncate(output.executor.answer, 8_000)
    for (const state of [output.evidence.git.before, output.evidence.git.after]) {
      if (!state) continue
      state.changes = state.changes.slice(0, 80)
      state.unstagedDiff = truncate(state.unstagedDiff, 8_000)
      state.stagedDiff = truncate(state.stagedDiff, 8_000)
    }
  }
  if (estimateTokens(output) > tokenBudget) {
    const perTextChars = Math.max(200, Math.floor(tokenBudget / 20))
    output.message = truncate(output.message, perTextChars)
    if (output.task) output.task.request = truncate(output.task.request, perTextChars)
    output.executor.answer = truncate(output.executor.answer, perTextChars * 2)
    output.plan = { summary: compact(output.plan?.summary, 800), steps: (output.plan?.steps || []).slice(0, 12).map(step => compactPlanStep(step)) }
    for (const state of [output.evidence.git.before, output.evidence.git.after]) {
      if (!state) continue
      state.changes = state.changes.slice(0, 20)
      state.unstagedDiff = truncate(state.unstagedDiff, perTextChars)
      state.stagedDiff = truncate(state.stagedDiff, perTextChars)
    }
  }
  const contentBudget = Math.max(1_000, tokenBudget - 300)
  if (estimateTokens(output) > contentBudget) {
    const perTextChars = Math.max(80, Math.floor(contentBudget / 40))
    output.message = truncate(output.message, perTextChars)
    if (output.goal) { output.goal.summary = compact(output.goal.summary, perTextChars); output.goal.constraints = output.goal.constraints.slice(0, 2).map(value => compact(value, 80)); output.goal.acceptanceCriteria = output.goal.acceptanceCriteria.slice(0, 2).map(value => compact(value, 80)) }
    if (output.task) { output.task.title = compact(output.task.title, perTextChars); output.task.request = truncate(output.task.request, perTextChars) }
    if (output.interaction) { output.interaction.question = compact(output.interaction.question, perTextChars); output.interaction.answer = truncate(output.interaction.answer, perTextChars) }
    output.plan = { summary: compact(output.plan.summary, perTextChars), steps: output.plan.steps.slice(0, 12).map(step => compactPlanStep(step, { titleMax: perTextChars, criteriaCount: 1, evidenceCount: 2, evidenceMax: 120 })), risks: [], questions: [] }
    output.priorReviews = output.priorReviews.map(review => ({ decision: review.decision, summary: compact(review.summary, perTextChars) }))
    output.executor.answer = truncate(output.executor.answer, perTextChars * 2)
    output.evidence.limitations = output.evidence.limitations.slice(0, 3).map(value => compact(value, 120))
    for (const state of [output.evidence.git.before, output.evidence.git.after]) {
      if (!state) continue
      state.changes = state.changes.slice(0, 5)
      state.unstagedDiff = truncate(state.unstagedDiff, perTextChars)
      state.stagedDiff = truncate(state.stagedDiff, perTextChars)
    }
  }
  const writtenFiles = Array.isArray(evidence.writtenFiles) ? evidence.writtenFiles : []
  let omittedWrittenFiles = 0
  for (const file of writtenFiles) {
    const candidate = { path: compact(file?.path, 500), content: truncate(file?.content, 16_000), truncated: Boolean(file?.truncated), error: compact(file?.error, 500) }
    output.evidence.writtenFiles.push({ ...candidate, content: truncate(candidate.content, 8_000) })
    if (estimateTokens(output) > tokenBudget) { output.evidence.writtenFiles.pop(); omittedWrittenFiles++ }
  }
  const toolResults = (Array.isArray(evidence.toolResults) ? evidence.toolResults : [])
    .map((item, index) => ({ item, index, priority: reviewToolPriority(item) }))
    .sort((a, b) => a.priority - b.priority || b.index - a.index)
  let omittedToolResults = 0
  for (const { item } of toolResults) {
    output.evidence.toolResults.push({ name: item.name, result: boundedValue(item.result, 6_000) })
    if (estimateTokens(output) > tokenBudget) { output.evidence.toolResults.pop(); omittedToolResults++ }
  }
  output.evidence.compaction = { tokenBudget, estimatedTokens: estimateTokens(output), baseCompacted, omittedWrittenFiles, omittedToolResults }
  if (estimateTokens(output) > tokenBudget) {
    output.message = truncate(output.message, 120)
    if (output.goal) output.goal = { summary: compact(output.goal.summary, 120), constraints: [], acceptanceCriteria: compactList(output.goal.acceptanceCriteria, 1, 120) }
    if (output.task) output.task = { id: output.task.id, title: compact(output.task.title, 120), request: truncate(output.task.request, 120) }
    output.interaction = output.interaction ? { question: compact(output.interaction.question, 120), answer: truncate(output.interaction.answer, 120), kind: output.interaction.kind } : null
    output.plan = { summary: compact(output.plan.summary, 80), steps: output.plan.steps.slice(0, 12).map(step => compactPlanStep(step, { titleMax: 40, criteriaCount: 1, evidenceCount: 1, evidenceMax: 40 })) }
    output.priorReviews = []
    output.executor = { answer: truncate(output.executor.answer, 240), stopReason: output.executor.stopReason, toolCallCount: output.executor.toolCallCount }
    output.evidence = { git: { before: null, after: null }, commandSummary: output.evidence.commandSummary, limitations: output.evidence.limitations.slice(0, 2), writtenFiles: [], toolResults: [], compaction: output.evidence.compaction }
    output.evidence.compaction.baseCompacted = true
  }
  output.evidence.compaction.estimatedTokens = estimateTokens(output)
  return output
}

function normalizePlan(raw, context, message) {
  const sourceSteps = Array.isArray(raw?.steps) ? raw.steps : []
  const fallbackCriteria = context.currentTask?.acceptanceCriteria || context.goal?.acceptanceCriteria || []
  const steps = sourceSteps.slice(0, 12).map((step, index) => ({
    id: compact(step?.id || `step-${index + 1}`, 80),
    title: compact(step?.title || step?.description, 240),
    status: 'pending',
    dependsOn: Array.isArray(step?.dependsOn) ? step.dependsOn.map(value => compact(value, 80)).filter(Boolean).slice(0, 8) : [],
    acceptanceCriteria: Array.isArray(step?.acceptanceCriteria) ? step.acceptanceCriteria.map(value => compact(value, 300)).filter(Boolean).slice(0, 8) : []
  })).filter(step => step.title)
  if (!steps.length) steps.push({ id: 'step-1', title: compact(context.currentTask?.title || message, 240), status: 'pending', dependsOn: [], acceptanceCriteria: fallbackCriteria.map(value => compact(value, 300)).slice(0, 8) })
  return {
    summary: compact(raw?.summary || context.currentTask?.title || message, 500),
    steps,
    risks: Array.isArray(raw?.risks) ? raw.risks.map(value => compact(value, 300)).filter(Boolean).slice(0, 8) : [],
    questions: Array.isArray(raw?.questions) ? raw.questions.map(value => compact(value, 300)).filter(Boolean).slice(0, 5) : [],
    createdAt: new Date().toISOString()
  }
}

function normalizeReview(raw) {
  const requestedDecision = ['pass', 'revise', 'inconclusive'].includes(raw?.decision) ? raw.decision : 'inconclusive'
  const schemaProblems = []
  const findings = (Array.isArray(raw?.findings) ? raw.findings : []).slice(0, 12).map(item => {
    if (typeof item === 'string') { schemaProblems.push('findings 包含字符串，已保留为结构化问题。'); return { severity: 'medium', title: compact(item, 200), detail: compact(item, 800) } }
    if (!item || typeof item !== 'object') { schemaProblems.push('findings 包含无效项。'); return null }
    return { severity: ['critical', 'high', 'medium', 'low'].includes(item.severity) ? item.severity : 'medium', title: compact(item.title, 200), detail: compact(item.detail, 800) }
  }).filter(item => item && (item.title || item.detail))
  const requirementsCovered = typeof raw?.requirementsCovered === 'boolean' ? raw.requirementsCovered : false
  if (typeof raw?.requirementsCovered !== 'boolean') schemaProblems.push('requirementsCovered 必须是布尔值。')
  const testsPassed = typeof raw?.testsPassed === 'boolean' ? raw.testsPassed : null
  const incompleteSteps = (Array.isArray(raw?.stepCoverage) ? raw.stepCoverage : []).filter(item => item?.status !== 'covered')
  const contradictoryPass = requestedDecision === 'pass' && (!requirementsCovered || testsPassed === false || findings.some(item => ['critical', 'high'].includes(item.severity)) || incompleteSteps.length || schemaProblems.length)
  const decision = contradictoryPass ? (requirementsCovered === false || findings.length ? 'revise' : 'inconclusive') : requestedDecision
  return {
    decision,
    summary: compact(contradictoryPass ? `Reviewer 的 pass 决定与审核字段或输出 Schema 冲突，已由内核改为 ${decision}。${raw?.summary || ''}` : raw?.summary || (decision === 'pass' ? '审核通过。' : '审核未通过。'), 800),
    findings,
    requirementsCovered,
    testsPassed,
    stepCoverage: (Array.isArray(raw?.stepCoverage) ? raw.stepCoverage : []).slice(0, 12).map(item => ({ stepId: compact(item?.stepId, 80), status: ['covered', 'missing', 'inconclusive'].includes(item?.status) ? item.status : 'inconclusive', evidence: compact(item?.evidence, 500) })),
    schemaProblems: [...new Set(schemaProblems)],
    nextInstructions: compact(raw?.nextInstructions, 1600),
    reviewedAt: new Date().toISOString()
  }
}

function planText(plan) { return `Planner：${plan.summary}\n${plan.steps.map((step, index) => `${index + 1}. [${step.status || 'pending'}] ${step.title}`).join('\n')}` }
function reviewText(review, revision) {
  const prefix = review.decision === 'pass' ? 'Reviewer：审核通过' : review.decision === 'revise' ? `Reviewer：需要返工（第 ${revision + 1} 次审核）` : 'Reviewer：证据不足'
  const findings = review.findings.slice(0, 4).map(item => `- [${item.severity}] ${item.title || item.detail}`).join('\n')
  return `${prefix}。${review.summary}${findings ? `\n${findings}` : ''}`
}

function selectOrchestrationMode(message, context = {}) {
  const text = String(message || '').trim()
  const type = context.currentTask?.type || 'work'
  if (context.interaction) return 'planned'
  if (['review', 'debug', 'planning'].includes(type)) return 'planned'
  if (type === 'document' && !/^(导出|打开|查看|下载|转换).{0,20}(word|docx|文档)?[。！!？?]?$/i.test(text)) return 'planned'
  if (/review|审查|重构|修复|实现|开发|构建|部署|适配|迁移|报告|分析|测试整个|代码库|检查.*代码|代码.*检查|所有这些|全部这些/i.test(text)) return 'planned'
  const broadChange = /新增|增加|添加|加一个|接入|整合|改造|完善|支持|升级|替换|重写|优化/i.test(text)
  const highImpactArea = /登录|认证|授权|权限|多租户|数据库|数据迁移|架构|工作流|安全|沙箱|部署|跨平台|兼容|插件|MCP|Skill|Agent|内核|上下文|记忆|工具系统|文档生成/i.test(text)
  if (broadChange && highImpactArea) return 'planned'
  if ((context.goal?.acceptanceCriteria || []).length > 2 || text.length > 180) return 'planned'
  return 'direct'
}

function createMultiRoleOrchestrator({ roleRunner, logger, planLedger = null, maxRevisions = 1, getSettings = () => ({}) }) {
  async function createPlan({ message, compiledContext, runId, taskId, activeRootId, signal, onEvent, existingPlan = null }) {
    if (existingPlan?.steps?.length) {
      onEvent?.({ type: 'role_status', runId, role: 'planner', status: 'reused', data: existingPlan })
      return { plan: existingPlan, usage: null }
    }
    onEvent?.({ type: 'role_status', runId, role: 'planner', status: 'started' })
    let response
    try {
      response = await roleRunner.run({
        role: 'planner', runId, rootId: activeRootId, taskId, signal,
        system: [
          'You are Planner in the Coding Agent finite-state machine. 你不调用工具，也不直接完成任务。',
          '只为当前用户任务生成简洁、可执行、可验证的计划；不得扩大范围或重复已完成工作。优先使用 availableTools 中已有的高层工具，不要把一个高层工具内部已经封装的实现细节拆成虚假步骤。',
          '每个步骤必须有明确产物或证据，并遵守 dependsOn。通常使用 2-6 步。只有会实质改变结果且无法从项目查明的不确定性才放入 questions。',
          '只返回一个 JSON 对象：{"summary":"...","steps":[{"id":"...","title":"...","dependsOn":[],"acceptanceCriteria":["..."]}],"risks":[],"questions":[]}。'
        ].join('\n'),
        input: { message, goal: compiledContext.goal, currentTask: compiledContext.currentTask, projectProfile: compiledContext.activeProfile, constraints: compiledContext.goal?.constraints || [], acceptanceCriteria: compiledContext.goal?.acceptanceCriteria || [], recentConversation: compiledContext.recentConversation, availableTools: compiledContext.availableTools || [], enabledSkills: (compiledContext.enabledSkills || []).map(item => ({ id: item.id, name: item.name, description: item.description })) }
      })
    } catch (error) {
      if (!['ROLE_INVALID_JSON', 'REQUEST_TIMEOUT'].includes(error.code)) throw error
      const fallback = normalizePlan(null, compiledContext, message)
      fallback.risks.push(error.code === 'REQUEST_TIMEOUT' ? 'Planner 请求超时，使用内核简化计划继续；仍须遵守工具审核和验收要求。' : 'Planner 输出格式异常，使用内核简化计划继续。')
      onEvent?.({ type: 'role_status', runId, role: 'planner', status: 'degraded', reason: error.code, data: fallback })
      await logger?.log('orchestrator', 'stage.degraded', { stage: 'plan', reason: error.message, steps: fallback.steps.length }, { runId, level: 'warning' })
      return { plan: fallback, usage: null }
    }
    const plan = normalizePlan(response.data, compiledContext, message)
    onEvent?.({ type: 'role_status', runId, role: 'planner', status: 'completed', data: plan })
    await logger?.log('orchestrator', 'stage.completed', { stage: 'plan', steps: plan.steps.length }, { runId })
    return { plan, usage: response.usage }
  }

  async function review({ message, compiledContext, plan, priorReviews, executorResponse, evidence, revision, runId, taskId, activeRootId, signal, onEvent }) {
    onEvent?.({ type: 'role_status', runId, role: 'reviewer', status: 'started', revision })
    const reviewInput = compileReviewInput({
      message,
      goal: compiledContext.goal,
      task: compiledContext.currentTask,
      interaction: compiledContext.interaction,
      plan,
      priorReviews,
      executor: { answer: executorResponse.answer, stopReason: executorResponse.stopReason, toolCallCount: executorResponse.trace.length },
      evidence,
      revision
    }, Math.min(REVIEW_INPUT_TOKEN_BUDGET, Math.max(1000, modelLimits(getSettings()).maxContextTokens - 8000)))
    await logger?.log('context', 'review_compiled', reviewInput.evidence.compaction, { runId })
    const response = await roleRunner.run({
      role: 'reviewer', runId, rootId: activeRootId, taskId, signal,
      system: [
        'You are Reviewer in a coding-agent finite-state machine. You have no tools and cannot modify files.',
        'Review only against the user request, plan, acceptance criteria, actual tool results, written-file snapshots, and Git evidence provided.',
        'Do not request unrelated cleanup or speculative improvements. A command counts as verified only when its recorded exitCode is 0.',
        '逐项检查 plan.steps：只有存在实际工具、文件、Git或测试证据时才能标记 covered。计划步骤仍为 pending、in_progress 或 blocked 时不得 pass。',
        '只返回一个 JSON 对象：{"decision":"pass|revise|inconclusive","summary":"...","findings":[{"severity":"critical|high|medium|low","title":"...","detail":"..."}],"requirementsCovered":true,"testsPassed":true或false或null,"stepCoverage":[{"stepId":"...","status":"covered|missing|inconclusive","evidence":"..."}],"nextInstructions":"..."}。字段类型必须严格一致。',
        'Use revise only for concrete actionable defects. Use inconclusive when evidence required by acceptance criteria is unavailable.'
      ].join('\n'),
      input: reviewInput
    })
    const result = normalizeReview(response.data)
    if (compiledContext.planEnforced) {
      const incomplete = reviewInput.plan.steps.filter(step => !['completed', 'skipped'].includes(step.status))
      const coveredIds = new Set(result.stepCoverage.filter(item => item.status === 'covered').map(item => item.stepId))
      const lacksLedgerEvidence = step => step.status === 'skipped'
        ? !step.reason
        : !step.evidence?.some(item => item.kind === 'summary' || (item.kind === 'tool' && item.ok))
      const missingCoverage = reviewInput.plan.steps.filter(step => !coveredIds.has(step.id) || lacksLedgerEvidence(step))
      const testRequired = /(?:单元|集成|端到端|回归|自动化|冒烟|性能|安全)?测试|\btest(?:s|ing)?\b|pytest|npm\s+test|vitest|jest/i.test(JSON.stringify(reviewInput.plan.steps.map(step => step.acceptanceCriteria)))
      const successfulCommand = reviewInput.evidence.commandSummary.testSuccessful > 0
      if (result.testsPassed === true && !successfulCommand) {
        result.testsPassed = null
        result.schemaProblems.push('Reviewer 声称测试通过，但审核证据中没有退出码为 0 的测试命令。')
      }
      if (incomplete.length || missingCoverage.length || (testRequired && result.testsPassed !== true)) {
        result.decision = incomplete.length || missingCoverage.length ? 'revise' : 'inconclusive'
        result.requirementsCovered = false
        result.summary = compact(`内核审核门拒绝 pass。${incomplete.length ? `未完成步骤：${incomplete.map(item => item.id).join('、')}。` : ''}${missingCoverage.length ? `缺少逐步覆盖证据：${missingCoverage.map(item => item.id).join('、')}。` : ''}${testRequired && result.testsPassed !== true ? '验收要求测试通过，但没有真实成功命令证据。' : ''}${result.summary}`, 800)
      }
    }
    onEvent?.({ type: 'role_status', runId, role: 'reviewer', status: 'completed', revision, data: result })
    await logger?.log('orchestrator', 'stage.completed', { stage: 'review', revision, decision: result.decision, findings: result.findings.length }, { runId })
    return { review: result, usage: response.usage }
  }

  async function run({ message, compiledContext, runId, taskId, activeRootId, signal, onEvent, existingPlan = null, existingOrchestration = null, orchestrationMode = 'planned', onPlanUpdate = null, execute, collectEvidence }) {
    if (orchestrationMode === 'direct') {
      onEvent?.({ type: 'role_status', runId, role: 'orchestrator', status: 'direct' })
      await logger?.log('orchestrator', 'mode.selected', { mode: 'direct' }, { runId })
      const executorResponse = await execute({ compiledContext: { ...compiledContext, orchestrationMode: 'direct', planEnforced: false }, revision: 0 })
      const directPlan = { summary: compact(compiledContext.currentTask?.title || message, 500), steps: [{ id: 'direct', title: compact(compiledContext.currentTask?.title || message, 240), status: executorResponse.stopReason === 'completed' ? 'completed' : executorResponse.stopReason === 'waiting_user' ? 'in_progress' : 'blocked', dependsOn: [], acceptanceCriteria: compiledContext.currentTask?.acceptanceCriteria || [], evidence: executorResponse.trace.slice(-12).map(item => ({ tool: item.name, ok: item.result?.ok !== false })) }], risks: [], questions: [], createdAt: new Date().toISOString() }
      return { ...executorResponse, orchestration: { mode: 'direct', phase: executorResponse.stopReason === 'completed' ? 'complete' : executorResponse.stopReason === 'waiting_user' ? 'waiting_user' : 'blocked', plan: directPlan, reviews: [], revisionCount: 0, currentRevision: 0, reviewFeedback: null, stopReason: executorResponse.stopReason, updatedAt: new Date().toISOString() } }
    }
    let ledgerStarted = false
    let completedTraceBeforeFailure = []
    let completedTimelineBeforeFailure = []
    try {
      await logger?.log('orchestrator', 'mode.selected', { mode: 'planned' }, { runId })
      const planResult = await createPlan({ message, compiledContext, runId, taskId, activeRootId, signal, onEvent, existingPlan })
      const resuming = existingOrchestration?.phase === 'waiting_user'
      const reviews = resuming && Array.isArray(existingOrchestration.reviews) ? [...existingOrchestration.reviews] : []
      const startRevision = resuming ? Math.max(0, Math.min(Number(existingOrchestration.currentRevision) || 0, maxRevisions)) : 0
      let reviewFeedback = resuming ? (existingOrchestration.reviewFeedback || (startRevision > 0 ? reviews.at(-1) : null)) : null
      let currentRevision = startRevision
      const persistPlan = updatedPlan => onPlanUpdate?.(updatedPlan, { reviews: [...reviews], currentRevision, reviewFeedback })
      let plan = planLedger ? await planLedger.start(runId, planResult.plan, persistPlan) : planResult.plan
      ledgerStarted = Boolean(planLedger)
    const timeline = [{ role: 'system', status: 'role', orchestrationRole: 'planner', content: planText(plan), data: plan }]
    let totalUsage = usageTotal(planResult.usage)
    let combinedTrace = []
    let answer = ''
    let rounds = 0
    let toolRounds = 0
    let stopReason = 'completed'

    for (let revision = startRevision; revision <= maxRevisions; revision++) {
      currentRevision = revision
      onEvent?.({ type: 'role_status', runId, role: 'executor', status: 'started', revision })
      await logger?.log('orchestrator', 'stage.started', { stage: 'execute', revision }, { runId })
      const executorContext = { ...compiledContext, executionPlan: plan, planEnforced: Boolean(planLedger), reviewFeedback, revision }
      const executorResponse = await execute({ compiledContext: executorContext, revision })
      onEvent?.({ type: 'role_status', runId, role: 'executor', status: 'completed', revision, data: { stopReason: executorResponse.stopReason, toolCalls: executorResponse.trace.length } })
      await logger?.log('orchestrator', 'stage.completed', { stage: 'execute', revision, stopReason: executorResponse.stopReason, toolCalls: executorResponse.trace.length }, { runId })
      answer = executorResponse.answer
      combinedTrace = combinedTrace.concat(executorResponse.trace)
      timeline.push(...executorResponse.timeline)
      completedTraceBeforeFailure = combinedTrace
      completedTimelineBeforeFailure = timeline
      totalUsage = usageTotal(totalUsage, executorResponse.usage)
      rounds += executorResponse.rounds || 0
      toolRounds += executorResponse.toolRounds || 0
      stopReason = executorResponse.stopReason
      if (planLedger) plan = planLedger.get(runId) || plan
      if (stopReason !== 'completed') break

      const evidence = await collectEvidence({ activeRootId, trace: combinedTrace, signal })
      let reviewResult
      try {
        reviewResult = await review({ message, compiledContext: executorContext, plan, priorReviews: reviews, executorResponse, evidence, revision, runId, taskId, activeRootId, signal, onEvent })
      } catch (error) {
        if (error.code === 'ABORTED') throw error
        const failedReview = normalizeReview({ decision: 'inconclusive', summary: `Reviewer 运行失败，Executor 的执行结果已保留：${error.message}`, requirementsCovered: false, testsPassed: null, findings: [{ severity: 'high', title: 'Reviewer unavailable', detail: error.message }] })
        reviews.push(failedReview)
        timeline.push({ role: 'system', status: 'role', orchestrationRole: 'reviewer', content: reviewText(failedReview, revision), data: failedReview })
        onEvent?.({ type: 'role_status', runId, role: 'reviewer', status: 'failed', revision, data: failedReview })
        await logger?.log('orchestrator', 'stage.failed', { stage: 'review', revision, error: error.message }, { runId, level: 'warning' })
        stopReason = 'review_inconclusive'
        break
      }
      reviews.push(reviewResult.review)
      totalUsage = usageTotal(totalUsage, reviewResult.usage)
      timeline.push({ role: 'system', status: 'role', orchestrationRole: 'reviewer', content: reviewText(reviewResult.review, revision), data: reviewResult.review })
      completedTimelineBeforeFailure = timeline
      if (reviewResult.review.decision === 'pass') break
      if (reviewResult.review.decision !== 'revise') { stopReason = 'review_inconclusive'; break }
      if (revision >= maxRevisions) { stopReason = 'review_revision_limit'; break }
      reviewFeedback = reviewResult.review
      if (planLedger) {
        const dependencyIds = plan.steps.map(step => step.id)
        currentRevision = revision + 1
        plan = await planLedger.start(runId, { ...plan, steps: [...plan.steps, { id: `review-revision-${revision + 1}`, title: `修复 Reviewer 第 ${revision + 1} 次审核发现的问题`, status: 'pending', dependsOn: dependencyIds, acceptanceCriteria: [reviewFeedback.nextInstructions || reviewFeedback.summary] }] }, persistPlan)
      }
      onEvent?.({ type: 'role_status', runId, role: 'orchestrator', status: 'revising', revision: revision + 1, data: reviewFeedback })
      await logger?.log('orchestrator', 'transition', { from: 'review', to: 'execute', revision: revision + 1, reason: reviewFeedback.summary }, { runId })
    }

      const persistedPlanEntry = timeline.find(item => item.role === 'system' && item.orchestrationRole === 'planner')
      if (persistedPlanEntry) { persistedPlanEntry.content = planText(plan); persistedPlanEntry.data = plan }
      return { answer, trace: combinedTrace, timeline, usage: totalUsage, rounds, toolRounds, stopReason, orchestration: { mode: 'planned', phase: stopReason === 'completed' ? 'complete' : stopReason === 'waiting_user' ? 'waiting_user' : 'blocked', plan, reviews, revisionCount: currentRevision, currentRevision, reviewFeedback: stopReason === 'waiting_user' ? reviewFeedback : null, stopReason, updatedAt: new Date().toISOString() } }
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error || '编排运行失败。'))
      failure.agentTrace = [...completedTraceBeforeFailure, ...(Array.isArray(failure.agentTrace) ? failure.agentTrace : [])]
      failure.agentTimeline = [...completedTimelineBeforeFailure, ...(Array.isArray(failure.agentTimeline) ? failure.agentTimeline : [])]
      throw failure
    } finally {
      if (ledgerStarted) planLedger.clear(runId)
    }
  }

  return { run }
}

module.exports = { compileReviewInput, createMultiRoleOrchestrator, normalizePlan, normalizeReview, selectOrchestrationMode, usageTotal }
