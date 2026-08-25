const TERMINAL = new Set(['completed', 'skipped'])
const TRANSITIONS = {
  pending: new Set(['in_progress', 'blocked', 'skipped']),
  in_progress: new Set(['completed', 'blocked', 'skipped']),
  blocked: new Set(['in_progress', 'skipped']),
  completed: new Set(),
  skipped: new Set()
}

function compact(value, max = 500) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }
function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)) }

function normalizeSteps(steps = []) {
  const seen = new Set()
  const normalized = []
  for (const [index, raw] of (Array.isArray(steps) ? steps : []).entries()) {
    let id = compact(raw?.id || `step-${index + 1}`, 80) || `step-${index + 1}`
    if (seen.has(id)) id = `${id}-${index + 1}`
    seen.add(id)
    normalized.push({
      id,
      title: compact(raw?.title || raw?.description || `步骤 ${index + 1}`, 240),
      status: ['completed', 'skipped'].includes(raw?.status) ? raw.status : 'pending',
      dependsOn: (Array.isArray(raw?.dependsOn) ? raw.dependsOn : []).map(value => compact(value, 80)).filter(Boolean).slice(0, 8),
      acceptanceCriteria: (Array.isArray(raw?.acceptanceCriteria) ? raw.acceptanceCriteria : []).map(value => compact(value, 300)).filter(Boolean).slice(0, 8),
      evidence: Array.isArray(raw?.evidence) ? raw.evidence.slice(-20) : [],
      ...(raw?.startedAt ? { startedAt: raw.startedAt } : {}),
      ...(raw?.completedAt ? { completedAt: raw.completedAt } : {}),
      ...(raw?.reason ? { reason: compact(raw.reason, 800) } : {})
    })
  }
  const ids = new Set(normalized.map(step => step.id))
  for (const step of normalized) step.dependsOn = step.dependsOn.filter(id => ids.has(id) && id !== step.id)
  const byId = new Map(normalized.map(step => [step.id, step]))
  const visited = new Set()
  const visiting = new Set()
  function removeCycleEdges(step) {
    if (visited.has(step.id)) return
    visiting.add(step.id)
    step.dependsOn = step.dependsOn.filter(dependencyId => {
      if (visiting.has(dependencyId)) return false
      const dependency = byId.get(dependencyId)
      if (dependency) removeCycleEdges(dependency)
      return true
    })
    visiting.delete(step.id)
    visited.add(step.id)
  }
  for (const step of normalized) removeCycleEdges(step)
  return normalized
}

function createPlanLedger() {
  const runs = new Map()

  function refresh(entry) {
    if (entry.steps.some(step => step.status === 'in_progress')) return
    const ready = entry.steps.find(step => step.status === 'pending' && step.dependsOn.every(id => TERMINAL.has(entry.steps.find(candidate => candidate.id === id)?.status)))
    if (ready) { ready.status = 'in_progress'; ready.startedAt = new Date().toISOString() }
  }

  function snapshotEntry(entry) {
    if (!entry) return null
    const steps = clone(entry.steps)
    const activeStep = steps.find(step => step.status === 'in_progress') || null
    return {
      summary: entry.summary,
      steps,
      risks: clone(entry.risks),
      questions: clone(entry.questions),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      activeStep,
      complete: steps.length > 0 && steps.every(step => TERMINAL.has(step.status)),
      blocked: steps.some(step => step.status === 'blocked') && !activeStep
    }
  }

  async function notify(entry) {
    entry.updatedAt = new Date().toISOString()
    if (entry.onChange) await entry.onChange(snapshotEntry(entry))
  }

  async function start(runId, plan, onChange = null) {
    const entry = {
      summary: compact(plan?.summary, 800),
      steps: normalizeSteps(plan?.steps),
      risks: (plan?.risks || []).slice(0, 8),
      questions: (plan?.questions || []).slice(0, 5),
      createdAt: plan?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      onChange
    }
    refresh(entry)
    runs.set(runId, entry)
    await notify(entry)
    return snapshotEntry(entry)
  }

  function get(runId) { return snapshotEntry(runs.get(runId)) }

  function recordTool(runId, tool) {
    const entry = runs.get(runId)
    const step = entry?.steps.find(item => item.status === 'in_progress')
    if (!step || !tool || tool.name === 'update_plan_step') return
    step.evidence.push({
      kind: 'tool',
      tool: compact(tool.name, 100),
      ok: Boolean(tool.result?.ok),
      summary: compact(tool.summary || tool.result?.error?.message || (tool.result?.ok ? '调用成功' : '调用失败'), 500),
      at: new Date().toISOString()
    })
    step.evidence = step.evidence.slice(-20)
    entry.updatedAt = new Date().toISOString()
  }

  async function update(runId, input = {}) {
    const entry = runs.get(runId)
    if (!entry) return { ok: false, error: { code: 'PLAN_LEDGER_NOT_FOUND', message: '当前运行没有受控执行计划。' } }
    const step = entry.steps.find(item => item.id === input.stepId)
    if (!step) return { ok: false, error: { code: 'PLAN_STEP_NOT_FOUND', message: '计划步骤不存在。' } }
    const status = String(input.status || '')
    if (!['completed', 'blocked', 'skipped'].includes(status)) return { ok: false, error: { code: 'INVALID_PLAN_STEP_STATUS', message: '步骤只能标记为 completed、blocked 或 skipped。' } }
    const activeStep = entry.steps.find(item => item.status === 'in_progress')
    if (!activeStep || activeStep.id !== step.id) return { ok: false, error: { code: 'PLAN_STEP_NOT_ACTIVE', message: '只能更新当前正在执行的计划步骤。' } }
    if (!TRANSITIONS[step.status]?.has(status)) return { ok: false, error: { code: 'INVALID_PLAN_TRANSITION', message: `步骤不能从 ${step.status} 转为 ${status}。` } }
    const evidenceSummary = compact(input.evidenceSummary, 1_000)
    if (status === 'completed' && !evidenceSummary) return { ok: false, error: { code: 'PLAN_COMPLETION_EVIDENCE_REQUIRED', message: '完成步骤必须提供具体的证据摘要。' } }
    if (status === 'skipped' && !compact(input.reason, 800)) return { ok: false, error: { code: 'PLAN_SKIP_REASON_REQUIRED', message: '跳过步骤必须提供具体原因。' } }
    if (evidenceSummary) step.evidence.push({ kind: 'summary', summary: evidenceSummary, at: new Date().toISOString() })
    step.status = status
    step.reason = compact(input.reason, 800) || undefined
    if (status === 'completed' || status === 'skipped') step.completedAt = new Date().toISOString()
    refresh(entry)
    await notify(entry)
    return { ok: true, data: get(runId) }
  }

  function clear(runId) { runs.delete(runId) }
  return { clear, get, recordTool, start, update }
}

module.exports = { createPlanLedger, normalizeSteps }
