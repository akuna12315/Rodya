const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const { writePrivateFile } = require('./secure-storage.cjs')

function compact(value, max) { return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max) }
function clone(value) { return JSON.parse(JSON.stringify(value)) }

const STATISTICS_CATEGORIES = ['合格', '不合格', '数据缺失', '超出时间窗', '记录不一致', '重复记录', '无法判断', '待复核']

function countByJudgement(matrix) {
  const counts = Object.fromEntries(STATISTICS_CATEGORIES.map(category => [category, 0]))
  for (const item of matrix || []) if (STATISTICS_CATEGORIES.includes(item?.judgement)) counts[item.judgement]++
  return counts
}

function matrixDigest(matrix) { return crypto.createHash('sha256').update(JSON.stringify(matrix || [])).digest('hex') }

function splitIdentifierList(value) {
  return String(value || '').replace(/^\s*(?:编号清单|清单|编号)\s*[:：]\s*/, '').split(/[、,，\s]+/).map(item => item.trim()).filter(Boolean)
}

// 只核验固定统计句，避免把正文中的实测值、上下限或事件号误识别成测试编号。
function verifyDocumentStatistics(document) {
  const matrix = document?.analysisMatrix
  if (!Array.isArray(matrix) || !matrix.length) return { ok: true, skipped: true, rowCount: 0, counts: {}, problems: [] }
  const text = (document.sections || []).map(section => String(section.content || '')).join('\n')
  const summaryLines = text.split(/\r?\n/).map(line => line.trim()).filter(line => /本批次共\s*\d+\s*项/.test(line))
  const counts = countByJudgement(matrix)
  if (!summaryLines.length) return { ok: false, skipped: false, rowCount: matrix.length, counts, problems: ['正文缺少“本批次共 N 项”固定统计句。'] }
  const summary = summaryLines[summaryLines.length - 1]
  const problems = []
  const total = Number(summary.match(/本批次共\s*(\d+)\s*项/)?.[1])
  if (total !== matrix.length) problems.push(`正文总数 ${total} 项，判定矩阵为 ${matrix.length} 项。`)
  for (const category of STATISTICS_CATEGORIES) {
    const escaped = category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const categoryPattern = category === '合格' ? `(?<!不)${escaped}` : escaped
    const match = summary.match(new RegExp(`${categoryPattern}\\s*(\\d+)\\s*项(?:\\s*[（(]([^）)]*)[）)])?`))
    const expectedCount = counts[category]
    if (!match) {
      if (expectedCount) problems.push(`${category}：固定统计句缺少该分类（判定矩阵为 ${expectedCount} 项）。`)
      continue
    }
    const actualCount = Number(match[1])
    if (actualCount !== expectedCount) problems.push(`${category}：正文统计 ${actualCount} 项，判定矩阵为 ${expectedCount} 项。`)
    if (!expectedCount) { problems.push(`${category}：判定矩阵没有该分类，固定统计句不应出现。`); continue }
    if (!match[2]) { problems.push(`${category}：固定统计句缺少编号清单。`); continue }
    const actualIds = splitIdentifierList(match[2])
    const expectedIds = matrix.filter(item => item.judgement === category).map(item => item.id)
    const actualSet = new Set(actualIds)
    const expectedSet = new Set(expectedIds)
    const missing = expectedIds.filter(id => !actualSet.has(id))
    const extra = actualIds.filter(id => !expectedSet.has(id))
    if (missing.length) problems.push(`${category}：编号清单缺少 ${missing.join('、')}。`)
    if (extra.length) problems.push(`${category}：编号清单包含矩阵外编号 ${extra.join('、')}。`)
  }
  return { ok: problems.length === 0, skipped: false, rowCount: matrix.length, counts, problems }
}

function sanitizeMatrixValue(value, label) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value ?? null
  if (typeof value === 'string') return value.slice(0, 2_000)
  throw Object.assign(new Error(`判定矩阵 ${label} 只能是字符串、数字、布尔值或 null。`), { code: 'INVALID_ANALYSIS_MATRIX' })
}

const DOCUMENT_TYPES = new Set(['technical_report', 'technical_proposal', 'manual', 'general'])
function writingProfileFor(input = {}) {
  const documentType = DOCUMENT_TYPES.has(input.documentType) ? input.documentType : 'technical_report'
  const profiles = {
    technical_report: { label: '技术报告', tone: '正式、客观、可核验', proseStyle: '以完整论述段落为主，先给结论再给依据；避免聊天口吻、README 式短句和列表堆砌', structure: '摘要/背景与目标/现状或方法/方案与实现/验证与结果/风险与结论，按实际任务取舍', listPolicy: '列表只用于并列要求、步骤或验收项；可连贯论述的内容必须写成段落', headingPolicy: '标题使用名词性短语，层级清晰，不使用问句、表情符号或营销式标题', evidencePolicy: '事实、数据、测试结果和引用必须可追溯；未验证内容明确标为假设或待验证' },
    technical_proposal: { label: '技术方案', tone: '正式、审慎、面向决策', proseStyle: '围绕问题、约束、选项、推荐方案和取舍展开完整论证', structure: '摘要/需求与约束/备选方案/推荐架构/实施计划/风险与验收', listPolicy: '列表用于要求、计划和风险清单，核心设计采用段落论证', headingPolicy: '标题直接表达章节职责，避免口语和 README 风格', evidencePolicy: '区分事实、判断和建议，关键选择说明依据' },
    manual: { label: '技术手册', tone: '准确、直接、可操作', proseStyle: '概念说明使用段落，操作过程使用真实编号步骤，避免泛泛总结', structure: '范围/前置条件/概念/操作/验证/故障处理/附录', listPolicy: '步骤与检查项可使用列表，其余内容优先使用说明段落', headingPolicy: '标题描述对象或任务，不使用聊天式标题', evidencePolicy: '命令、参数和结果必须来自真实接口或明确示例' },
    general: { label: '结构化文档', tone: '专业、清晰', proseStyle: '根据读者任务选择段落、列表和表格', structure: '按 Brief 和读者目标组织', listPolicy: '仅在有助于扫描时使用列表', headingPolicy: '标题简洁且层级一致', evidencePolicy: '不把未经验证的信息写成事实' }
  }
  return { documentType, ...profiles[documentType], customRequirements: compact(input.writingRequirements, 2_000) }
}

function markdownFor(document, placeholders = true) {
  const lines = [`# ${document.title}`, '']
  if (document.subtitle) lines.push(document.subtitle, '')
  for (const section of document.sections) {
    lines.push(`${'#'.repeat(Math.max(2, Math.min(section.level || 2, 4)))} ${section.title}`, '')
    if (section.content?.trim()) lines.push(section.content.trim(), '')
    else if (placeholders) lines.push('> 本节待撰写。', '')
  }
  return `${lines.join('\n').trim()}\n`
}

function publicDocument(document, includeContent = false) {
  const analysisReview = verifyDocumentStatistics(document)
  return {
    id: document.id, rootId: document.rootId, path: document.path, title: document.title, subtitle: document.subtitle,
    brief: document.brief, audience: document.audience, lengthMode: document.lengthMode, targetChars: document.targetChars, writingProfile: document.writingProfile || writingProfileFor(document),
    status: document.status, revision: Number(document.revision) || 1, createdAt: document.createdAt, updatedAt: document.updatedAt, finalizedAt: document.finalizedAt,
    contentChars: document.sections.reduce((sum, section) => sum + String(section.content || '').length, 0),
    sections: document.sections.map(section => ({ id: section.id, title: section.title, level: section.level, status: section.status, contentChars: String(section.content || '').length, ...(includeContent ? { content: section.content || '' } : {}) })),
    review: document.review || null,
    reportSpec: document.reportSpec || null,
    reportReview: document.reportReview || null,
    analysisMatrixSummary: document.analysisMatrix ? { rowCount: document.analysisMatrix.length, counts: countByJudgement(document.analysisMatrix), digest: matrixDigest(document.analysisMatrix) } : null,
    analysisReview,
    ...(includeContent && document.analysisMatrix ? { analysisMatrix: document.analysisMatrix } : {}),
    ...(includeContent && document.reportTemplateData ? { reportTemplateData: document.reportTemplateData } : {})
  }
}

function createDocumentManager({ filePath }) {
  let documents = []
  let saveQueue = Promise.resolve()
  let mutationQueue = Promise.resolve()

  async function load() {
    try { documents = JSON.parse(await fs.readFile(filePath, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') console.warn('Unable to load document state:', error.message) }
    if (!Array.isArray(documents)) documents = []
  }

  async function save(next = documents) {
    const serialized = JSON.stringify(next, null, 2)
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
      await writePrivateFile(filePath, serialized, temporary)
    })
    await saveQueue
  }

  function find(id, rootId) {
    const byId = documents.find(document => document.id === id && document.rootId === rootId)
    if (byId || !id) return byId || null
    const normalized = normalizedDocumentPath(id)
    return documents.find(document => document.rootId === rootId && normalizedDocumentPath(document.path) === normalized) || null
  }
  function normalizedDocumentPath(value) { return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase() }
  function mutate(operation) {
    const pending = mutationQueue.catch(() => {}).then(operation)
    mutationQueue = pending.catch(() => {})
    return pending
  }
  function list(rootId) { return documents.filter(document => !rootId || document.rootId === rootId).map(document => publicDocument(document)) }
  function get(id, rootId, includeContent = true) { const document = find(id, rootId); return document ? publicDocument(document, includeContent) : null }

  async function create(input, writeMarkdown) {
    const now = new Date().toISOString()
    const lengthMode = input.lengthMode === 'long' ? 'long' : 'medium'
    const defaultTarget = lengthMode === 'long' ? 30_000 : 8_000
    const targetChars = Math.max(2_000, Math.min(Number(input.targetChars) || defaultTarget, 200_000))
    const outline = Array.isArray(input.outline) ? input.outline : []
    if (!outline.length || outline.length > 40) throw Object.assign(new Error('文档大纲必须包含 1 到 40 个章节。'), { code: 'INVALID_DOCUMENT_OUTLINE' })
    if (!String(input.path || '').toLowerCase().endsWith('.md')) throw Object.assign(new Error('MVP 文档输出路径必须使用 .md 扩展名。'), { code: 'INVALID_DOCUMENT_PATH' })
    if (documents.some(item => item.rootId === input.rootId && normalizedDocumentPath(item.path) === normalizedDocumentPath(input.path))) throw Object.assign(new Error('该输出路径已经由另一份文档占用；请继续编辑原文档或选择新路径。'), { code: 'DOCUMENT_PATH_CONFLICT' })
    const writingProfile = writingProfileFor(input)
    const document = {
      id: crypto.randomUUID(), rootId: input.rootId, path: input.path, title: compact(input.title, 200), subtitle: compact(input.subtitle, 300),
      brief: compact(input.brief, 2_000), audience: compact(input.audience, 500), lengthMode, targetChars, documentType: writingProfile.documentType, writingProfile, status: 'draft', revision: 1, createdAt: now, updatedAt: now,
      sections: outline.map((item, index) => ({ id: crypto.randomUUID(), title: compact(typeof item === 'string' ? item : item.title, 200) || `第 ${index + 1} 节`, level: Math.max(2, Math.min(Number(item?.level) || 2, 4)), status: 'pending', content: '' })),
      analysisMatrix: null
    }
    if (!document.title || !document.brief) throw Object.assign(new Error('文档标题和写作 Brief 不能为空。'), { code: 'INVALID_DOCUMENT_BRIEF' })
    await writeMarkdown(document.path, markdownFor(document, true))
    const next = [document, ...documents].slice(0, 200)
    await save(next); documents = next
    return publicDocument(document)
  }

  async function writeSection(input, writeMarkdown) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    if (current.status === 'finalized') throw Object.assign(new Error('文档已经定稿；请先创建新版本再修改。'), { code: 'DOCUMENT_FINALIZED' })
    if (current.reportSpec) throw Object.assign(new Error('该文档由 ReportSpec 确定性管理；请修正结构化事实并重新调用 apply_report_spec。'), { code: 'REPORT_SPEC_MANAGED_DOCUMENT' })
    const content = String(input.content || '').trim()
    if (!content || content.length > 60_000) throw Object.assign(new Error('章节内容必须在 1 到 60000 字符之间。'), { code: 'INVALID_DOCUMENT_SECTION' })
    const updated = clone(current)
    const section = updated.sections.find(item => item.id === input.sectionId)
    if (!section) throw Object.assign(new Error('章节不存在。'), { code: 'DOCUMENT_SECTION_NOT_FOUND' })
    section.content = content
    section.status = 'completed'
    section.updatedAt = new Date().toISOString()
    updated.updatedAt = section.updatedAt
    await writeMarkdown(updated.path, markdownFor(updated, true))
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated)
  }

  async function updateOutline(input, writeMarkdown) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    if (current.status === 'finalized') throw Object.assign(new Error('文档已经定稿；请先重新打开文档再调整大纲。'), { code: 'DOCUMENT_FINALIZED' })
    if (current.reportSpec) throw Object.assign(new Error('该文档的大纲由 ReportSpec 管理，不能手工调整。'), { code: 'REPORT_SPEC_MANAGED_DOCUMENT' })
    const outline = Array.isArray(input.outline) ? input.outline : []
    if (!outline.length || outline.length > 40) throw Object.assign(new Error('文档大纲必须包含 1 到 40 个章节。'), { code: 'INVALID_DOCUMENT_OUTLINE' })
    const usedIds = new Set()
    const updated = clone(current)
    updated.sections = outline.map((item, index) => {
      const requestedId = String(item?.id || '')
      const existing = requestedId ? current.sections.find(section => section.id === requestedId) : null
      if (requestedId && (!existing || usedIds.has(requestedId))) throw Object.assign(new Error(`第 ${index + 1} 个章节引用了无效或重复的 sectionId。`), { code: 'INVALID_DOCUMENT_SECTION' })
      if (existing) usedIds.add(existing.id)
      return { ...(existing ? clone(existing) : { id: crypto.randomUUID(), status: 'pending', content: '' }), title: compact(item?.title, 200) || `第 ${index + 1} 节`, level: Math.max(2, Math.min(Number(item?.level) || 2, 4)) }
    })
    updated.updatedAt = new Date().toISOString()
    await writeMarkdown(updated.path, markdownFor(updated, true))
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated)
  }

  async function reopen(input) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    if (current.status !== 'finalized') return publicDocument(current)
    const updated = clone(current)
    updated.status = 'draft'
    updated.revision = (Number(current.revision) || 1) + 1
    updated.updatedAt = new Date().toISOString()
    delete updated.finalizedAt
    delete updated.review
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated)
  }

  async function finalize(input, writeMarkdown) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    const pending = current.sections.filter(section => !section.content?.trim())
    if (pending.length) throw Object.assign(new Error(`仍有 ${pending.length} 个章节未完成。`), { code: 'DOCUMENT_INCOMPLETE' })
    const contentChars = current.sections.reduce((sum, section) => sum + section.content.length, 0)
    if (contentChars < current.targetChars * 0.6) throw Object.assign(new Error(`正文当前 ${contentChars} 字符，至少需要达到目标 ${current.targetChars} 字符的 60%。`), { code: 'DOCUMENT_TOO_SHORT' })
    const statistics = verifyDocumentStatistics(current)
    if (!statistics.ok) throw Object.assign(new Error(`定稿前统计一致性核对未通过：${statistics.problems.join('；')}。请修正固定统计句或判定矩阵。`), { code: 'DOCUMENT_STATISTICS_MISMATCH', details: statistics })
    if (current.reportSpec && !current.reportReview?.ok) throw Object.assign(new Error('ReportSpec 规则校验未通过，请重新提交结构化报告事实。'), { code: 'REPORT_SPEC_REVIEW_FAILED', details: current.reportReview })
    if (!input.review?.factsChecked || !input.review?.consistencyChecked || !input.review?.styleChecked) throw Object.assign(new Error('定稿前必须完成事实、前后一致性和写作风格检查。'), { code: 'DOCUMENT_REVIEW_REQUIRED' })
    const updated = clone(current)
    updated.status = 'finalized'
    updated.review = { factsChecked: true, consistencyChecked: true, styleChecked: true, notes: compact(input.review.notes, 2_000), analysis: { ...statistics, matrixDigest: current.analysisMatrix ? matrixDigest(current.analysisMatrix) : null } }
    updated.updatedAt = updated.finalizedAt = new Date().toISOString()
    await writeMarkdown(updated.path, markdownFor(updated, false))
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated)
  }

  async function setAnalysisMatrix(input) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    if (current.status === 'finalized') throw Object.assign(new Error('文档已经定稿；请先重新打开文档再提交判定矩阵。'), { code: 'DOCUMENT_FINALIZED' })
    const incoming = Array.isArray(input.matrix) ? input.matrix : null
    if (!incoming?.length || incoming.length > 200) throw Object.assign(new Error('判定矩阵每批必须包含 1 到 200 行。'), { code: 'INVALID_ANALYSIS_MATRIX' })
    const normalized = incoming.map(item => {
      const id = compact(item?.id, 100)
      const judgement = String(item?.judgement || '')
      if (!id || !STATISTICS_CATEGORIES.includes(judgement)) throw Object.assign(new Error(`每行必须包含 id 与有效 judgement（${STATISTICS_CATEGORIES.join(' / ')}）。`), { code: 'INVALID_ANALYSIS_MATRIX' })
      return {
        id,
        measuredValue: sanitizeMatrixValue(item.measuredValue, 'measuredValue'),
        lowerLimit: sanitizeMatrixValue(item.lowerLimit, 'lowerLimit'),
        upperLimit: sanitizeMatrixValue(item.upperLimit, 'upperLimit'),
        judgement,
        source: compact(item.source, 500) || null,
        note: compact(item.note, 500) || null
      }
    })
    const incomingIds = normalized.map(item => item.id)
    if (new Set(incomingIds).size !== incomingIds.length) throw Object.assign(new Error('同一批判定矩阵中 id 必须唯一。'), { code: 'INVALID_ANALYSIS_MATRIX' })
    const mode = input.mode === 'upsert' ? 'upsert' : 'replace'
    const byId = new Map((mode === 'upsert' ? current.analysisMatrix || [] : []).map(item => [item.id, item]))
    for (const item of normalized) byId.set(item.id, item)
    if (byId.size > 200) throw Object.assign(new Error('合并后的判定矩阵不能超过 200 行。'), { code: 'INVALID_ANALYSIS_MATRIX' })
    const updated = clone(current)
    updated.analysisMatrix = [...byId.values()]
    updated.updatedAt = new Date().toISOString()
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated)
  }

  async function applyReportSpec(input, compiled, writeMarkdown) {
    const current = find(input.documentId, input.rootId)
    if (!current) throw Object.assign(new Error('文档不存在或不属于当前项目。'), { code: 'DOCUMENT_NOT_FOUND' })
    if (current.status === 'finalized') throw Object.assign(new Error('文档已经定稿；请先重新打开文档再套用报告规范。'), { code: 'DOCUMENT_FINALIZED' })
    const now = new Date().toISOString()
    const updated = clone(current)
    updated.sections = compiled.outline.map(item => ({
      id: crypto.randomUUID(), reportKey: item.reportKey, title: item.title, level: item.level,
      status: 'completed', content: String(compiled.sections[item.reportKey] || '').trim(), updatedAt: now
    }))
    updated.analysisMatrix = clone(compiled.analysisMatrix)
    updated.reportSpec = { id: compiled.spec.id, version: compiled.spec.version, name: compiled.spec.name, templateId: compiled.spec.templateId }
    updated.reportTemplateData = clone(compiled.templateData)
    updated.reportReview = { ok: true, checkedAt: now, specId: compiled.spec.id, specVersion: compiled.spec.version, requiredFields: compiled.spec.requiredFields.length, fixedPhrases: compiled.spec.fixedPhrases.length, tables: compiled.spec.tables.length, problems: [] }
    updated.writingProfile = { ...updated.writingProfile, documentType: 'technical_report', label: '规范化测试报告', customRequirements: `由 ${compiled.spec.name} v${compiled.spec.version} 确定性生成；修改内容必须重新提交结构化事实。` }
    const contentChars = updated.sections.reduce((sum, section) => sum + section.content.length, 0)
    updated.targetChars = Math.max(2_000, Math.min(updated.targetChars, Math.floor(contentChars / 0.65)))
    updated.updatedAt = now
    await writeMarkdown(updated.path, markdownFor(updated, true))
    const next = documents.map(document => document.id === updated.id ? updated : document)
    await save(next); documents = next
    return publicDocument(updated, true)
  }

  return {
    create: (...args) => mutate(() => create(...args)),
    finalize: (...args) => mutate(() => finalize(...args)),
    get,
    list,
    load,
    reopen: (...args) => mutate(() => reopen(...args)),
    applyReportSpec: (...args) => mutate(() => applyReportSpec(...args)),
    setAnalysisMatrix: (...args) => mutate(() => setAnalysisMatrix(...args)),
    updateOutline: (...args) => mutate(() => updateOutline(...args)),
    writeSection: (...args) => mutate(() => writeSection(...args))
  }
}

module.exports = { STATISTICS_CATEGORIES, createDocumentManager, markdownFor, verifyDocumentStatistics }
